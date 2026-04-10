/**
 * HiveCode Dashboard Server
 * Local Express server + WebSocket for real-time dashboard updates
 * Runs on localhost only — no external access
 */
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { stmts } = require('./db');
const mcp = require('./mcp-server');

const PORT = process.env.HIVECODE_PORT || 3800;
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// WebSocket broadcast for live dashboard updates
const clients = new Set();

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  // Send current state on connect
  ws.send(JSON.stringify({ type: 'init', data: mcp.getStats(), timestamp: new Date().toISOString() }));
});

function broadcast(msg) {
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

mcp.setWsBroadcast(broadcast);

// Static files
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(express.json());

// ── API Routes ──────────────────────────────────────────────────────────────

// Dashboard overview
app.get('/api/stats', (req, res) => {
  res.json(mcp.getStats());
});

// All sessions
app.get('/api/sessions', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const sessions = stmts.getRecentSessions.all(limit);
  res.json({ sessions });
});

// Single session detail
app.get('/api/sessions/:id', (req, res) => {
  const session = stmts.getSession.get(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const events = stmts.getSessionEvents.all(req.params.id, 200);
  const files = stmts.getSessionFiles.all(req.params.id);
  const tools = stmts.getSessionTools.all(req.params.id, 200);

  res.json({ session, events, files, tools });
});

// Tool analytics
app.get('/api/tools', (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  const topTools = stmts.getTopTools.all(limit);
  res.json({ tools: topTools });
});

// Recent file changes
app.get('/api/files', (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const files = stmts.getRecentFileChanges.all(limit);
  res.json({ files });
});

// Daily stats for charts
app.get('/api/daily', (req, res) => {
  const days = parseInt(req.query.days) || 30;
  const since = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];
  const stats = stmts.getDailyStats.all(since);
  res.json({ stats });
});

// Manual event logging endpoint (for hooks integration)
app.post('/api/event', (req, res) => {
  const { type, tool_name, file_path, action, duration_ms, success, input_tokens, output_tokens, model, lines_added, lines_removed, summary } = req.body;

  switch (type) {
    case 'session_start':
      res.json(mcp.startSession(req.body.working_dir));
      break;
    case 'session_end':
      res.json(mcp.endSession(summary));
      break;
    case 'tool_call':
      res.json(mcp.logToolCall(tool_name, duration_ms, success !== false, req.body.input_summary, req.body.output_summary));
      break;
    case 'file_change':
      res.json(mcp.logFileChange(file_path, action, lines_added, lines_removed));
      break;
    case 'token_usage':
      res.json(mcp.logTokenUsage(input_tokens, output_tokens, model));
      break;
    default:
      res.status(400).json({ error: 'Unknown event type' });
  }
});

// Seed demo data
app.post('/api/seed-demo', (req, res) => {
  try {
    require('child_process').execSync('node src/seed-demo.js', { cwd: path.join(__dirname, '..') });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Clear all data
app.post('/api/clear-data', (req, res) => {
  try {
    const { db } = require('./db');
    db.exec('DELETE FROM events; DELETE FROM tool_calls; DELETE FROM file_changes; DELETE FROM daily_stats; DELETE FROM sessions;');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Version check — local version + remote latest
const localVersion = require('../version.json');

app.get('/api/version', (req, res) => {
  res.json({ current: localVersion.version, channel: localVersion.channel, released: localVersion.released, changelog: localVersion.changelog });
});

// Check for updates from GitHub
const UPDATE_CHECK_URL = 'https://raw.githubusercontent.com/ZedoxDevelopment/hivecode/main/version.json';
let cachedRemoteVersion = null;
let lastUpdateCheck = 0;
const UPDATE_CHECK_INTERVAL = 3600000; // 1 hour

app.get('/api/version/check', async (req, res) => {
  try {
    // Use cache if recent
    if (cachedRemoteVersion && Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL) {
      return res.json({ current: localVersion.version, latest: cachedRemoteVersion.version, update_available: cachedRemoteVersion.version !== localVersion.version, changelog: cachedRemoteVersion.changelog, released: cachedRemoteVersion.released });
    }

    const https = require('https');
    const data = await new Promise((resolve, reject) => {
      https.get(UPDATE_CHECK_URL, { headers: { 'User-Agent': 'HiveCode/' + localVersion.version } }, (resp) => {
        let body = '';
        resp.on('data', (chunk) => body += chunk);
        resp.on('end', () => {
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        });
      }).on('error', reject);
    });

    cachedRemoteVersion = data;
    lastUpdateCheck = Date.now();

    res.json({ current: localVersion.version, latest: data.version, update_available: data.version !== localVersion.version, changelog: data.changelog, released: data.released });
  } catch (e) {
    // If GitHub is unreachable, just return current with no update
    res.json({ current: localVersion.version, latest: localVersion.version, update_available: false, error: 'Could not check for updates' });
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', version: localVersion.version, uptime: process.uptime() });
});

// Start server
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
