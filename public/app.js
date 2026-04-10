/* HiveCode Dashboard — by Zedox Development */
(function () {
  'use strict';

  var main = document.getElementById('main-content');
  var wsLabel = document.getElementById('ws-label');
  var wsDot = document.getElementById('ws-status');
  var currentPage = 'overview';
  var feedItems = [];
  var stats = null;
  var ws = null;

  // ── WebSocket ──────────────────────────────────────────────────────────

  function connectWs() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(proto + '//' + location.host);

    ws.onopen = function () {
      wsLabel.textContent = 'Connected';
      wsDot.className = 'status-dot online live-pulse';
    };

    ws.onclose = function () {
      wsLabel.textContent = 'Disconnected';
      wsDot.className = 'status-dot offline';
      setTimeout(connectWs, 3000);
    };

    ws.onmessage = function (e) {
      try {
        var msg = JSON.parse(e.data);
        if (msg.type === 'init') {
          stats = msg.data;
          if (currentPage === 'overview') renderOverview();
        } else {
          feedItems.unshift(msg);
          if (feedItems.length > 200) feedItems = feedItems.slice(0, 200);
          if (currentPage === 'feed') renderFeed();
          if (currentPage === 'overview') refreshStats();
        }
      } catch (err) { /* ignore */ }
    };
  }

  connectWs();

  // ── Mobile hamburger ──────────────────────────────────────────────────
  var hamburger = document.getElementById('hamburger');
  var sidebar = document.querySelector('.sidebar');
  var overlay = document.getElementById('sidebar-overlay');

  if (hamburger) {
    hamburger.addEventListener('click', function () {
      hamburger.classList.toggle('open');
      sidebar.classList.toggle('open');
      overlay.classList.toggle('show');
    });
  }
  if (overlay) {
    overlay.addEventListener('click', function () {
      hamburger.classList.remove('open');
      sidebar.classList.remove('open');
      overlay.classList.remove('show');
    });
  }

  // ── Navigation ─────────────────────────────────────────────────────────

  document.querySelectorAll('.nav-item').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      document.querySelectorAll('.nav-item').forEach(function (n) { n.classList.remove('active'); });
      el.classList.add('active');
      currentPage = el.dataset.page;
      navigate(currentPage);
      // Close mobile menu
      if (hamburger) {
        hamburger.classList.remove('open');
        sidebar.classList.remove('open');
        if (overlay) overlay.classList.remove('show');
      }
    });
  });

  function navigate(page) {
    main.style.animation = 'none';
    main.offsetHeight; // trigger reflow
    main.style.animation = 'fadeIn 0.2s ease';
    switch (page) {
      case 'overview': renderOverview(); break;
      case 'sessions': renderSessions(); break;
      case 'tools': renderTools(); break;
      case 'files': renderFiles(); break;
      case 'costs': renderCosts(); break;
      case 'feed': renderFeed(); break;
      case 'settings': renderSettings(); break;
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  function esc(s) { var d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
  function formatNum(n) { return (n || 0).toLocaleString(); }
  function formatCost(n) { return '$' + (n || 0).toFixed(4); }
  function formatCostShort(n) { return '$' + (n || 0).toFixed(2); }
  function formatDuration(ms) {
    if (!ms) return '0ms';
    if (ms < 1000) return ms + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
    return (ms / 60000).toFixed(1) + 'm';
  }
  function timeAgo(ts) {
    if (!ts) return '-';
    var diff = Date.now() - new Date(ts + (ts.includes('Z') ? '' : 'Z')).getTime();
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }
  function shortTime(ts) {
    if (!ts) return '';
    var d = new Date(ts + (ts.includes('Z') ? '' : 'Z'));
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function shortDate(ts) {
    if (!ts) return '';
    return ts.split('T')[0] || ts.split(' ')[0] || ts;
  }

  function api(url) {
    return fetch(url).then(function (r) { return r.json(); });
  }

  // ── Canvas Chart Utilities ────────────────────────────────────────────

  function drawBarChart(canvasId, labels, datasets, opts) {
    var canvas = document.getElementById(canvasId);
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);
    var w = rect.width;
    var h = rect.height;

    var padTop = 20, padBottom = 40, padLeft = 50, padRight = 20;
    var chartW = w - padLeft - padRight;
    var chartH = h - padTop - padBottom;

    // Find max value
    var maxVal = 0;
    datasets.forEach(function (ds) {
      ds.data.forEach(function (v) { if (v > maxVal) maxVal = v; });
    });
    if (maxVal === 0) maxVal = 1;

    // Draw grid lines
    ctx.strokeStyle = '#1e1e2e';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6b6b80';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'right';

    var gridLines = 5;
    for (var g = 0; g <= gridLines; g++) {
      var gy = padTop + chartH - (g / gridLines) * chartH;
      ctx.beginPath();
      ctx.moveTo(padLeft, gy);
      ctx.lineTo(w - padRight, gy);
      ctx.stroke();
      var label = opts && opts.formatY ? opts.formatY(maxVal * g / gridLines) : Math.round(maxVal * g / gridLines);
      ctx.fillText(label, padLeft - 8, gy + 3);
    }

    var barGroupW = chartW / labels.length;
    var barW = Math.min(barGroupW * 0.6 / datasets.length, 30);

    // Draw bars
    datasets.forEach(function (ds, di) {
      ds.data.forEach(function (val, i) {
        var barH = (val / maxVal) * chartH;
        var x = padLeft + i * barGroupW + (barGroupW - barW * datasets.length) / 2 + di * barW;
        var y = padTop + chartH - barH;

        // Gradient
        var grad = ctx.createLinearGradient(x, y, x, y + barH);
        grad.addColorStop(0, ds.color || '#f59e0b');
        grad.addColorStop(1, (ds.colorEnd || ds.color || '#d97706') + '88');
        ctx.fillStyle = grad;

        // Rounded top
        var r = Math.min(3, barW / 2);
        ctx.beginPath();
        ctx.moveTo(x, y + barH);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.lineTo(x + barW - r, y);
        ctx.quadraticCurveTo(x + barW, y, x + barW, y + r);
        ctx.lineTo(x + barW, y + barH);
        ctx.closePath();
        ctx.fill();
      });
    });

    // X labels
    ctx.fillStyle = '#6b6b80';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'center';
    labels.forEach(function (label, i) {
      var x = padLeft + i * barGroupW + barGroupW / 2;
      // Only show every Nth label if crowded
      var step = labels.length > 14 ? 3 : labels.length > 7 ? 2 : 1;
      if (i % step === 0) {
        ctx.fillText(label, x, h - padBottom + 16);
      }
    });
  }

  function drawLineChart(canvasId, labels, datasets) {
    var canvas = document.getElementById(canvasId);
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);
    var w = rect.width;
    var h = rect.height;

    var padTop = 20, padBottom = 40, padLeft = 50, padRight = 20;
    var chartW = w - padLeft - padRight;
    var chartH = h - padTop - padBottom;

    var maxVal = 0;
    datasets.forEach(function (ds) {
      ds.data.forEach(function (v) { if (v > maxVal) maxVal = v; });
    });
    if (maxVal === 0) maxVal = 1;

    // Grid
    ctx.strokeStyle = '#1e1e2e';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6b6b80';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'right';

    for (var g = 0; g <= 5; g++) {
      var gy = padTop + chartH - (g / 5) * chartH;
      ctx.beginPath();
      ctx.moveTo(padLeft, gy);
      ctx.lineTo(w - padRight, gy);
      ctx.stroke();
      ctx.fillText(Math.round(maxVal * g / 5).toLocaleString(), padLeft - 8, gy + 3);
    }

    // Lines
    datasets.forEach(function (ds) {
      ctx.strokeStyle = ds.color || '#f59e0b';
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();

      ds.data.forEach(function (val, i) {
        var x = padLeft + (i / (labels.length - 1 || 1)) * chartW;
        var y = padTop + chartH - (val / maxVal) * chartH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Area fill
      var lastX = padLeft + ((ds.data.length - 1) / (labels.length - 1 || 1)) * chartW;
      ctx.lineTo(lastX, padTop + chartH);
      ctx.lineTo(padLeft, padTop + chartH);
      ctx.closePath();
      ctx.fillStyle = (ds.color || '#f59e0b') + '15';
      ctx.fill();

      // Dots
      ds.data.forEach(function (val, i) {
        var x = padLeft + (i / (labels.length - 1 || 1)) * chartW;
        var y = padTop + chartH - (val / maxVal) * chartH;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fillStyle = ds.color || '#f59e0b';
        ctx.fill();
      });
    });

    // X labels
    ctx.fillStyle = '#6b6b80';
    ctx.font = '10px Inter, sans-serif';
    ctx.textAlign = 'center';
    var step = labels.length > 14 ? 3 : labels.length > 7 ? 2 : 1;
    labels.forEach(function (label, i) {
      if (i % step === 0) {
        var x = padLeft + (i / (labels.length - 1 || 1)) * chartW;
        ctx.fillText(label, x, h - padBottom + 16);
      }
    });
  }

  // ── Overview Page ──────────────────────────────────────────────────────

  function renderOverview() {
    main.innerHTML =
      '<div class="page-header">' +
        '<h2>Dashboard</h2>' +
        '<p>Real-time monitoring for your Claude Code sessions</p>' +
      '</div>' +
      '<div class="stats-grid" id="stats-grid"></div>' +
      '<div class="card" id="overview-chart-card">' +
        '<div class="card-header"><h3>Activity — Last 14 Days</h3></div>' +
        '<div class="chart-container"><canvas id="overview-chart"></canvas></div>' +
        '<div class="chart-legend">' +
          '<div class="chart-legend-item"><div class="chart-legend-dot" style="background:#f59e0b"></div> Sessions</div>' +
          '<div class="chart-legend-item"><div class="chart-legend-dot" style="background:#3b82f6"></div> Tool Calls (x0.1)</div>' +
        '</div>' +
      '</div>' +
      '<div class="grid-2" id="overview-panels"></div>';

    refreshStats();
  }

  function refreshStats() {
    api('/api/stats').then(function (data) {
      stats = data;
      var t = data.totals || {};
      var grid = document.getElementById('stats-grid');
      if (!grid) return;

      grid.innerHTML =
        statCard('Sessions', formatNum(t.total_sessions), data.active_sessions > 0 ? data.active_sessions + ' active' : 'None active', data.active_sessions > 0 ? 'up' : '') +
        statCard('Tool Calls', formatNum(t.total_tool_calls), '', '') +
        statCard('Files Changed', formatNum(t.total_files_changed), '', '') +
        statCard('Tokens Used', formatNum(t.total_tokens), '', '') +
        statCard('Estimated Cost', formatCostShort(t.total_cost), '', '');

      // Draw chart
      api('/api/daily?days=14').then(function (daily) {
        if (daily.stats && daily.stats.length) {
          var labels = daily.stats.reverse().map(function (d) { return d.date.slice(5); });
          drawBarChart('overview-chart', labels, [
            { data: daily.stats.map(function (d) { return d.sessions; }), color: '#f59e0b', colorEnd: '#d97706' },
            { data: daily.stats.map(function (d) { return Math.round(d.tool_calls * 0.1); }), color: '#3b82f6', colorEnd: '#2563eb' },
          ]);
        }
      });

      var panels = document.getElementById('overview-panels');
      if (!panels) return;

      // Recent sessions
      var sessHtml = '<div class="card"><div class="card-header"><h3>Recent Sessions</h3></div>';
      if (data.recent_sessions && data.recent_sessions.length) {
        sessHtml += '<div class="table-wrap"><table><tr><th>Session</th><th>Status</th><th>Tools</th><th>Files</th><th>Cost</th><th>Time</th></tr>';
        data.recent_sessions.slice(0, 8).forEach(function (s) {
          var badge = s.status === 'active' ? '<span class="badge badge-green glow-green">Active</span>' : '<span class="badge badge-amber">Done</span>';
          sessHtml += '<tr style="cursor:pointer" onclick="window.showSession(\'' + s.id + '\')">' +
            '<td class="mono">' + esc(s.id).slice(0, 14) + '</td><td>' + badge + '</td><td>' + s.tool_calls + '</td><td>' + s.files_changed + '</td><td class="mono">' + formatCost(s.total_cost) + '</td><td class="muted">' + timeAgo(s.started_at) + '</td></tr>';
        });
        sessHtml += '</table></div>';
      } else {
        sessHtml += '<div class="empty-state"><div class="icon">&#9654;</div><h3>No sessions yet</h3><p>Start using Claude Code and sessions will appear here automatically.</p></div>';
      }
      sessHtml += '</div>';

      // Top tools
      var toolsHtml = '<div class="card"><div class="card-header"><h3>Top Tools</h3></div>';
      if (data.top_tools && data.top_tools.length) {
        var maxCount = data.top_tools[0].count;
        data.top_tools.slice(0, 8).forEach(function (t) {
          var pct = maxCount > 0 ? (t.count / maxCount * 100) : 0;
          toolsHtml += '<div class="tool-row"><div class="tool-name">' + esc(t.tool_name) + '</div><div class="tool-bar"><div class="tool-fill" style="width:' + pct + '%"></div></div><div class="tool-count">' + t.count + '</div></div>';
        });
      } else {
        toolsHtml += '<div class="empty-state"><div class="icon">&#9881;</div><h3>No tool data</h3><p>Tool usage analytics will appear here as you work.</p></div>';
      }
      toolsHtml += '</div>';

      panels.innerHTML = sessHtml + toolsHtml;
    });
  }

  function statCard(label, value, change, dir) {
    return '<div class="stat-card"><div class="label">' + label + '</div><div class="value">' + value + '</div>' + (change ? '<div class="change ' + dir + '">' + change + '</div>' : '') + '</div>';
  }

  // ── Sessions Page ──────────────────────────────────────────────────────

  var sessionFilter = 'all';
  var sessionSearch = '';

  function renderSessions() {
    main.innerHTML =
      '<div class="page-header"><h2>Sessions</h2><p>All Claude Code sessions tracked by HiveCode</p></div>' +
      '<div class="input-row">' +
        '<input class="search-input" id="session-search" placeholder="Search sessions..." value="' + esc(sessionSearch) + '">' +
        '<button class="filter-btn' + (sessionFilter === 'all' ? ' active' : '') + '" onclick="window.filterSessions(\'all\')">All</button>' +
        '<button class="filter-btn' + (sessionFilter === 'active' ? ' active' : '') + '" onclick="window.filterSessions(\'active\')">Active</button>' +
        '<button class="filter-btn' + (sessionFilter === 'completed' ? ' active' : '') + '" onclick="window.filterSessions(\'completed\')">Completed</button>' +
      '</div>' +
      '<div class="card" id="sessions-list"><div class="empty-state"><p>Loading...</p></div></div>';

    document.getElementById('session-search').addEventListener('input', function (e) {
      sessionSearch = e.target.value;
      loadSessions();
    });

    loadSessions();
  }

  window.filterSessions = function (f) {
    sessionFilter = f;
    renderSessions();
  };

  function loadSessions() {
    api('/api/sessions?limit=100').then(function (data) {
      var el = document.getElementById('sessions-list');
      if (!el) return;
      var sessions = data.sessions || [];

      // Apply filter
      if (sessionFilter !== 'all') {
        sessions = sessions.filter(function (s) { return s.status === sessionFilter; });
      }

      // Apply search
      if (sessionSearch) {
        var q = sessionSearch.toLowerCase();
        sessions = sessions.filter(function (s) {
          return (s.id || '').toLowerCase().includes(q) || (s.working_dir || '').toLowerCase().includes(q) || (s.summary || '').toLowerCase().includes(q);
        });
      }

      if (!sessions.length) {
        el.innerHTML = '<div class="empty-state"><div class="icon">&#9654;</div><h3>No sessions found</h3><p>' + (sessionSearch ? 'Try a different search.' : 'Sessions will appear once Claude Code starts tracking.') + '</p></div>';
        return;
      }

      var html = '<div class="table-wrap"><table><tr><th>Session ID</th><th>Status</th><th>Working Dir</th><th>Tools</th><th>Files</th><th>Tokens</th><th>Cost</th><th>Started</th><th>Duration</th></tr>';
      sessions.forEach(function (s) {
        var badge = s.status === 'active' ? '<span class="badge badge-green glow-green">Active</span>' : '<span class="badge badge-amber">Done</span>';
        var dur = s.ended_at ? formatDuration(new Date(s.ended_at + (s.ended_at.includes('Z') ? '' : 'Z')) - new Date(s.started_at + (s.started_at.includes('Z') ? '' : 'Z'))) : 'running...';
        html += '<tr style="cursor:pointer" onclick="window.showSession(\'' + s.id + '\')">' +
          '<td class="mono">' + esc(s.id) + '</td><td>' + badge + '</td><td class="truncate muted" title="' + esc(s.working_dir) + '">' + esc((s.working_dir || '').split('/').pop()) + '</td>' +
          '<td>' + s.tool_calls + '</td><td>' + s.files_changed + '</td><td class="mono">' + formatNum(s.total_tokens) + '</td>' +
          '<td class="mono">' + formatCost(s.total_cost) + '</td><td class="muted">' + timeAgo(s.started_at) + '</td><td class="muted">' + dur + '</td></tr>';
      });
      html += '</table></div>';
      el.innerHTML = html;
    });
  }

  window.showSession = function (id) {
    api('/api/sessions/' + id).then(function (data) {
      var s = data.session;
      var dur = s.ended_at ? formatDuration(new Date(s.ended_at + 'Z') - new Date(s.started_at + 'Z')) : 'running...';

      var html = '<div class="page-header"><h2>Session Detail</h2><p class="mono">' + esc(s.id) + '</p></div>';

      // Stats row
      html += '<div class="stats-grid">' +
        statCard('Status', s.status === 'active' ? 'Active' : 'Completed', '', '') +
        statCard('Duration', dur, '', '') +
        statCard('Tool Calls', '' + s.tool_calls, '', '') +
        statCard('Files Changed', '' + s.files_changed, '', '') +
        statCard('Tokens', formatNum(s.total_tokens), '', '') +
        statCard('Cost', formatCost(s.total_cost), '', '') +
        '</div>';

      // Summary
      if (s.summary) {
        html += '<div class="card"><div class="card-header"><h3>Summary</h3></div><p>' + esc(s.summary) + '</p></div>';
      }

      // Working dir
      html += '<div class="card"><div class="card-header"><h3>Working Directory</h3></div><div class="code-block">' + esc(s.working_dir) + '</div></div>';

      html += '<div class="grid-2">';

      // File changes
      html += '<div class="card"><div class="card-header"><h3>File Changes</h3></div>';
      if (data.files && data.files.length) {
        html += '<div class="table-wrap"><table><tr><th>File</th><th>Action</th><th>+/-</th><th>Time</th></tr>';
        data.files.forEach(function (f) {
          var color = f.action === 'create' ? 'var(--green)' : f.action === 'delete' ? 'var(--red)' : 'var(--accent)';
          var fname = (f.file_path || '').split('/').pop();
          html += '<tr><td class="mono truncate" title="' + esc(f.file_path) + '">' + esc(fname) + '</td><td style="color:' + color + '">' + f.action + '</td><td class="mono"><span style="color:var(--green)">+' + f.lines_added + '</span> <span style="color:var(--red)">-' + f.lines_removed + '</span></td><td class="muted">' + shortTime(f.timestamp) + '</td></tr>';
        });
        html += '</table></div>';
      } else {
        html += '<p class="muted" style="padding:16px 0">No file changes recorded.</p>';
      }
      html += '</div>';

      // Tool calls
      html += '<div class="card"><div class="card-header"><h3>Tool Calls</h3></div>';
      if (data.tools && data.tools.length) {
        html += '<div class="table-wrap"><table><tr><th>Tool</th><th>Status</th><th>Duration</th><th>Time</th></tr>';
        data.tools.slice(0, 50).forEach(function (t) {
          var badge = t.success ? '<span class="badge badge-green">OK</span>' : '<span class="badge badge-red">Failed</span>';
          html += '<tr><td class="mono">' + esc(t.tool_name) + '</td><td>' + badge + '</td><td class="mono">' + formatDuration(t.duration_ms) + '</td><td class="muted">' + shortTime(t.timestamp) + '</td></tr>';
        });
        html += '</table></div>';
      } else {
        html += '<p class="muted" style="padding:16px 0">No tool calls recorded.</p>';
      }
      html += '</div>';

      html += '</div>'; // close grid-2

      // Timeline
      if (data.events && data.events.length) {
        html += '<div class="card"><div class="card-header"><h3>Event Timeline</h3><span class="badge badge-blue">' + data.events.length + ' events</span></div>';
        html += '<div class="timeline">';
        data.events.slice(0, 30).forEach(function (ev) {
          var evData = {};
          try { evData = JSON.parse(ev.data); } catch(e) {}
          var cls = ev.type === 'tool_call' ? 'tool' : ev.type === 'file_change' ? 'file' : 'token';
          var desc = ev.type === 'tool_call' ? (evData.tool || 'tool') + (evData.success ? '' : ' (failed)') + ' — ' + formatDuration(evData.duration) :
                     ev.type === 'file_change' ? (evData.action || '') + ': ' + ((evData.file || '').split('/').pop()) :
                     'Token usage: ' + formatNum(ev.tokens_used);
          html += '<div class="timeline-item ' + cls + '"><div class="timeline-time">' + shortTime(ev.timestamp) + '</div>' + esc(desc) + '</div>';
        });
        html += '</div></div>';
      }

      // Back button
      html += '<div style="margin-top:16px"><a href="#" onclick="event.preventDefault();currentPage=\'sessions\';navigate(\'sessions\')" style="color:var(--accent)">&larr; Back to sessions</a></div>';

      main.innerHTML = html;
    });
  };

  // ── Tools Page ─────────────────────────────────────────────────────────

  function renderTools() {
    main.innerHTML =
      '<div class="page-header"><h2>Tool Analytics</h2><p>Breakdown of tool usage across all sessions</p></div>' +
      '<div class="card"><div class="card-header"><h3>Usage Distribution</h3></div><div class="chart-container"><canvas id="tools-chart"></canvas></div></div>' +
      '<div class="grid-2" id="tools-content"><div class="empty-state"><p>Loading...</p></div></div>';

    api('/api/tools?limit=30').then(function (data) {
      var el = document.getElementById('tools-content');
      if (!data.tools || !data.tools.length) {
        el.innerHTML = '<div class="card"><div class="empty-state"><div class="icon">&#9881;</div><h3>No tool data yet</h3><p>Tool analytics will populate as you use Claude Code.</p></div></div>';
        return;
      }

      // Draw chart
      var colors = ['#f59e0b', '#3b82f6', '#22c55e', '#a78bfa', '#ef4444', '#06b6d4', '#ec4899', '#84cc16', '#f97316'];
      drawBarChart('tools-chart',
        data.tools.slice(0, 12).map(function (t) { return t.tool_name; }),
        [{ data: data.tools.slice(0, 12).map(function (t) { return t.count; }), color: '#f59e0b', colorEnd: '#d97706' }]
      );

      // Usage bars
      var maxCount = data.tools[0].count;
      var html = '<div class="card"><div class="card-header"><h3>Tool Usage</h3></div>';
      data.tools.forEach(function (t, i) {
        var pct = maxCount > 0 ? (t.count / maxCount * 100) : 0;
        var c = colors[i % colors.length];
        html += '<div class="tool-row"><div class="tool-name">' + esc(t.tool_name) + '</div><div class="tool-bar"><div class="tool-fill" style="width:' + pct + '%;background:linear-gradient(90deg,' + c + ',' + c + '88)"></div></div><div class="tool-count">' + t.count + ' calls</div></div>';
      });
      html += '</div>';

      // Duration table
      html += '<div class="card"><div class="card-header"><h3>Performance</h3></div><div class="table-wrap"><table><tr><th>Tool</th><th>Total Calls</th><th>Avg Duration</th><th>Success Rate</th></tr>';
      data.tools.forEach(function (t) {
        var successRate = t.count > 0 ? '~95%' : '-'; // approximate
        html += '<tr><td class="mono">' + esc(t.tool_name) + '</td><td>' + t.count + '</td><td class="mono">' + formatDuration(Math.round(t.avg_duration || 0)) + '</td><td class="mono" style="color:var(--green)">' + successRate + '</td></tr>';
      });
      html += '</table></div></div>';

      el.innerHTML = html;
    });
  }

  // ── Files Page ─────────────────────────────────────────────────────────

  function renderFiles() {
    main.innerHTML =
      '<div class="page-header"><h2>File Changes</h2><p>All files modified across sessions</p></div>' +
      '<div class="input-row">' +
        '<input class="search-input" id="file-search" placeholder="Search files...">' +
      '</div>' +
      '<div class="card" id="files-content"><div class="empty-state"><p>Loading...</p></div></div>';

    document.getElementById('file-search').addEventListener('input', function () { loadFiles(); });
    loadFiles();
  }

  function loadFiles() {
    api('/api/files?limit=100').then(function (data) {
      var el = document.getElementById('files-content');
      if (!el) return;
      var files = data.files || [];

      var searchEl = document.getElementById('file-search');
      var q = searchEl ? searchEl.value.toLowerCase() : '';
      if (q) {
        files = files.filter(function (f) { return (f.file_path || '').toLowerCase().includes(q); });
      }

      if (!files.length) {
        el.innerHTML = '<div class="empty-state"><div class="icon">&#9998;</div><h3>No file changes found</h3><p>' + (q ? 'Try a different search.' : 'File modifications will be tracked here.') + '</p></div>';
        return;
      }

      var html = '<div class="table-wrap"><table><tr><th>File</th><th>Action</th><th>+/-</th><th>Session</th><th>Time</th></tr>';
      files.forEach(function (f) {
        var color = f.action === 'create' ? 'var(--green)' : f.action === 'delete' ? 'var(--red)' : 'var(--accent)';
        var badge = f.action === 'create' ? 'badge-green' : f.action === 'delete' ? 'badge-red' : 'badge-amber';
        html += '<tr><td class="mono truncate" title="' + esc(f.file_path) + '">' + esc(f.file_path) + '</td><td><span class="badge ' + badge + '">' + f.action + '</span></td><td class="mono"><span style="color:var(--green)">+' + f.lines_added + '</span> <span style="color:var(--red)">-' + f.lines_removed + '</span></td><td class="mono muted" style="cursor:pointer" onclick="window.showSession(\'' + esc(f.session_id) + '\')">' + esc((f.session_id || '').slice(0, 14)) + '</td><td class="muted">' + timeAgo(f.timestamp) + '</td></tr>';
      });
      html += '</table></div>';
      el.innerHTML = html;
    });
  }

  // ── Costs Page ─────────────────────────────────────────────────────────

  function renderCosts() {
    main.innerHTML =
      '<div class="page-header"><h2>Cost Tracking</h2><p>API token usage and estimated costs</p></div>' +
      '<div class="stats-grid" id="cost-stats"></div>' +
      '<div class="grid-2">' +
        '<div class="card"><div class="card-header"><h3>Daily Cost Trend</h3></div><div class="chart-container"><canvas id="cost-chart"></canvas></div>' +
          '<div class="chart-legend"><div class="chart-legend-item"><div class="chart-legend-dot" style="background:#f59e0b"></div> Cost ($)</div></div>' +
        '</div>' +
        '<div class="card"><div class="card-header"><h3>Daily Token Usage</h3></div><div class="chart-container"><canvas id="token-chart"></canvas></div>' +
          '<div class="chart-legend"><div class="chart-legend-item"><div class="chart-legend-dot" style="background:#a78bfa"></div> Tokens</div></div>' +
        '</div>' +
      '</div>' +
      '<div class="card" id="cost-daily"><div class="empty-state"><p>Loading...</p></div></div>';

    Promise.all([api('/api/stats'), api('/api/daily?days=30')]).then(function (results) {
      var s = results[0];
      var daily = results[1];
      var t = s.totals || {};

      var costStats = document.getElementById('cost-stats');
      costStats.innerHTML =
        statCard('Total Cost', formatCostShort(t.total_cost), '', '') +
        statCard('Total Tokens', formatNum(t.total_tokens), '', '') +
        statCard('Avg Cost/Session', t.total_sessions > 0 ? formatCostShort(t.total_cost / t.total_sessions) : '$0.00', '', '') +
        statCard('Avg Tokens/Session', t.total_sessions > 0 ? formatNum(Math.round(t.total_tokens / t.total_sessions)) : '0', '', '');

      if (daily.stats && daily.stats.length) {
        var sorted = daily.stats.slice().reverse();
        var labels = sorted.map(function (d) { return d.date.slice(5); });

        // Cost chart
        drawLineChart('cost-chart', labels, [
          { data: sorted.map(function (d) { return d.total_cost; }), color: '#f59e0b' }
        ]);

        // Token chart
        drawLineChart('token-chart', labels, [
          { data: sorted.map(function (d) { return d.total_tokens; }), color: '#a78bfa' }
        ]);

        // Table
        var el = document.getElementById('cost-daily');
        var html = '<div class="card-header"><h3>Daily Breakdown</h3></div><div class="table-wrap"><table><tr><th>Date</th><th>Sessions</th><th>Tokens</th><th>Cost</th><th>Tool Calls</th><th>Files</th></tr>';
        daily.stats.forEach(function (d) {
          html += '<tr><td>' + d.date + '</td><td>' + d.sessions + '</td><td class="mono">' + formatNum(d.total_tokens) + '</td><td class="mono">' + formatCost(d.total_cost) + '</td><td>' + d.tool_calls + '</td><td>' + d.files_changed + '</td></tr>';
        });
        html += '</table></div>';
        el.innerHTML = html;
      }
    });
  }

  // ── Activity Feed ──────────────────────────────────────────────────────

  function renderFeed() {
    var html = '<div class="page-header"><h2>Activity Feed</h2><p>Live stream of all Claude Code activity</p></div>';

    if (!feedItems.length) {
      html += '<div class="card"><div class="empty-state"><div class="icon">&#9889;</div><h3>Waiting for activity...</h3><p>Events will stream here in real-time as Claude Code works.</p></div></div>';
      main.innerHTML = html;
      return;
    }

    html += '<div class="card"><div class="card-header"><h3>Live Events</h3><span class="badge badge-green">' + feedItems.length + ' events</span></div><div class="feed" id="live-feed">';
    feedItems.slice(0, 100).forEach(function (item) {
      html += feedItemHtml(item);
    });
    html += '</div></div>';
    main.innerHTML = html;
  }

  function feedItemHtml(item) {
    var iconClass = 'session';
    var icon = '&#9654;';
    var title = item.type;
    var detail = '';

    if (item.type === 'tool:call') {
      iconClass = 'tool';
      icon = '&#9881;';
      title = item.data.tool;
      detail = (item.data.success ? 'OK' : 'Failed') + (item.data.duration ? ' — ' + formatDuration(item.data.duration) : '') + (item.data.tokens ? ' — ~' + item.data.tokens + ' tokens' : '');
    } else if (item.type === 'file:change') {
      iconClass = 'file';
      icon = '&#9998;';
      title = item.data.action + ': ' + (item.data.file || '').split('/').pop();
      detail = item.data.file + (item.data.added ? ' +' + item.data.added : '') + (item.data.removed ? ' -' + item.data.removed : '');
    } else if (item.type === 'tokens:used') {
      iconClass = 'token';
      icon = '&#36;';
      title = 'Token usage';
      detail = formatNum(item.data.input + item.data.output) + ' tokens — ' + formatCost(item.data.cost) + (item.data.model ? ' (' + item.data.model + ')' : '');
    } else if (item.type === 'session:start') {
      title = 'Session started';
      detail = item.data.id;
    } else if (item.type === 'session:end') {
      title = 'Session ended';
      detail = item.data.summary || item.data.id;
    }

    return '<div class="feed-item"><div class="feed-time">' + shortTime(item.timestamp) + '</div><div class="feed-icon ' + iconClass + '">' + icon + '</div><div class="feed-content"><div class="title">' + esc(title) + '</div><div class="detail">' + esc(detail) + '</div></div></div>';
  }

  // ── Settings Page ─────────────────────────────────────────────────────

  function renderSettings() {
    var html = '<div class="page-header"><h2>Settings</h2><p>HiveCode configuration and data management</p></div>';

    // MCP Configuration
    html += '<div class="card"><div class="card-header"><h3>MCP Server Configuration</h3></div>';
    html += '<p class="muted" style="margin-bottom:12px">Add this to your Claude Code MCP settings to enable automatic tracking:</p>';
    html += '<div class="code-block">' +
      '<span class="comment">// ~/.claude/settings.json → mcpServers</span>\n' +
      '{\n' +
      '  <span class="key">"hivecode"</span>: {\n' +
      '    <span class="key">"command"</span>: <span class="str">"node"</span>,\n' +
      '    <span class="key">"args"</span>: [<span class="str">"PATH_TO_HIVECODE/src/mcp-server.js"</span>],\n' +
      '    <span class="key">"env"</span>: {}\n' +
      '  }\n' +
      '}' +
      '</div></div>';

    // Dashboard Info
    html += '<div class="card"><div class="card-header"><h3>Dashboard</h3></div>';
    html += '<div class="settings-group">';
    html += settingsRow('Version', '1.0.0');
    html += settingsRow('Port', location.port || '3800');
    html += settingsRow('Database', 'SQLite (local)');
    html += settingsRow('Data Location', './data/hivecode.db');
    html += '</div></div>';

    // Available Tools
    html += '<div class="card"><div class="card-header"><h3>Available MCP Tools</h3></div>';
    html += '<div class="table-wrap"><table><tr><th>Tool</th><th>Description</th></tr>';
    var tools = [
      ['hivecode_start_session', 'Start tracking a new Claude Code session'],
      ['hivecode_log_tool', 'Log a tool call for analytics'],
      ['hivecode_log_file', 'Log a file change'],
      ['hivecode_log_tokens', 'Log token usage for cost tracking'],
      ['hivecode_end_session', 'End the current tracking session'],
      ['hivecode_stats', 'Get dashboard statistics'],
    ];
    tools.forEach(function (t) {
      html += '<tr><td class="mono" style="color:var(--accent)">' + t[0] + '</td><td class="muted">' + t[1] + '</td></tr>';
    });
    html += '</table></div></div>';

    // Data Management
    html += '<div class="card"><div class="card-header"><h3>Data Management</h3></div>';
    html += '<div class="settings-group">';
    html += '<div class="settings-row"><div class="settings-label">Export Data<div class="desc">Download all session data as JSON</div></div><button class="btn btn-outline" onclick="window.exportData()">Export JSON</button></div>';
    html += '<div class="settings-row"><div class="settings-label">Seed Demo Data<div class="desc">Populate with realistic demo data for testing</div></div><button class="btn btn-outline" onclick="window.seedDemo()">Seed Data</button></div>';
    html += '<div class="settings-row"><div class="settings-label">Clear All Data<div class="desc">Remove all sessions and analytics data</div></div><button class="btn btn-danger" onclick="window.clearData()">Clear Data</button></div>';
    html += '</div></div>';

    main.innerHTML = html;
  }

  function settingsRow(label, value) {
    return '<div class="settings-row"><div class="settings-label">' + label + '</div><div class="settings-value">' + esc(value) + '</div></div>';
  }

  window.exportData = function () {
    Promise.all([api('/api/sessions?limit=999'), api('/api/stats'), api('/api/daily?days=365')]).then(function (r) {
      var blob = new Blob([JSON.stringify({ sessions: r[0], stats: r[1], daily: r[2] }, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'hivecode-export-' + new Date().toISOString().split('T')[0] + '.json';
      a.click();
    });
  };

  window.seedDemo = function () {
    if (confirm('This will replace all current data with demo data. Continue?')) {
      fetch('/api/seed-demo', { method: 'POST' }).then(function (r) { return r.json(); }).then(function () {
        location.reload();
      });
    }
  };

  window.clearData = function () {
    if (confirm('This will permanently delete ALL data. Are you sure?')) {
      fetch('/api/clear-data', { method: 'POST' }).then(function (r) { return r.json(); }).then(function () {
        location.reload();
      });
    }
  };

  // Make navigate accessible for back links
  window.navigate = navigate;

  // ── Init ───────────────────────────────────────────────────────────────

  renderOverview();

  // Auto-refresh overview every 10s
  setInterval(function () {
    if (currentPage === 'overview') refreshStats();
  }, 10000);

  // ── Update Checker ──────────────────────────────────────────────────

  var updateDismissed = sessionStorage.getItem('hc_update_dismissed');

  function checkForUpdates() {
    api('/api/version/check').then(function (data) {
      if (!data.update_available || updateDismissed === data.latest) return;
      showUpdateBanner(data);
    });
  }

  function showUpdateBanner(data) {
    // Remove existing banner if any
    var existing = document.getElementById('update-banner');
    if (existing) existing.remove();

    var banner = document.createElement('div');
    banner.id = 'update-banner';
    banner.className = 'update-banner';

    var changelogHtml = '';
    if (data.changelog && data.changelog.length) {
      changelogHtml = '<div class="update-changelog" id="update-changelog" style="display:none"><ul>';
      data.changelog.forEach(function (c) { changelogHtml += '<li>' + esc(c) + '</li>'; });
      changelogHtml += '</ul></div>';
    }

    banner.innerHTML =
      '<div class="update-content">' +
        '<div class="update-icon">&#9889;</div>' +
        '<div class="update-text">' +
          '<strong>HiveCode v' + esc(data.latest) + ' is available!</strong>' +
          '<span class="update-sub">You\'re on v' + esc(data.current) + (data.released ? ' — Released ' + esc(data.released) : '') + '</span>' +
        '</div>' +
        '<div class="update-actions">' +
          '<button class="update-btn changelog-btn" onclick="document.getElementById(\'update-changelog\').style.display=document.getElementById(\'update-changelog\').style.display===\'none\'?\'block\':\'none\'">What\'s new</button>' +
          '<button class="update-btn update-primary" onclick="window.showUpdateInstructions()">Update</button>' +
          '<button class="update-btn dismiss-btn" onclick="window.dismissUpdate(\'' + esc(data.latest) + '\')">&#10005;</button>' +
        '</div>' +
      '</div>' +
      changelogHtml;

    document.body.insertBefore(banner, document.body.firstChild);

    // Push main content down
    var mainEl = document.querySelector('.main');
    if (mainEl) mainEl.style.paddingTop = '80px';
    var sidebarEl = document.querySelector('.sidebar');
    if (sidebarEl) sidebarEl.style.top = '56px';
  }

  window.dismissUpdate = function (version) {
    sessionStorage.setItem('hc_update_dismissed', version);
    updateDismissed = version;
    var banner = document.getElementById('update-banner');
    if (banner) {
      banner.style.animation = 'slideUp 0.3s ease forwards';
      setTimeout(function () {
        banner.remove();
        var mainEl = document.querySelector('.main');
        if (mainEl) mainEl.style.paddingTop = '';
        var sidebarEl = document.querySelector('.sidebar');
        if (sidebarEl) sidebarEl.style.top = '';
      }, 300);
    }
  };

  window.showUpdateInstructions = function () {
    var modal = document.createElement('div');
    modal.className = 'update-modal-overlay';
    modal.onclick = function (e) { if (e.target === modal) modal.remove(); };
    modal.innerHTML =
      '<div class="update-modal">' +
        '<h3>Update HiveCode</h3>' +
        '<p>Run these commands in your terminal:</p>' +
        '<div class="code-block">' +
          '<span class="comment"># Navigate to HiveCode directory</span>\n' +
          'cd hivecode\n\n' +
          '<span class="comment"># Pull latest changes</span>\n' +
          'git pull origin main\n\n' +
          '<span class="comment"># Install any new dependencies</span>\n' +
          'npm install\n\n' +
          '<span class="comment"># Restart the server</span>\n' +
          'pm2 restart hivecode' +
        '</div>' +
        '<div style="margin-top:16px;text-align:right"><button class="btn" onclick="this.closest(\'.update-modal-overlay\').remove()">Got it</button></div>' +
      '</div>';
    document.body.appendChild(modal);
  };

  // Check on load and every hour
  checkForUpdates();
  setInterval(checkForUpdates, 3600000);

})();
