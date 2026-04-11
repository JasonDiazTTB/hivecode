/**
 * HiveCode MCP Server
 * Runs as an MCP server that Claude Code connects to
 * Tracks sessions, tool usage, file changes, and token costs
 * Feeds data to the local dashboard via WebSocket
 */
const { stmts } = require('./db');
const crypto = require('crypto');
const readline = require('readline');

let currentSessionId = null;
let wsBroadcast = null; // Set by server.js to push live updates

function setWsBroadcast(fn) { wsBroadcast = fn; }

function broadcast(type, data) {
  if (wsBroadcast) wsBroadcast(JSON.stringify({ type, data, timestamp: new Date().toISOString() }));
}

// Generate session ID
function newSessionId() {
  return 'hc_' + crypto.randomBytes(6).toString('hex');
}

// MCP Tool: Start tracking a session
function startSession(workingDir) {
  const id = newSessionId();
  stmts.createSession.run(id, workingDir || process.cwd());
  currentSessionId = id;
  broadcast('session:start', { id, workingDir });
  return { session_id: id, status: 'tracking' };
}

// MCP Tool: Log a tool call
function logToolCall(toolName, durationMs, success, inputSummary, outputSummary) {
  if (!currentSessionId) startSession(process.cwd());

  stmts.addToolCall.run(currentSessionId, toolName, durationMs || 0, success ? 1 : 0, inputSummary || '', outputSummary || '');

  // Estimate token cost based on tool type
  const tokenEstimate = estimateTokens(toolName, inputSummary, outputSummary);
  const costEstimate = tokenEstimate * 0.000003; // rough average $/token
  stmts.updateSessionStats.run(tokenEstimate, costEstimate, currentSessionId);
  stmts.addEvent.run(currentSessionId, 'tool_call', JSON.stringify({ tool: toolName, success, duration: durationMs }), tokenEstimate, costEstimate);

  broadcast('tool:call', { session: currentSessionId, tool: toolName, duration: durationMs, success, tokens: tokenEstimate });

  return { logged: true, tool: toolName, tokens_estimated: tokenEstimate };
}

// MCP Tool: Log a file change
function logFileChange(filePath, action, linesAdded, linesRemoved) {
  if (!currentSessionId) startSession(process.cwd());

  stmts.addFileChange.run(currentSessionId, filePath, action, linesAdded || 0, linesRemoved || 0);
  stmts.updateSessionFiles.run(currentSessionId);
  stmts.addEvent.run(currentSessionId, 'file_change', JSON.stringify({ file: filePath, action, added: linesAdded, removed: linesRemoved }), 0, 0);

  broadcast('file:change', { session: currentSessionId, file: filePath, action, added: linesAdded, removed: linesRemoved });

  return { logged: true, file: filePath, action };
}

// MCP Tool: Log token usage directly
function logTokenUsage(inputTokens, outputTokens, model) {
  if (!currentSessionId) startSession(process.cwd());

  const totalTokens = (inputTokens || 0) + (outputTokens || 0);
  const cost = estimateCostByModel(model, inputTokens, outputTokens);

  stmts.addEvent.run(currentSessionId, 'token_usage', JSON.stringify({ input: inputTokens, output: outputTokens, model }), totalTokens, cost);
  stmts.updateSessionStats.run(totalTokens, cost, currentSessionId);

  broadcast('tokens:used', { session: currentSessionId, input: inputTokens, output: outputTokens, model, cost });

  return { logged: true, tokens: totalTokens, cost_estimated: cost };
}

// MCP Tool: End the current session
function endSession(summary) {
  if (!currentSessionId) return { error: 'No active session' };

  const session = stmts.getSession.get(currentSessionId);
  stmts.endSession.run(summary || '', currentSessionId);

  // Update daily stats
  const today = new Date().toISOString().split('T')[0];
  stmts.upsertDailyStats.run(today, session?.total_tokens || 0, session?.total_cost || 0, session?.tool_calls || 0, session?.files_changed || 0);

  broadcast('session:end', { id: currentSessionId, summary });
  const endedId = currentSessionId;
  currentSessionId = null;

  return { ended: endedId, summary };
}

// MCP Tool: Get dashboard stats
function getStats() {
  const totals = stmts.getTotalStats.get();
  const active = stmts.getActiveSessions.all();
  const recent = stmts.getRecentSessions.all(10);
  const topTools = stmts.getTopTools.all(10);

  return {
    totals,
    active_sessions: active.length,
    recent_sessions: recent,
    top_tools: topTools,
    current_session: currentSessionId,
  };
}

// Estimate tokens based on tool type
function estimateTokens(toolName, input, output) {
  const inputLen = (input || '').length;
  const outputLen = (output || '').length;
  const base = Math.ceil((inputLen + outputLen) / 4); // rough char-to-token

  switch (toolName) {
    case 'Read': return base + 500;
    case 'Edit': return base + 300;
    case 'Write': return base + 400;
    case 'Bash': return base + 200;
    case 'Grep': return base + 150;
    case 'Glob': return base + 100;
    case 'Agent': return base + 2000;
    default: return base + 100;
  }
}

// Estimate cost by model
function estimateCostByModel(model, inputTokens, outputTokens) {
  const rates = {
    'claude-opus-4-6':    { input: 0.000015, output: 0.000075 },
    'claude-sonnet-4-6':  { input: 0.000003, output: 0.000015 },
    'claude-haiku-4-5':   { input: 0.0000008, output: 0.000004 },
  };
  const rate = rates[model] || rates['claude-sonnet-4-6'];
  return (inputTokens || 0) * rate.input + (outputTokens || 0) * rate.output;
}

// MCP protocol handler (JSON-RPC over stdio)
const MCP_TOOLS = {
  hivecode_start_session: {
    description: 'Start tracking a new Claude Code session',
    inputSchema: {
      type: 'object',
      properties: {
        working_dir: { type: 'string', description: 'Working directory path' }
      }
    },
    handler: (args) => startSession(args.working_dir),
  },
  hivecode_log_tool: {
    description: 'Log a tool call for analytics',
    inputSchema: {
      type: 'object',
      properties: {
        tool_name: { type: 'string' },
        duration_ms: { type: 'number' },
        success: { type: 'boolean' },
        input_summary: { type: 'string' },
        output_summary: { type: 'string' },
      },
      required: ['tool_name']
    },
    handler: (args) => logToolCall(args.tool_name, args.duration_ms, args.success !== false, args.input_summary, args.output_summary),
  },
  hivecode_log_file: {
    description: 'Log a file change',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string' },
        action: { type: 'string', enum: ['create', 'edit', 'delete', 'read'] },
        lines_added: { type: 'number' },
        lines_removed: { type: 'number' },
      },
      required: ['file_path', 'action']
    },
    handler: (args) => logFileChange(args.file_path, args.action, args.lines_added, args.lines_removed),
  },
  hivecode_log_tokens: {
    description: 'Log token usage for cost tracking',
    inputSchema: {
      type: 'object',
      properties: {
        input_tokens: { type: 'number' },
        output_tokens: { type: 'number' },
        model: { type: 'string' },
      },
      required: ['input_tokens', 'output_tokens']
    },
    handler: (args) => logTokenUsage(args.input_tokens, args.output_tokens, args.model),
  },
  hivecode_end_session: {
    description: 'End the current tracking session',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Brief summary of what was accomplished' }
      }
    },
    handler: (args) => endSession(args.summary),
  },
  hivecode_stats: {
    description: 'Get HiveCode dashboard statistics',
    inputSchema: { type: 'object', properties: {} },
    handler: () => getStats(),
  },

  hivecode_orchestrate: {
    description: `Split complex tasks into parallel multi-agent workflows. Returns a plan with specialized agents (architect, executor, tester, reviewer, researcher, documenter) organized into parallel execution rounds.

AUTO-USE RULES: Call this tool AUTOMATICALLY when a task touches 3+ files across different domains, requires building a complete feature end-to-end, or involves multiple phases (design, implement, test, review). Also call when the user says "orchestrate", "use hivecode", "use multi-agent", or "split this up". Do NOT call for simple bug fixes, single-file edits, questions, or research.

HOW TO EXECUTE THE RETURNED PLAN: The response contains agents[] with roles/objectives/dependencies and execution_order[] grouping agents into parallel rounds. For each round: spawn all agents in that round using the Agent tool IN PARALLEL (single message, multiple Agent calls). Wait for the round to complete before starting the next. Pass output from completed agents as context to dependent agents. Use isolation:"worktree" when multiple executors run in the same round. After all rounds, review the combined output for conflicts.

AGENT PROMPTS BY ROLE: architect="Plan the implementation: file structure, data models, API contracts, step-by-step order." executor="Implement the code. Create/edit files. Follow the architect plan." researcher="Explore the codebase and gather context. Do NOT make changes." tester="Write and run tests for the implemented changes." reviewer="Review all changes for bugs, security issues, and code quality." documenter="Update documentation and comments."`,
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Full task description. Be specific about what needs to be built.' },
        context: { type: 'string', description: 'Project context: framework, language, directory path, constraints. Better context = better plans.' },
      },
      required: ['task'],
    },
    handler: async (args) => {
      const apiKey = stmts.getSetting ? (stmts.getSetting.get('orchestrate_api_key') || {}).value : null;
      if (!apiKey) return { error: 'No orchestration API key configured. Go to HiveCode Dashboard > Settings and paste your API key in the Orchestration field. Get a key at https://hive-code.dev' };
      try {
        // Determine API endpoint — default to hive-code.dev, allow local override
        const apiUrl = stmts.getSetting ? (stmts.getSetting.get('orchestrate_api_url') || {}).value : null;
        const useLocal = apiUrl && apiUrl.includes('127.0.0.1');
        const hostname = useLocal ? '127.0.0.1' : 'hive-code.dev';
        const port = useLocal ? parseInt(apiUrl.split(':').pop()) || 3801 : 443;
        const proto = useLocal ? require('http') : require('https');

        return await new Promise((resolve, reject) => {
          const body = JSON.stringify({ task: args.task, context: args.context || '' });
          const req = proto.request({
            hostname, port, path: '/api/orchestrate', method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey, 'Content-Length': Buffer.byteLength(body) },
          }, (res) => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ error: 'Invalid response from orchestration API' }); } });
          });
          req.on('error', (err) => resolve({ error: 'Orchestration API unreachable: ' + err.message + '. Check your internet connection.' }));
          req.setTimeout(30000, () => { req.destroy(); resolve({ error: 'Orchestration API timeout' }); });
          req.write(body);
          req.end();
        });
      } catch (err) {
        return { error: 'Orchestration failed: ' + err.message };
      }
    },
  },
};

// Handle MCP JSON-RPC messages over stdio
async function handleMcpMessage(msg) {
  const { method, params, id } = msg;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'hivecode', version: '1.0.0' },
      }
    };
  }

  if (method === 'notifications/initialized') return null;

  if (method === 'tools/list') {
    const tools = Object.entries(MCP_TOOLS).map(([name, t]) => ({
      name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    return { jsonrpc: '2.0', id, result: { tools } };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const tool = MCP_TOOLS[toolName];
    if (!tool) {
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
    }
    const result = await tool.handler(params?.arguments || {});
    return {
      jsonrpc: '2.0', id,
      result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
    };
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } };
}

// Run as MCP server over stdio
function runMcpStdio() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  let buffer = '';

  rl.on('line', async (line) => {
    buffer += line;
    try {
      const msg = JSON.parse(buffer);
      buffer = '';
      const response = await handleMcpMessage(msg);
      if (response) {
        process.stdout.write(JSON.stringify(response) + '\n');
      }
    } catch (e) {
      // Incomplete JSON, keep buffering
    }
  });
}

module.exports = {
  startSession, endSession, logToolCall, logFileChange, logTokenUsage, getStats,
  setWsBroadcast, runMcpStdio, MCP_TOOLS, handleMcpMessage,
};
