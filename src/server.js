/**
 * HiveCode Dashboard Server v2.0
 * Local Express server + WebSocket for real-time dashboard updates
 * Runs on localhost only — no external access
 */

// Crash guards
process.on('uncaughtException', (err) => {
  console.error('[hivecode] Uncaught exception (recovered):', err.message);
});
process.on('unhandledRejection', (err) => {
  console.error('[hivecode] Unhandled rejection (recovered):', err?.message || err);
});

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { db, stmts, getDbInfo, purgeOlderThan, vacuum, getInsights } = require('./db');
const mcp = require('./mcp-server');

const PORT = process.env.HIVECODE_PORT || 3800;
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// ── WebSocket ────────────────────────────────────────────────────────────────

const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
  try {
    ws.send(JSON.stringify({ type: 'init', data: mcp.getStats(), timestamp: new Date().toISOString() }));
  } catch (e) { /* client may have disconnected */ }
});

function broadcast(msg) {
  for (const ws of clients) {
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    } catch (e) { clients.delete(ws); }
  }
}

mcp.setWsBroadcast(broadcast);

// ── Middleware ────────────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, '..', 'public'), {
  maxAge: '1h',
  etag: true,
}));

app.use(express.json({ limit: '1mb' }));

// Simple rate limiter
const rateLimits = new Map();
function rateLimit(windowMs, max) {
  return (req, res, next) => {
    const key = req.ip + ':' + req.path;
    const now = Date.now();
    const entry = rateLimits.get(key);
    if (entry && now - entry.start < windowMs) {
      if (entry.count >= max) {
        return res.status(429).json({ error: 'Too many requests. Try again later.' });
      }
      entry.count++;
    } else {
      rateLimits.set(key, { start: now, count: 1 });
    }
    next();
  };
}

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rateLimits) {
    if (now - entry.start > 300000) rateLimits.delete(key);
  }
}, 300000);

// ── Route Helpers ────────────────────────────────────────────────────────────

function clampInt(val, min, max, fallback) {
  const n = parseInt(val);
  if (isNaN(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function safeRoute(fn) {
  return (req, res) => {
    try {
      fn(req, res);
    } catch (e) {
      console.error(`[${req.method} ${req.path}]`, e.message);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

// Extract common filter params from query string
function getFilters(query) {
  return {
    since: query.since || null,
    until: query.until || null,
    project: query.project || null,
  };
}

// ── API Routes ───────────────────────────────────────────────────────────────

// Dashboard overview (supports filters)
app.get('/api/stats', safeRoute((req, res) => {
  const { since, until, project } = getFilters(req.query);
  if (since || until || project) {
    const f = { since, until, project };
    const totals = stmts.getTotalStatsFiltered.get(f);
    const active = stmts.getActiveSessions.all();
    const recent = stmts.getSessionsFiltered.all({ ...f, limit: 8 });
    const tools = stmts.getTopToolsFiltered.all({ ...f, limit: 8 });
    res.json({ totals, active_sessions: active, recent_sessions: recent, top_tools: tools });
  } else {
    res.json(mcp.getStats());
  }
}));

// All sessions (supports filters)
app.get('/api/sessions', safeRoute((req, res) => {
  const limit = clampInt(req.query.limit, 1, 500, 50);
  const { since, until, project } = getFilters(req.query);
  if (since || until || project) {
    const sessions = stmts.getSessionsFiltered.all({ since, until, project, limit });
    res.json({ sessions });
  } else {
    const sessions = stmts.getRecentSessions.all(limit);
    res.json({ sessions });
  }
}));

// Single session detail
app.get('/api/sessions/:id', safeRoute((req, res) => {
  const id = req.params.id;
  if (!/^hc_[a-f0-9]{12}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid session ID format' });
  }
  const session = stmts.getSession.get(id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const events = stmts.getSessionEvents.all(id, 200);
  const files = stmts.getSessionFiles.all(id);
  const tools = stmts.getSessionTools.all(id, 200);

  res.json({ session, events, files, tools });
}));

// Tool analytics (supports filters)
app.get('/api/tools', safeRoute((req, res) => {
  const limit = clampInt(req.query.limit, 1, 50, 20);
  const { since, until, project } = getFilters(req.query);
  if (since || until || project) {
    const tools = stmts.getToolStatsFiltered.all({ since, until, project, limit });
    res.json({ tools });
  } else {
    const tools = stmts.getToolStats.all(limit);
    res.json({ tools });
  }
}));

// Recent file changes (supports filters)
app.get('/api/files', safeRoute((req, res) => {
  const limit = clampInt(req.query.limit, 1, 500, 50);
  const { since, until, project } = getFilters(req.query);
  if (since || until || project) {
    const files = stmts.getFileChangesFiltered.all({ since, until, project, limit });
    res.json({ files });
  } else {
    const files = stmts.getRecentFileChanges.all(limit);
    res.json({ files });
  }
}));

// Daily stats for charts (supports project filter)
app.get('/api/daily', safeRoute((req, res) => {
  const days = clampInt(req.query.days, 1, 365, 30);
  const since = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];
  const { until } = getFilters(req.query);
  const stats = stmts.getDailyStatsFiltered.all({ since, until });
  res.json({ stats });
}));

// Projects list
app.get('/api/projects', safeRoute((req, res) => {
  const projects = stmts.getDistinctProjects.all();
  res.json({ projects });
}));

// Performance insights
app.get('/api/insights', safeRoute((req, res) => {
  const insights = getInsights();
  res.json({ insights });
}));

// Global search
app.get('/api/search', safeRoute((req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.status(400).json({ error: 'Query must be at least 2 characters' });
  const pattern = `%${q}%`;
  const sessions = stmts.searchSessions.all({ q: pattern });
  const files = stmts.searchFiles.all({ q: pattern });
  const tools = stmts.searchTools.all({ q: pattern });
  res.json({ sessions, files, tools });
}));

// Cost budget
app.get('/api/budget', safeRoute((req, res) => {
  const dailyBudget = parseFloat((stmts.getSetting.get('budget_daily') || {}).value) || 0;
  const monthlyBudget = parseFloat((stmts.getSetting.get('budget_monthly') || {}).value) || 0;
  const dailySpend = stmts.getDailyCostSum.get().total;
  const monthlySpend = stmts.getMonthlyCostSum.get().total;
  res.json({
    daily: { budget: dailyBudget, spent: dailySpend, pct: dailyBudget > 0 ? Math.round(dailySpend / dailyBudget * 100) : 0 },
    monthly: { budget: monthlyBudget, spent: monthlySpend, pct: monthlyBudget > 0 ? Math.round(monthlySpend / monthlyBudget * 100) : 0 },
  });
}));

app.post('/api/budget', rateLimit(60000, 10), safeRoute((req, res) => {
  const { daily, monthly } = req.body;
  if (daily !== undefined) {
    const d = parseFloat(daily);
    if (isNaN(d) || d < 0) return res.status(400).json({ error: 'daily must be a non-negative number' });
    stmts.setSetting.run('budget_daily', String(d));
  }
  if (monthly !== undefined) {
    const m = parseFloat(monthly);
    if (isNaN(m) || m < 0) return res.status(400).json({ error: 'monthly must be a non-negative number' });
    stmts.setSetting.run('budget_monthly', String(m));
  }
  res.json({ ok: true });
}));

// Settings CRUD
app.get('/api/settings', safeRoute((req, res) => {
  const rows = stmts.getAllSettings.all();
  const settings = {};
  for (const r of rows) settings[r.key] = r.value;
  res.json(settings);
}));

app.post('/api/settings', rateLimit(60000, 20), safeRoute((req, res) => {
  const entries = req.body;
  if (typeof entries !== 'object') return res.status(400).json({ error: 'Expected object' });
  for (const [key, value] of Object.entries(entries)) {
    if (value === null) {
      stmts.deleteSetting.run(key);
    } else {
      stmts.setSetting.run(key, String(value));
    }
  }
  res.json({ ok: true });
}));

// Database info and maintenance
app.get('/api/db/info', safeRoute((req, res) => {
  res.json(getDbInfo());
}));

app.post('/api/db/vacuum', rateLimit(60000, 2), safeRoute((req, res) => {
  vacuum();
  res.json({ ok: true, ...getDbInfo() });
}));

app.post('/api/db/purge', rateLimit(60000, 2), safeRoute((req, res) => {
  const days = clampInt(req.body.days, 1, 3650, 90);
  const result = purgeOlderThan(days);
  res.json({ ok: true, ...result, ...getDbInfo() });
}));

// Manual event logging (for hooks integration)
app.post('/api/event', rateLimit(60000, 120), safeRoute((req, res) => {
  const { type } = req.body;
  if (!type) return res.status(400).json({ error: 'Missing event type' });

  switch (type) {
    case 'session_start':
      res.json(mcp.startSession(req.body.working_dir));
      break;
    case 'session_end':
      res.json(mcp.endSession(req.body.summary));
      break;
    case 'tool_call': {
      const { tool_name, duration_ms, success, input_summary, output_summary } = req.body;
      if (!tool_name) return res.status(400).json({ error: 'Missing tool_name' });
      const dur = Math.max(0, Math.min(Number(duration_ms) || 0, 3600000));
      res.json(mcp.logToolCall(tool_name, dur, success !== false, input_summary, output_summary));
      break;
    }
    case 'file_change': {
      const { file_path, action, lines_added, lines_removed } = req.body;
      if (!file_path || !action) return res.status(400).json({ error: 'Missing file_path or action' });
      const validActions = ['create', 'edit', 'delete', 'read'];
      if (!validActions.includes(action)) return res.status(400).json({ error: 'Invalid action. Must be: ' + validActions.join(', ') });
      res.json(mcp.logFileChange(file_path, action, lines_added, lines_removed));
      break;
    }
    case 'token_usage': {
      const { input_tokens, output_tokens, model } = req.body;
      if (typeof input_tokens !== 'number' || typeof output_tokens !== 'number' || !isFinite(input_tokens) || !isFinite(output_tokens) || input_tokens < 0 || output_tokens < 0) {
        return res.status(400).json({ error: 'input_tokens and output_tokens must be non-negative numbers' });
      }
      res.json(mcp.logTokenUsage(input_tokens, output_tokens, model));
      break;
    }
    default:
      res.status(400).json({ error: 'Unknown event type. Valid types: session_start, session_end, tool_call, file_change, token_usage' });
  }
}));

// Seed demo data
app.post('/api/seed-demo', rateLimit(60000, 2), safeRoute((req, res) => {
  require('child_process').execSync('node src/seed-demo.js', {
    cwd: path.join(__dirname, '..'),
    timeout: 30000,
  });
  res.json({ ok: true });
}));

// Clear all data
app.post('/api/clear-data', rateLimit(60000, 2), safeRoute((req, res) => {
  db.exec('DELETE FROM events; DELETE FROM tool_calls; DELETE FROM file_changes; DELETE FROM daily_stats; DELETE FROM sessions;');
  res.json({ ok: true });
}));

// ── Version & Updates ────────────────────────────────────────────────────────

const localVersion = require('../version.json');

app.get('/api/version', (req, res) => {
  res.json({ current: localVersion.version, channel: localVersion.channel, released: localVersion.released, changelog: localVersion.changelog });
});

const UPDATE_CHECK_URL = 'https://raw.githubusercontent.com/JasonDiazTTB/hivecode/main/version.json';
let cachedRemoteVersion = null;
let lastUpdateCheck = 0;
const UPDATE_CHECK_INTERVAL = 3600000;

app.get('/api/version/check', async (req, res) => {
  try {
    if (cachedRemoteVersion && Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL) {
      return res.json({ current: localVersion.version, latest: cachedRemoteVersion.version, update_available: cachedRemoteVersion.version !== localVersion.version, changelog: cachedRemoteVersion.changelog, released: cachedRemoteVersion.released });
    }

    const https = require('https');
    const data = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timeout')), 5000);
      https.get(UPDATE_CHECK_URL, { headers: { 'User-Agent': 'HiveCode/' + localVersion.version }, timeout: 5000 }, (resp) => {
        clearTimeout(timeout);
        let body = '';
        resp.on('data', (chunk) => body += chunk);
        resp.on('end', () => {
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        });
      }).on('error', (e) => { clearTimeout(timeout); reject(e); });
    });

    cachedRemoteVersion = data;
    lastUpdateCheck = Date.now();

    res.json({ current: localVersion.version, latest: data.version, update_available: data.version !== localVersion.version, changelog: data.changelog, released: data.released });
  } catch (e) {
    res.json({ current: localVersion.version, latest: localVersion.version, update_available: false, error: 'Could not check for updates' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  try {
    stmts.getTotalStats.get();
    res.json({ status: 'ok', version: localVersion.version, uptime: process.uptime() });
  } catch (e) {
    res.status(503).json({ status: 'error', version: localVersion.version, reason: 'Database unavailable' });
  }
});

// ── Auto-Retention ───────────────────────────────────────────────────────────

function checkRetention() {
  try {
    const row = stmts.getSetting.get('retention_days');
    if (row && parseInt(row.value) > 0) {
      const days = parseInt(row.value);
      const result = purgeOlderThan(days);
      const total = Object.values(result.deleted).reduce((a, b) => a + b, 0);
      if (total > 0) console.log(`[retention] Purged ${total} records older than ${days} days`);
    }
  } catch (e) {
    console.error('[retention]', e.message);
  }
}

// Run retention check on startup and every 6 hours
checkRetention();
setInterval(checkRetention, 21600000);

// ── Graceful Shutdown ────────────────────────────────────────────────────────

function shutdown() {
  console.log('\nShutting down HiveCode...');
  for (const ws of clients) {
    try { ws.close(1001, 'Server shutting down'); } catch (e) { /* client already gone */ }
  }
  server.close(() => {
    console.log('HiveCode stopped.');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// ── Start ────────────────────────────────────────────────────────────────────

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Waiting 3s for previous process to release...`);
    setTimeout(() => server.listen(PORT, '127.0.0.1'), 3000);
  } else {
    console.error('Server error:', err);
    process.exit(1);
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  ╔══════════════════════════════════════════╗`);
  console.log(`  ║      HiveCode Dashboard v${localVersion.version}        ║`);
  console.log(`  ║       by Zedox Development               ║`);
  console.log(`  ╠══════════════════════════════════════════╣`);
  console.log(`  ║  Dashboard: http://localhost:${PORT}        ║`);
  console.log(`  ║  API:       http://localhost:${PORT}/api    ║`);
  console.log(`  ║  WebSocket: ws://localhost:${PORT}          ║`);
  console.log(`  ╚══════════════════════════════════════════╝\n`);
});

module.exports = { app, server, broadcast };
