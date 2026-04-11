/**
 * HiveCode — Local SQLite Database
 * Stores session logs, tool calls, file changes, and token usage
 * All data stays on the user's machine
 */
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'hivecode.db'));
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

  CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id);
  CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
  CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
  CREATE INDEX IF NOT EXISTS idx_events_session_time ON events(session_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_file_changes_session ON file_changes(session_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls(session_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session_time ON tool_calls(session_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at);
`);

// Prepared statements
const stmts = {
  createSession: db.prepare('INSERT INTO sessions (id, working_dir) VALUES (?, ?)'),
  endSession: db.prepare('UPDATE sessions SET ended_at = datetime(\'now\'), status = \'completed\', summary = ? WHERE id = ?'),
  updateSessionStats: db.prepare('UPDATE sessions SET total_tokens = total_tokens + ?, total_cost = total_cost + ?, tool_calls = tool_calls + 1 WHERE id = ?'),
  updateSessionFiles: db.prepare('UPDATE sessions SET files_changed = files_changed + 1 WHERE id = ?'),

  addEvent: db.prepare('INSERT INTO events (session_id, type, data, tokens_used, cost) VALUES (?, ?, ?, ?, ?)'),
  addFileChange: db.prepare('INSERT INTO file_changes (session_id, file_path, action, lines_added, lines_removed) VALUES (?, ?, ?, ?, ?)'),
  addToolCall: db.prepare('INSERT INTO tool_calls (session_id, tool_name, duration_ms, success, input_summary, output_summary) VALUES (?, ?, ?, ?, ?, ?)'),

  getSession: db.prepare('SELECT * FROM sessions WHERE id = ?'),
  getActiveSessions: db.prepare('SELECT * FROM sessions WHERE status = \'active\' ORDER BY started_at DESC'),
  getRecentSessions: db.prepare('SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?'),
  getSessionEvents: db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?'),
  getSessionFiles: db.prepare('SELECT * FROM file_changes WHERE session_id = ? ORDER BY timestamp DESC'),
  getSessionTools: db.prepare('SELECT * FROM tool_calls WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?'),

  getDailyStats: db.prepare('SELECT * FROM daily_stats WHERE date >= ? ORDER BY date DESC'),
  upsertDailyStats: db.prepare(`INSERT INTO daily_stats (date, sessions, total_tokens, total_cost, tool_calls, files_changed)
    VALUES (?, 1, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      sessions = sessions + 1,
      total_tokens = total_tokens + excluded.total_tokens,
      total_cost = total_cost + excluded.total_cost,
      tool_calls = tool_calls + excluded.tool_calls,
      files_changed = files_changed + excluded.files_changed`),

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
};

module.exports = { db, stmts };
