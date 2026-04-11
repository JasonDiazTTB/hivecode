/**
 * HiveCode — Local SQLite Database
 * Stores session logs, tool calls, file changes, token usage, and settings
 * All data stays on the user's machine
 */
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'hivecode.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    started_at TEXT DEFAULT (datetime('now')),
    ended_at TEXT,
    status TEXT DEFAULT 'active',
    working_dir TEXT,
    total_tokens INTEGER DEFAULT 0,
    total_cost REAL DEFAULT 0,
    tool_calls INTEGER DEFAULT 0,
    files_changed INTEGER DEFAULT 0,
    summary TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    timestamp TEXT DEFAULT (datetime('now')),
    type TEXT NOT NULL,
    data TEXT DEFAULT '{}',
    tokens_used INTEGER DEFAULT 0,
    cost REAL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS file_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    timestamp TEXT DEFAULT (datetime('now')),
    file_path TEXT NOT NULL,
    action TEXT NOT NULL,
    lines_added INTEGER DEFAULT 0,
    lines_removed INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id),
    timestamp TEXT DEFAULT (datetime('now')),
    tool_name TEXT NOT NULL,
    duration_ms INTEGER DEFAULT 0,
    success INTEGER DEFAULT 1,
    input_summary TEXT DEFAULT '',
    output_summary TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS daily_stats (
    date TEXT PRIMARY KEY,
    sessions INTEGER DEFAULT 0,
    total_tokens INTEGER DEFAULT 0,
    total_cost REAL DEFAULT 0,
    tool_calls INTEGER DEFAULT 0,
    files_changed INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
  CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
  CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
  CREATE INDEX IF NOT EXISTS idx_events_session_time ON events(session_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_file_changes_session ON file_changes(session_id);
  CREATE INDEX IF NOT EXISTS idx_file_changes_timestamp ON file_changes(timestamp);
  CREATE INDEX IF NOT EXISTS idx_file_changes_path ON file_changes(file_path);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls(session_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session_time ON tool_calls(session_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_name ON tool_calls(tool_name);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_working_dir ON sessions(working_dir);
`);

// ── Prepared Statements ─────────────────────────────────────────────────────

const stmts = {
  // ── Write ───────────────────────────────────────────────────────────────
  createSession: db.prepare('INSERT INTO sessions (id, working_dir) VALUES (?, ?)'),
  endSession: db.prepare("UPDATE sessions SET ended_at = datetime('now'), status = 'completed', summary = ? WHERE id = ?"),
  updateSessionStats: db.prepare('UPDATE sessions SET total_tokens = total_tokens + ?, total_cost = total_cost + ?, tool_calls = tool_calls + 1 WHERE id = ?'),
  updateSessionFiles: db.prepare('UPDATE sessions SET files_changed = files_changed + 1 WHERE id = ?'),

  addEvent: db.prepare('INSERT INTO events (session_id, type, data, tokens_used, cost) VALUES (?, ?, ?, ?, ?)'),
  addFileChange: db.prepare('INSERT INTO file_changes (session_id, file_path, action, lines_added, lines_removed) VALUES (?, ?, ?, ?, ?)'),
  addToolCall: db.prepare('INSERT INTO tool_calls (session_id, tool_name, duration_ms, success, input_summary, output_summary) VALUES (?, ?, ?, ?, ?, ?)'),

  upsertDailyStats: db.prepare(`INSERT INTO daily_stats (date, sessions, total_tokens, total_cost, tool_calls, files_changed)
    VALUES (?, 1, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      sessions = sessions + 1,
      total_tokens = total_tokens + excluded.total_tokens,
      total_cost = total_cost + excluded.total_cost,
      tool_calls = tool_calls + excluded.tool_calls,
      files_changed = files_changed + excluded.files_changed`),

  // ── Settings ────────────────────────────────────────────────────────────
  getSetting: db.prepare('SELECT value FROM settings WHERE key = ?'),
  setSetting: db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  getAllSettings: db.prepare('SELECT key, value FROM settings'),
  deleteSetting: db.prepare('DELETE FROM settings WHERE key = ?'),

  // ── Single Record ───────────────────────────────────────────────────────
  getSession: db.prepare('SELECT * FROM sessions WHERE id = ?'),
  getActiveSessions: db.prepare("SELECT * FROM sessions WHERE status = 'active' ORDER BY started_at DESC"),
  getSessionEvents: db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?'),
  getSessionFiles: db.prepare('SELECT * FROM file_changes WHERE session_id = ? ORDER BY timestamp DESC'),
  getSessionTools: db.prepare('SELECT * FROM tool_calls WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?'),

  // ── Unfiltered Queries (backward compat) ────────────────────────────────
  getRecentSessions: db.prepare('SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?'),
  getDailyStats: db.prepare('SELECT * FROM daily_stats WHERE date >= ? ORDER BY date DESC'),
  getTotalStats: db.prepare(`SELECT
    COUNT(*) as total_sessions,
    COALESCE(SUM(total_tokens), 0) as total_tokens,
    COALESCE(SUM(total_cost), 0) as total_cost,
    COALESCE(SUM(tool_calls), 0) as total_tool_calls,
    COALESCE(SUM(files_changed), 0) as total_files_changed
    FROM sessions`),
  getTopTools: db.prepare(`SELECT tool_name, COUNT(*) as count, AVG(duration_ms) as avg_duration
    FROM tool_calls GROUP BY tool_name ORDER BY count DESC LIMIT ?`),
  getToolStats: db.prepare(`SELECT tool_name, COUNT(*) as count,
    SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) as success_count,
    SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as fail_count,
    ROUND(AVG(duration_ms)) as avg_duration,
    ROUND(100.0 * SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) as success_rate
    FROM tool_calls GROUP BY tool_name ORDER BY count DESC LIMIT ?`),
  getRecentFileChanges: db.prepare(`SELECT fc.*, s.id as session_id
    FROM file_changes fc JOIN sessions s ON fc.session_id = s.id
    ORDER BY fc.timestamp DESC LIMIT ?`),

  // ── Filtered Queries (time range + project) ─────────────────────────────
  getSessionsFiltered: db.prepare(`SELECT * FROM sessions
    WHERE ($since IS NULL OR started_at >= $since)
      AND ($until IS NULL OR started_at <= $until)
      AND ($project IS NULL OR working_dir = $project)
    ORDER BY started_at DESC LIMIT $limit`),

  getTotalStatsFiltered: db.prepare(`SELECT
    COUNT(*) as total_sessions,
    COALESCE(SUM(total_tokens), 0) as total_tokens,
    COALESCE(SUM(total_cost), 0) as total_cost,
    COALESCE(SUM(tool_calls), 0) as total_tool_calls,
    COALESCE(SUM(files_changed), 0) as total_files_changed
    FROM sessions
    WHERE ($since IS NULL OR started_at >= $since)
      AND ($until IS NULL OR started_at <= $until)
      AND ($project IS NULL OR working_dir = $project)`),

  getToolStatsFiltered: db.prepare(`SELECT tool_name, COUNT(*) as count,
    SUM(CASE WHEN tc.success = 1 THEN 1 ELSE 0 END) as success_count,
    SUM(CASE WHEN tc.success = 0 THEN 1 ELSE 0 END) as fail_count,
    ROUND(AVG(tc.duration_ms)) as avg_duration,
    ROUND(100.0 * SUM(CASE WHEN tc.success = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) as success_rate
    FROM tool_calls tc
    JOIN sessions s ON tc.session_id = s.id
    WHERE ($since IS NULL OR tc.timestamp >= $since)
      AND ($until IS NULL OR tc.timestamp <= $until)
      AND ($project IS NULL OR s.working_dir = $project)
    GROUP BY tool_name ORDER BY count DESC LIMIT $limit`),

  getFileChangesFiltered: db.prepare(`SELECT fc.*, s.id as session_id
    FROM file_changes fc
    JOIN sessions s ON fc.session_id = s.id
    WHERE ($since IS NULL OR fc.timestamp >= $since)
      AND ($until IS NULL OR fc.timestamp <= $until)
      AND ($project IS NULL OR s.working_dir = $project)
    ORDER BY fc.timestamp DESC LIMIT $limit`),

  getDailyStatsFiltered: db.prepare(`SELECT * FROM daily_stats
    WHERE date >= $since AND ($until IS NULL OR date <= $until)
    ORDER BY date DESC`),

  getTopToolsFiltered: db.prepare(`SELECT tool_name, COUNT(*) as count, AVG(tc.duration_ms) as avg_duration
    FROM tool_calls tc
    JOIN sessions s ON tc.session_id = s.id
    WHERE ($since IS NULL OR tc.timestamp >= $since)
      AND ($until IS NULL OR tc.timestamp <= $until)
      AND ($project IS NULL OR s.working_dir = $project)
    GROUP BY tool_name ORDER BY count DESC LIMIT $limit`),

  // ── Projects ────────────────────────────────────────────────────────────
  getDistinctProjects: db.prepare(`SELECT working_dir, COUNT(*) as session_count,
    MAX(started_at) as last_used
    FROM sessions WHERE working_dir IS NOT NULL AND working_dir != ''
    GROUP BY working_dir ORDER BY last_used DESC`),

  // ── Search ──────────────────────────────────────────────────────────────
  searchSessions: db.prepare(`SELECT id, status, working_dir, started_at, total_cost, tool_calls, summary
    FROM sessions WHERE id LIKE $q OR working_dir LIKE $q OR summary LIKE $q
    ORDER BY started_at DESC LIMIT 20`),
  searchFiles: db.prepare(`SELECT DISTINCT file_path, action, MAX(timestamp) as last_seen, COUNT(*) as change_count
    FROM file_changes WHERE file_path LIKE $q
    GROUP BY file_path ORDER BY last_seen DESC LIMIT 20`),
  searchTools: db.prepare(`SELECT tool_name, COUNT(*) as count, ROUND(AVG(duration_ms)) as avg_duration,
    ROUND(100.0 * SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) / COUNT(*), 1) as success_rate
    FROM tool_calls WHERE tool_name LIKE $q OR input_summary LIKE $q
    GROUP BY tool_name ORDER BY count DESC LIMIT 20`),

  // ── Insights ────────────────────────────────────────────────────────────
  getMostExpensiveSession: db.prepare('SELECT id, total_cost, total_tokens, started_at, working_dir FROM sessions ORDER BY total_cost DESC LIMIT 1'),
  getLongestSession: db.prepare(`SELECT id, started_at, ended_at, working_dir,
    ROUND((julianday(ended_at) - julianday(started_at)) * 86400) as duration_secs
    FROM sessions WHERE ended_at IS NOT NULL ORDER BY duration_secs DESC LIMIT 1`),
  getSlowestTool: db.prepare('SELECT tool_name, ROUND(AVG(duration_ms)) as avg_duration, COUNT(*) as count FROM tool_calls GROUP BY tool_name HAVING count >= 3 ORDER BY avg_duration DESC LIMIT 1'),
  getFastestTool: db.prepare('SELECT tool_name, ROUND(AVG(duration_ms)) as avg_duration, COUNT(*) as count FROM tool_calls GROUP BY tool_name HAVING count >= 3 ORDER BY avg_duration ASC LIMIT 1'),
  getLeastReliableTool: db.prepare(`SELECT tool_name, COUNT(*) as count,
    ROUND(100.0 * SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) / COUNT(*), 1) as fail_rate
    FROM tool_calls GROUP BY tool_name HAVING count >= 5 AND fail_rate > 0 ORDER BY fail_rate DESC LIMIT 1`),
  getBusiestDay: db.prepare('SELECT date, sessions, tool_calls, total_tokens FROM daily_stats ORDER BY sessions DESC LIMIT 1'),
  getBiggestSession: db.prepare('SELECT id, files_changed, tool_calls, started_at, working_dir FROM sessions ORDER BY files_changed DESC LIMIT 1'),
  getRecentCostTrend: db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN date >= date('now', '-7 days') THEN total_cost END), 0) as last_7d,
    COALESCE(SUM(CASE WHEN date >= date('now', '-14 days') AND date < date('now', '-7 days') THEN total_cost END), 0) as prev_7d
    FROM daily_stats`),
  getTotalToolCalls: db.prepare('SELECT COUNT(*) as total FROM tool_calls'),
  getAvgSessionCost: db.prepare('SELECT ROUND(AVG(total_cost), 4) as avg_cost, ROUND(AVG(total_tokens)) as avg_tokens FROM sessions WHERE total_cost > 0'),

  // ── Budget ──────────────────────────────────────────────────────────────
  getDailyCostSum: db.prepare("SELECT COALESCE(SUM(total_cost), 0) as total FROM sessions WHERE started_at >= date('now')"),
  getMonthlyCostSum: db.prepare("SELECT COALESCE(SUM(total_cost), 0) as total FROM sessions WHERE started_at >= date('now', 'start of month')"),

  // ── Maintenance ─────────────────────────────────────────────────────────
  getTableCounts: db.prepare(`SELECT
    (SELECT COUNT(*) FROM sessions) as sessions,
    (SELECT COUNT(*) FROM events) as events,
    (SELECT COUNT(*) FROM file_changes) as file_changes,
    (SELECT COUNT(*) FROM tool_calls) as tool_calls,
    (SELECT COUNT(*) FROM daily_stats) as daily_stats`),
  purgeSessionsBefore: db.prepare('DELETE FROM sessions WHERE started_at < ?'),
  purgeEventsBefore: db.prepare('DELETE FROM events WHERE timestamp < ?'),
  purgeFileChangesBefore: db.prepare('DELETE FROM file_changes WHERE timestamp < ?'),
  purgeToolCallsBefore: db.prepare('DELETE FROM tool_calls WHERE timestamp < ?'),
  purgeDailyStatsBefore: db.prepare('DELETE FROM daily_stats WHERE date < ?'),
};

// ── Helper Functions ──────────────────────────────────────────────────────

function getDbInfo() {
  const counts = stmts.getTableCounts.get();
  let fileSize = 0;
  let walSize = 0;
  try {
    fileSize = fs.statSync(DB_PATH).size;
    const walPath = DB_PATH + '-wal';
    if (fs.existsSync(walPath)) walSize = fs.statSync(walPath).size;
  } catch {}
  return { ...counts, file_size: fileSize, wal_size: walSize, path: DB_PATH };
}

function purgeOlderThan(days) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const result = db.transaction(() => {
    const e = stmts.purgeEventsBefore.run(cutoff);
    const f = stmts.purgeFileChangesBefore.run(cutoff);
    const t = stmts.purgeToolCallsBefore.run(cutoff);
    const d = stmts.purgeDailyStatsBefore.run(cutoff.slice(0, 10));
    const s = stmts.purgeSessionsBefore.run(cutoff);
    return {
      deleted: {
        sessions: s.changes,
        events: e.changes,
        file_changes: f.changes,
        tool_calls: t.changes,
        daily_stats: d.changes,
      }
    };
  })();
  return result;
}

function vacuum() {
  db.exec('VACUUM');
}

function getInsights() {
  const insights = [];

  const expensive = stmts.getMostExpensiveSession.get();
  if (expensive && expensive.total_cost > 0) {
    insights.push({
      type: 'cost', icon: '💰',
      title: 'Most Expensive Session',
      detail: `Session ${expensive.id} cost $${expensive.total_cost.toFixed(4)} using ${expensive.total_tokens.toLocaleString()} tokens`,
      session_id: expensive.id,
    });
  }

  const longest = stmts.getLongestSession.get();
  if (longest && longest.duration_secs > 0) {
    const mins = Math.round(longest.duration_secs / 60);
    insights.push({
      type: 'time', icon: '⏱️',
      title: 'Longest Session',
      detail: `Session ${longest.id} ran for ${mins > 60 ? Math.round(mins / 60) + 'h ' + (mins % 60) + 'm' : mins + ' minutes'}`,
      session_id: longest.id,
    });
  }

  const slowest = stmts.getSlowestTool.get();
  const fastest = stmts.getFastestTool.get();
  if (slowest && fastest && slowest.tool_name !== fastest.tool_name) {
    const ratio = (slowest.avg_duration / fastest.avg_duration).toFixed(1);
    insights.push({
      type: 'performance', icon: '🐢',
      title: 'Slowest Tool',
      detail: `${slowest.tool_name} averages ${slowest.avg_duration}ms — ${ratio}x slower than ${fastest.tool_name} (${fastest.avg_duration}ms)`,
    });
  }

  const unreliable = stmts.getLeastReliableTool.get();
  if (unreliable) {
    insights.push({
      type: 'reliability', icon: '⚠️',
      title: 'Least Reliable Tool',
      detail: `${unreliable.tool_name} has a ${unreliable.fail_rate}% failure rate across ${unreliable.count} calls`,
    });
  }

  const busiest = stmts.getBusiestDay.get();
  if (busiest) {
    insights.push({
      type: 'activity', icon: '📊',
      title: 'Busiest Day',
      detail: `${busiest.date}: ${busiest.sessions} sessions, ${busiest.tool_calls} tool calls, ${busiest.total_tokens.toLocaleString()} tokens`,
    });
  }

  const biggest = stmts.getBiggestSession.get();
  if (biggest && biggest.files_changed > 0) {
    insights.push({
      type: 'files', icon: '📁',
      title: 'Largest Session by Files',
      detail: `Session ${biggest.id} touched ${biggest.files_changed} files with ${biggest.tool_calls} tool calls`,
      session_id: biggest.id,
    });
  }

  const trend = stmts.getRecentCostTrend.get();
  if (trend && (trend.last_7d > 0 || trend.prev_7d > 0)) {
    if (trend.prev_7d > 0) {
      const pct = ((trend.last_7d - trend.prev_7d) / trend.prev_7d * 100).toFixed(0);
      const direction = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
      insights.push({
        type: 'trend', icon: direction === 'up' ? '📈' : direction === 'down' ? '📉' : '➡️',
        title: 'Cost Trend (7-day)',
        detail: `$${trend.last_7d.toFixed(4)} this week vs $${trend.prev_7d.toFixed(4)} last week (${pct > 0 ? '+' : ''}${pct}%)`,
      });
    }
  }

  const avgSession = stmts.getAvgSessionCost.get();
  if (avgSession && avgSession.avg_cost > 0) {
    insights.push({
      type: 'average', icon: '📐',
      title: 'Average Session',
      detail: `$${avgSession.avg_cost.toFixed(4)} cost, ${Math.round(avgSession.avg_tokens).toLocaleString()} tokens per session`,
    });
  }

  return insights;
}

module.exports = { db, stmts, DB_PATH, getDbInfo, purgeOlderThan, vacuum, getInsights };
