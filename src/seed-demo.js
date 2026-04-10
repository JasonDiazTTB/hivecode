/**
 * HiveCode — Seed realistic demo data
 * Run: node src/seed-demo.js
 */
const { db, stmts } = require('./db');
const crypto = require('crypto');

const TOOLS = ['Read', 'Edit', 'Write', 'Bash', 'Grep', 'Glob', 'Agent', 'WebSearch', 'WebFetch'];
const ACTIONS = ['create', 'edit', 'edit', 'edit', 'edit', 'read', 'delete'];
const MODELS = ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-sonnet-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5'];
const DIRS = ['~/projects/web-app', '~/projects/api-server', '~/projects/dashboard', '~/projects/cli-tool', '~/projects/docs'];
const FILES = [
  'src/server.js', 'src/db.js', 'src/mcp-server.js', 'public/app.js', 'public/style.css',
  'lib/utils.js', 'lib/auth.js', 'config/settings.json', 'tests/main.test.js',
  'src/routes/api.js', 'src/middleware/auth.js', 'src/models/user.js', 'package.json',
  'README.md', '.env', 'docker-compose.yml', 'src/index.ts', 'src/handlers/webhook.js',
];
const SUMMARIES = [
  'Built new API endpoints for user management',
  'Fixed authentication bug in middleware',
  'Refactored database queries for performance',
  'Added WebSocket real-time notifications',
  'Implemented file upload with validation',
  'Set up CI/CD pipeline configuration',
  'Debugged memory leak in worker process',
  'Added search functionality with filters',
  'Updated dependencies and security patches',
  'Created dashboard visualization components',
  'Integrated Discord notification system',
  'Built automated testing suite',
  'Optimized image processing pipeline',
  'Added rate limiting and caching layer',
  'Migrated database schema with zero downtime',
];

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function sessionId() { return 'hc_' + crypto.randomBytes(6).toString('hex'); }

// Generate sessions spanning the last 14 days
const now = Date.now();
const DAY = 86400000;

const insertSession = db.prepare(`INSERT INTO sessions (id, started_at, ended_at, status, working_dir, total_tokens, total_cost, tool_calls, files_changed, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const insertEvent = db.prepare(`INSERT INTO events (session_id, timestamp, type, data, tokens_used, cost) VALUES (?, ?, ?, ?, ?, ?)`);
const insertToolCall = db.prepare(`INSERT INTO tool_calls (session_id, timestamp, tool_name, duration_ms, success, input_summary, output_summary) VALUES (?, ?, ?, ?, ?, ?, ?)`);
const insertFileChange = db.prepare(`INSERT INTO file_changes (session_id, timestamp, file_path, action, lines_added, lines_removed) VALUES (?, ?, ?, ?, ?, ?)`);
const insertDaily = db.prepare(`INSERT OR REPLACE INTO daily_stats (date, sessions, total_tokens, total_cost, tool_calls, files_changed) VALUES (?, ?, ?, ?, ?, ?)`);

const seedAll = db.transaction(() => {
  // Clear existing data
  db.exec('DELETE FROM events; DELETE FROM tool_calls; DELETE FROM file_changes; DELETE FROM daily_stats; DELETE FROM sessions;');

  const dailyAgg = {};

  for (let day = 13; day >= 0; day--) {
    const sessionsToday = randInt(2, 6);
    const dateStr = new Date(now - day * DAY).toISOString().split('T')[0];
    let dayTokens = 0, dayCost = 0, dayTools = 0, dayFiles = 0;

    for (let s = 0; s < sessionsToday; s++) {
      const id = sessionId();
      const dir = pick(DIRS);
      const startOffset = day * DAY + randInt(0, DAY * 0.8);
      const startTime = new Date(now - startOffset);
      const durationMin = randInt(3, 90);
      const endTime = new Date(startTime.getTime() + durationMin * 60000);
      const isActive = day === 0 && s === sessionsToday - 1; // last session today is active

      const numTools = randInt(5, 40);
      const numFiles = randInt(1, 12);
      let totalTokens = 0;
      let totalCost = 0;

      // Pre-calculate totals
      const toolData = [];
      for (let t = 0; t < numTools; t++) {
        const toolName = pick(TOOLS);
        const toolTime = new Date(startTime.getTime() + (t / numTools) * durationMin * 60000);
        const duration = randInt(50, 8000);
        const success = Math.random() > 0.05 ? 1 : 0;
        const tokens = randInt(100, 3000);
        const model = pick(MODELS);
        const rate = model.includes('opus') ? 0.000045 : model.includes('haiku') ? 0.0000024 : 0.000009;
        const cost = tokens * rate;
        totalTokens += tokens;
        totalCost += cost;
        toolData.push({ toolName, toolTime, duration, success, tokens, cost });
      }

      const fileData = [];
      for (let f = 0; f < numFiles; f++) {
        const fileTime = new Date(startTime.getTime() + ((f + numTools) / (numTools + numFiles)) * durationMin * 60000);
        const filePath = dir + '/' + pick(FILES);
        const action = pick(ACTIONS);
        const added = action === 'delete' ? 0 : randInt(1, 80);
        const removed = action === 'create' ? 0 : randInt(0, 30);
        fileData.push({ fileTime, filePath, action, added, removed });
      }

      // Insert session FIRST (foreign key parent)
      insertSession.run(
        id,
        startTime.toISOString().replace('T', ' ').replace('Z', ''),
        isActive ? null : endTime.toISOString().replace('T', ' ').replace('Z', ''),
        isActive ? 'active' : 'completed',
        dir,
        totalTokens,
        totalCost,
        numTools,
        numFiles,
        isActive ? '' : pick(SUMMARIES)
      );

      // Insert tool calls
      for (const td of toolData) {
        insertToolCall.run(id, td.toolTime.toISOString().replace('T', ' ').replace('Z', ''), td.toolName, td.duration, td.success, '', '');
        insertEvent.run(id, td.toolTime.toISOString().replace('T', ' ').replace('Z', ''), 'tool_call',
          JSON.stringify({ tool: td.toolName, success: !!td.success, duration: td.duration }), td.tokens, td.cost);
      }

      // Insert file changes
      for (const fd of fileData) {
        insertFileChange.run(id, fd.fileTime.toISOString().replace('T', ' ').replace('Z', ''), fd.filePath, fd.action, fd.added, fd.removed);
        insertEvent.run(id, fd.fileTime.toISOString().replace('T', ' ').replace('Z', ''), 'file_change',
          JSON.stringify({ file: fd.filePath, action: fd.action, added: fd.added, removed: fd.removed }), 0, 0);
      }

      dayTokens += totalTokens;
      dayCost += totalCost;
      dayTools += numTools;
      dayFiles += numFiles;
    }

    insertDaily.run(dateStr, sessionsToday, dayTokens, dayCost, dayTools, dayFiles);
  }
});

seedAll();

const stats = stmts.getTotalStats.get();
console.log('Demo data seeded:');
console.log(`  Sessions: ${stats.total_sessions}`);
console.log(`  Tool calls: ${stats.total_tool_calls}`);
console.log(`  Files changed: ${stats.total_files_changed}`);
console.log(`  Tokens: ${stats.total_tokens.toLocaleString()}`);
console.log(`  Est. cost: $${stats.total_cost.toFixed(2)}`);
