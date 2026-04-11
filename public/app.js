/* HiveCode Dashboard v2.0 — by Zedox Development */
(function () {
  'use strict';

  var main = document.getElementById('main-content');
  var wsLabel = document.getElementById('ws-label');
  var wsDot = document.getElementById('ws-status');
  var currentPage = 'overview';
  var feedItems = [];
  var stats = null;
  var ws = null;
  var wsRetryCount = 0;

  // ── Global Filters ──────────────────────────────────────────────────────
  var timeRange = localStorage.getItem('hc_timerange') || 'all';
  var currentProject = localStorage.getItem('hc_project') || '';
  var projects = [];

  function getFilterParams() {
    var params = [];
    if (timeRange && timeRange !== 'all') {
      var now = new Date();
      var since;
      if (timeRange === '24h') since = new Date(now - 86400000);
      else if (timeRange === '7d') since = new Date(now - 7 * 86400000);
      else if (timeRange === '30d') since = new Date(now - 30 * 86400000);
      else if (timeRange === '90d') since = new Date(now - 90 * 86400000);
      if (since) params.push('since=' + since.toISOString());
    }
    if (currentProject) params.push('project=' + encodeURIComponent(currentProject));
    return params.length ? '?' + params.join('&') : '';
  }

  function appendFilters(url) {
    var fp = getFilterParams();
    if (!fp) return url;
    return url + (url.includes('?') ? '&' + fp.slice(1) : fp);
  }

  // ── Theme ───────────────────────────────────────────────────────────────
  var theme = localStorage.getItem('hc_theme') || 'dark';

  function applyTheme(t) {
    theme = t;
    document.documentElement.dataset.theme = t;
    localStorage.setItem('hc_theme', t);
    var btn = document.getElementById('theme-toggle');
    if (btn) btn.textContent = t === 'dark' ? '☀' : '🌙';
  }

  function toggleTheme() {
    applyTheme(theme === 'dark' ? 'light' : 'dark');
    // Re-render current page to update charts
    navigate(currentPage);
  }

  applyTheme(theme);

  // Chart color helpers — read from CSS custom properties
  function chartColor(prop) {
    return getComputedStyle(document.documentElement).getPropertyValue(prop).trim() || '#6b6b80';
  }
  function chartGrid() { return chartColor('--border'); }
  function chartText() { return chartColor('--text-muted'); }
  function chartBg() { return chartColor('--bg'); }

  // ── Notifications ─────────────────────────────────────────────────────

  var notifPrefs = JSON.parse(localStorage.getItem('hc_notif_prefs') || '{"session":true,"tool_fail":true,"budget":true,"file":false,"browser":false}');

  function showNotification(msg, type) {
    var existing = document.getElementById('hc-notification');
    if (existing) existing.remove();
    var el = document.createElement('div');
    el.id = 'hc-notification';
    el.className = 'notification notification-' + (type || 'info');
    el.innerHTML = '<span>' + esc(msg) + '</span><button onclick="this.parentElement.remove()">&times;</button>';
    document.body.appendChild(el);
    setTimeout(function () { if (el.parentElement) el.remove(); }, 5000);
  }

  function browserNotify(title, body) {
    if (!notifPrefs.browser || typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      new Notification(title, { body: body, icon: '/favicon.ico' });
    }
  }

  // ── API Helper ────────────────────────────────────────────────────────

  function api(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).catch(function (err) {
      console.error('API error:', url, err);
      showNotification('Failed to load data — check connection', 'error');
      return null;
    });
  }

  function apiPost(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) { return r.json(); }).catch(function (err) {
      console.error('API POST error:', url, err);
      showNotification('Request failed — check connection', 'error');
      return null;
    });
  }

  // ── Loading Skeleton ──────────────────────────────────────────────────

  function skeleton(type) {
    if (type === 'stats') {
      return '<div class="stats-grid">' +
        '<div class="stat-card skeleton-card"><div class="skeleton-line w40"></div><div class="skeleton-line w60 tall"></div></div>'.repeat(5) +
        '</div>';
    }
    if (type === 'table') {
      return '<div class="card"><div class="skeleton-line w30" style="margin-bottom:16px"></div>' +
        '<div class="skeleton-line w100"></div><div class="skeleton-line w90"></div><div class="skeleton-line w95"></div><div class="skeleton-line w85"></div><div class="skeleton-line w90"></div>' +
        '</div>';
    }
    if (type === 'chart') {
      return '<div class="card"><div class="skeleton-line w30" style="margin-bottom:16px"></div><div class="chart-container"><div class="skeleton-chart"></div></div></div>';
    }
    return '<div class="card"><div class="skeleton-line w60"></div></div>';
  }

  // ── WebSocket ─────────────────────────────────────────────────────────

  function connectWs() {
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    try {
      ws = new WebSocket(proto + '//' + location.host);
    } catch (e) {
      wsLabel.textContent = 'Connection failed';
      wsDot.className = 'status-dot offline';
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      wsRetryCount = 0;
      wsLabel.textContent = 'Connected';
      wsDot.className = 'status-dot online live-pulse';
    };

    ws.onclose = function () { scheduleReconnect(); };
    ws.onerror = function () {};

    var updateQueued = false;
    ws.onmessage = function (e) {
      try {
        var msg = JSON.parse(e.data);
        if (msg.type === 'init') {
          stats = msg.data;
          if (currentPage === 'overview') renderOverview();
        } else {
          feedItems.unshift(msg);
          if (feedItems.length > 200) feedItems = feedItems.slice(0, 200);

          // Notification handling
          if (msg.type === 'session:start' && notifPrefs.session) browserNotify('Session Started', msg.data.id);
          if (msg.type === 'session:end' && notifPrefs.session) browserNotify('Session Ended', msg.data.summary || msg.data.id);
          if (msg.type === 'tool:call' && !msg.data.success && notifPrefs.tool_fail) browserNotify('Tool Failed', msg.data.tool);
          if (msg.type === 'budget:warning' && notifPrefs.budget) {
            showNotification('Budget warning: ' + msg.data.message, 'error');
            browserNotify('Budget Warning', msg.data.message);
          }

          if (!updateQueued) {
            updateQueued = true;
            requestAnimationFrame(function () {
              if (currentPage === 'feed') renderFeed();
              if (currentPage === 'overview') refreshStats();
              updateQueued = false;
            });
          }
        }
      } catch (err) {}
    };
  }

  function scheduleReconnect() {
    wsRetryCount++;
    var delay = Math.min(3000 * wsRetryCount, 30000);
    wsLabel.textContent = 'Reconnecting in ' + Math.ceil(delay / 1000) + 's...';
    wsDot.className = 'status-dot offline';
    setTimeout(connectWs, delay);
  }

  connectWs();

  // ── Mobile hamburger ──────────────────────────────────────────────────

  var hamburger = document.getElementById('hamburger');
  var sidebar = document.querySelector('.sidebar');
  var overlay = document.getElementById('sidebar-overlay');

  if (hamburger) {
    hamburger.addEventListener('click', function () {
      var isOpen = hamburger.classList.toggle('open');
      sidebar.classList.toggle('open');
      overlay.classList.toggle('show');
      document.body.style.overflow = isOpen ? 'hidden' : '';
    });
  }
  if (overlay) {
    overlay.addEventListener('click', function () {
      hamburger.classList.remove('open');
      sidebar.classList.remove('open');
      overlay.classList.remove('show');
      document.body.style.overflow = '';
    });
  }

  // ── Navigation ─────────────────────────────────────────────────────────

  var pageTitles = {
    overview: 'Dashboard', sessions: 'Sessions', tools: 'Tool Analytics',
    files: 'File Changes', costs: 'Cost Tracking', feed: 'Activity Feed',
    settings: 'Settings', compare: 'Session Comparison'
  };

  document.querySelectorAll('.nav-item').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      document.querySelectorAll('.nav-item').forEach(function (n) { n.classList.remove('active'); n.removeAttribute('aria-current'); });
      el.classList.add('active');
      el.setAttribute('aria-current', 'page');
      currentPage = el.dataset.page;
      navigate(currentPage);
      if (hamburger) {
        hamburger.classList.remove('open');
        sidebar.classList.remove('open');
        if (overlay) overlay.classList.remove('show');
        document.body.style.overflow = '';
      }
    });
  });

  // Keyboard nav + global search shortcut
  document.addEventListener('keydown', function (e) {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    var pages = ['overview', 'sessions', 'tools', 'files', 'costs', 'feed', 'settings'];
    var idx = pages.indexOf(currentPage);
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      navigateToPage(pages[(idx + 1) % pages.length]);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      navigateToPage(pages[(idx - 1 + pages.length) % pages.length]);
    } else if (e.key === 'r' && !e.ctrlKey && !e.metaKey) {
      if (currentPage === 'overview') refreshStats();
    } else if (e.key === '/' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      openSearch();
    }
  });

  function navigateToPage(page) {
    document.querySelectorAll('.nav-item').forEach(function (n) {
      n.classList.remove('active');
      n.removeAttribute('aria-current');
      if (n.dataset.page === page) { n.classList.add('active'); n.setAttribute('aria-current', 'page'); }
    });
    currentPage = page;
    navigate(page);
  }

  function navigate(page) {
    document.title = 'HiveCode — ' + (pageTitles[page] || 'Dashboard');
    main.style.animation = 'none';
    main.offsetHeight;
    main.style.animation = 'fadeIn 0.2s ease';
    switch (page) {
      case 'overview': renderOverview(); break;
      case 'sessions': renderSessions(); break;
      case 'tools': renderTools(); break;
      case 'files': renderFiles(); break;
      case 'costs': renderCosts(); break;
      case 'feed': renderFeed(); break;
      case 'settings': renderSettings(); break;
      case 'compare': renderCompare(); break;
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
  function parseTS(ts) {
    if (!ts) return null;
    var d = new Date(ts + (ts.includes('Z') || ts.includes('+') ? '' : 'Z'));
    return isNaN(d.getTime()) ? null : d;
  }
  function timeAgo(ts) {
    var d = parseTS(ts);
    if (!d) return '-';
    var diff = Date.now() - d.getTime();
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
    return Math.floor(diff / 86400000) + 'd ago';
  }
  function shortTime(ts) {
    var d = parseTS(ts);
    return d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  }
  function formatBytes(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  }

  function copyToClipboard(text) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { showNotification('Copied to clipboard', 'success'); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showNotification('Copied to clipboard', 'success');
    }
  }

  // ── CSV Export ─────────────────────────────────────────────────────────

  function csvFromArray(headers, rows) {
    var lines = [headers.join(',')];
    rows.forEach(function (row) {
      lines.push(row.map(function (cell) {
        var s = String(cell == null ? '' : cell);
        return s.includes(',') || s.includes('"') || s.includes('\n') ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(','));
    });
    return lines.join('\n');
  }

  function downloadFile(content, filename, type) {
    var blob = new Blob([content], { type: type || 'text/plain' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  }

  // ── Filter Bar (Time Range + Project) ─────────────────────────────────

  function filterBar() {
    var ranges = [
      { v: '24h', l: '24h' }, { v: '7d', l: '7d' }, { v: '30d', l: '30d' },
      { v: '90d', l: '90d' }, { v: 'all', l: 'All Time' }
    ];
    var html = '<div class="filter-bar">';
    html += '<div class="filter-group"><span class="filter-label">Range:</span>';
    ranges.forEach(function (r) {
      html += '<button class="filter-btn' + (timeRange === r.v ? ' active' : '') + '" onclick="window.setTimeRange(\'' + r.v + '\')">' + r.l + '</button>';
    });
    html += '</div>';

    if (projects.length > 1) {
      html += '<div class="filter-group"><span class="filter-label">Project:</span>';
      html += '<select class="filter-select" onchange="window.setProject(this.value)">';
      html += '<option value="">All Projects</option>';
      projects.forEach(function (p) {
        var name = (p.working_dir || '').split('/').pop() || p.working_dir;
        html += '<option value="' + esc(p.working_dir) + '"' + (currentProject === p.working_dir ? ' selected' : '') + '>' + esc(name) + ' (' + p.session_count + ')</option>';
      });
      html += '</select></div>';
    }

    html += '</div>';
    return html;
  }

  window.setTimeRange = function (r) {
    timeRange = r;
    localStorage.setItem('hc_timerange', r);
    navigate(currentPage);
  };
  window.setProject = function (p) {
    currentProject = p;
    localStorage.setItem('hc_project', p);
    navigate(currentPage);
  };

  // ── Canvas Charts ─────────────────────────────────────────────────────

  function initCanvas(canvasId) {
    var canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);
    return { ctx: ctx, w: rect.width, h: rect.height, canvas: canvas };
  }

  function drawBarChart(canvasId, labels, datasets, opts) {
    var c = initCanvas(canvasId);
    if (!c) return;
    var ctx = c.ctx, w = c.w, h = c.h;
    try {
      var padTop = 20, padBottom = 40, padLeft = 55, padRight = 20;
      var chartW = w - padLeft - padRight, chartH = h - padTop - padBottom;
      var maxVal = 0;
      datasets.forEach(function (ds) { ds.data.forEach(function (v) { if (v > maxVal) maxVal = v; }); });
      if (maxVal === 0) maxVal = 1;

      ctx.strokeStyle = chartGrid();
      ctx.lineWidth = 1;
      ctx.fillStyle = chartText();
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'right';

      for (var g = 0; g <= 5; g++) {
        var gy = padTop + chartH - (g / 5) * chartH;
        ctx.beginPath(); ctx.moveTo(padLeft, gy); ctx.lineTo(w - padRight, gy); ctx.stroke();
        var lbl = opts && opts.formatY ? opts.formatY(maxVal * g / 5) : Math.round(maxVal * g / 5).toLocaleString();
        ctx.fillText(lbl, padLeft - 8, gy + 3);
      }

      var barGroupW = chartW / labels.length;
      var barW = Math.min(barGroupW * 0.6 / datasets.length, 30);
      datasets.forEach(function (ds, di) {
        ds.data.forEach(function (val, i) {
          var barH = Math.max((val / maxVal) * chartH, val > 0 ? 2 : 0);
          var x = padLeft + i * barGroupW + (barGroupW - barW * datasets.length) / 2 + di * barW;
          var y = padTop + chartH - barH;
          var grad = ctx.createLinearGradient(x, y, x, y + barH);
          grad.addColorStop(0, ds.color || '#f59e0b');
          grad.addColorStop(1, (ds.colorEnd || ds.color || '#d97706') + '88');
          ctx.fillStyle = grad;
          var r = Math.min(3, barW / 2, barH / 2);
          ctx.beginPath(); ctx.moveTo(x, y + barH); ctx.lineTo(x, y + r);
          ctx.quadraticCurveTo(x, y, x + r, y); ctx.lineTo(x + barW - r, y);
          ctx.quadraticCurveTo(x + barW, y, x + barW, y + r); ctx.lineTo(x + barW, y + barH);
          ctx.closePath(); ctx.fill();
        });
      });

      ctx.fillStyle = chartText();
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'center';
      var step = labels.length > 14 ? 3 : labels.length > 7 ? 2 : 1;
      labels.forEach(function (l, i) {
        if (i % step === 0) ctx.fillText(l, padLeft + i * barGroupW + barGroupW / 2, h - padBottom + 16);
      });
    } catch (e) { console.error('Chart error:', e); }
  }

  function drawLineChart(canvasId, labels, datasets) {
    var c = initCanvas(canvasId);
    if (!c) return;
    var ctx = c.ctx, w = c.w, h = c.h;
    try {
      var padTop = 20, padBottom = 40, padLeft = 55, padRight = 20;
      var chartW = w - padLeft - padRight, chartH = h - padTop - padBottom;
      var maxVal = 0;
      datasets.forEach(function (ds) { ds.data.forEach(function (v) { if (v > maxVal) maxVal = v; }); });
      if (maxVal === 0) maxVal = 1;

      ctx.strokeStyle = chartGrid();
      ctx.lineWidth = 1;
      ctx.fillStyle = chartText();
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'right';
      for (var g = 0; g <= 5; g++) {
        var gy = padTop + chartH - (g / 5) * chartH;
        ctx.beginPath(); ctx.moveTo(padLeft, gy); ctx.lineTo(w - padRight, gy); ctx.stroke();
        ctx.fillText(Math.round(maxVal * g / 5).toLocaleString(), padLeft - 8, gy + 3);
      }

      datasets.forEach(function (ds) {
        if (!ds.data.length) return;
        ctx.strokeStyle = ds.color || '#f59e0b';
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ds.data.forEach(function (val, i) {
          var x = padLeft + (i / (labels.length - 1 || 1)) * chartW;
          var y = padTop + chartH - (val / maxVal) * chartH;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        var lastX = padLeft + ((ds.data.length - 1) / (labels.length - 1 || 1)) * chartW;
        ctx.lineTo(lastX, padTop + chartH);
        ctx.lineTo(padLeft, padTop + chartH);
        ctx.closePath();
        ctx.fillStyle = (ds.color || '#f59e0b') + '15';
        ctx.fill();
        ds.data.forEach(function (val, i) {
          var x = padLeft + (i / (labels.length - 1 || 1)) * chartW;
          var y = padTop + chartH - (val / maxVal) * chartH;
          ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2);
          ctx.fillStyle = ds.color || '#f59e0b'; ctx.fill();
        });
      });

      ctx.fillStyle = chartText();
      ctx.font = '10px Inter, sans-serif';
      ctx.textAlign = 'center';
      var step = labels.length > 14 ? 3 : labels.length > 7 ? 2 : 1;
      labels.forEach(function (l, i) {
        if (i % step === 0) ctx.fillText(l, padLeft + (i / (labels.length - 1 || 1)) * chartW, h - padBottom + 16);
      });
    } catch (e) { console.error('Chart error:', e); }
  }

  function drawDonutChart(canvasId, segments) {
    var c = initCanvas(canvasId);
    if (!c) return;
    var ctx = c.ctx, w = c.w, h = c.h;
    try {
      var cx = w / 2, cy = h / 2;
      var radius = Math.min(cx, cy) - 30;
      var innerRadius = radius * 0.55;
      var total = segments.reduce(function (a, s) { return a + s.value; }, 0);
      if (total === 0) return;

      var startAngle = -Math.PI / 2;
      segments.forEach(function (seg) {
        var sliceAngle = (seg.value / total) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, startAngle, startAngle + sliceAngle);
        ctx.arc(cx, cy, innerRadius, startAngle + sliceAngle, startAngle, true);
        ctx.closePath();
        ctx.fillStyle = seg.color;
        ctx.fill();
        startAngle += sliceAngle;
      });

      // Center text
      ctx.fillStyle = chartColor('--text');
      ctx.font = 'bold 18px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatNum(total), cx, cy - 8);
      ctx.font = '11px Inter, sans-serif';
      ctx.fillStyle = chartText();
      ctx.fillText('total calls', cx, cy + 12);
    } catch (e) { console.error('Donut error:', e); }
  }

  function drawSparkline(canvasId, data, color) {
    var canvas = document.getElementById(canvasId);
    if (!canvas || !data || !data.length) return;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.offsetWidth * dpr;
    canvas.height = canvas.offsetHeight * dpr;
    ctx.scale(dpr, dpr);
    var w = canvas.offsetWidth, h = canvas.offsetHeight;
    var max = Math.max.apply(null, data) || 1;
    var pad = 2;

    ctx.strokeStyle = color || '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    data.forEach(function (v, i) {
      var x = pad + (i / (data.length - 1 || 1)) * (w - pad * 2);
      var y = h - pad - (v / max) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  // ── Global Search ─────────────────────────────────────────────────────

  function openSearch() {
    var existing = document.getElementById('search-overlay');
    if (existing) { existing.querySelector('input').focus(); return; }

    var el = document.createElement('div');
    el.id = 'search-overlay';
    el.className = 'search-overlay';
    el.innerHTML =
      '<div class="search-modal">' +
        '<input type="text" class="search-modal-input" placeholder="Search sessions, files, tools..." autofocus>' +
        '<div class="search-results" id="search-results"><div class="search-hint">Type at least 2 characters...</div></div>' +
      '</div>';
    el.addEventListener('click', function (e) { if (e.target === el) el.remove(); });
    document.body.appendChild(el);

    var input = el.querySelector('input');
    var timeout;
    input.addEventListener('input', function () {
      clearTimeout(timeout);
      var q = input.value.trim();
      if (q.length < 2) {
        document.getElementById('search-results').innerHTML = '<div class="search-hint">Type at least 2 characters...</div>';
        return;
      }
      timeout = setTimeout(function () {
        api('/api/search?q=' + encodeURIComponent(q)).then(function (data) {
          if (!data) return;
          var r = document.getElementById('search-results');
          if (!r) return;
          var html = '';
          if (data.sessions && data.sessions.length) {
            html += '<div class="search-group"><div class="search-group-label">Sessions</div>';
            data.sessions.forEach(function (s) {
              html += '<div class="search-item" onclick="document.getElementById(\'search-overlay\').remove();window.showSession(\'' + esc(s.id) + '\')"><span class="search-icon">&#9654;</span><span class="mono">' + esc(s.id) + '</span><span class="muted">' + esc((s.working_dir || '').split('/').pop()) + '</span></div>';
            });
            html += '</div>';
          }
          if (data.files && data.files.length) {
            html += '<div class="search-group"><div class="search-group-label">Files</div>';
            data.files.forEach(function (f) {
              html += '<div class="search-item" onclick="document.getElementById(\'search-overlay\').remove();window.navigateToPage(\'files\')"><span class="search-icon">&#9998;</span><span class="mono truncate">' + esc(f.file_path) + '</span><span class="muted">' + f.change_count + ' changes</span></div>';
            });
            html += '</div>';
          }
          if (data.tools && data.tools.length) {
            html += '<div class="search-group"><div class="search-group-label">Tools</div>';
            data.tools.forEach(function (t) {
              html += '<div class="search-item" onclick="document.getElementById(\'search-overlay\').remove();window.navigateToPage(\'tools\')"><span class="search-icon">&#9881;</span><span class="mono">' + esc(t.tool_name) + '</span><span class="muted">' + t.count + ' calls, ' + t.success_rate + '% success</span></div>';
            });
            html += '</div>';
          }
          if (!html) html = '<div class="search-hint">No results found</div>';
          r.innerHTML = html;
        });
      }, 250);
    });
    input.addEventListener('keydown', function (e) { if (e.key === 'Escape') el.remove(); });
  }

  // ── Overview Page ──────────────────────────────────────────────────────

  function renderOverview() {
    main.innerHTML = filterBar() +
      '<div class="page-header"><h2>Dashboard</h2><p>Real-time monitoring for your Claude Code sessions</p></div>' +
      '<div id="insights-container"></div>' +
      skeleton('stats') +
      skeleton('chart') +
      '<div class="grid-2">' + skeleton('table') + skeleton('table') + '</div>';

    refreshStats();
    loadInsights();
  }

  function loadInsights() {
    api('/api/insights').then(function (data) {
      if (!data || !data.insights || !data.insights.length) return;
      var el = document.getElementById('insights-container');
      if (!el) return;
      var html = '<div class="insights-grid">';
      data.insights.slice(0, 4).forEach(function (ins) {
        html += '<div class="insight-card" ' + (ins.session_id ? 'onclick="window.showSession(\'' + ins.session_id + '\')" style="cursor:pointer"' : '') + '>' +
          '<div class="insight-icon">' + ins.icon + '</div>' +
          '<div class="insight-body"><div class="insight-title">' + esc(ins.title) + '</div><div class="insight-detail">' + esc(ins.detail) + '</div></div></div>';
      });
      html += '</div>';
      el.innerHTML = html;
    });
  }

  function refreshStats() {
    api(appendFilters('/api/stats')).then(function (data) {
      if (!data) return;
      stats = data;
      var t = data.totals || {};
      var grid = document.querySelector('.stats-grid');
      if (!grid) return;

      grid.innerHTML =
        statCard('Sessions', formatNum(t.total_sessions), data.active_sessions && data.active_sessions.length ? data.active_sessions.length + ' active' : '', data.active_sessions && data.active_sessions.length ? 'up' : '') +
        statCard('Tool Calls', formatNum(t.total_tool_calls), '', '') +
        statCard('Files Changed', formatNum(t.total_files_changed), '', '') +
        statCard('Tokens Used', formatNum(t.total_tokens), '', '') +
        statCard('Est. Cost', formatCostShort(t.total_cost), '', '');

      api(appendFilters('/api/daily?days=14')).then(function (daily) {
        if (!daily || !daily.stats || !daily.stats.length) return;
        var sorted = daily.stats.slice().reverse();
        var labels = sorted.map(function (d) { return d.date.slice(5); });
        var chartCard = document.querySelector('.stats-grid').nextElementSibling;
        if (chartCard && chartCard.classList.contains('card')) {
          chartCard.innerHTML =
            '<div class="card-header"><h3>Activity — Last 14 Days</h3></div>' +
            '<div class="chart-container"><canvas id="overview-chart"></canvas></div>' +
            '<div class="chart-legend">' +
              '<div class="chart-legend-item"><div class="chart-legend-dot" style="background:#f59e0b"></div> Sessions</div>' +
              '<div class="chart-legend-item"><div class="chart-legend-dot" style="background:#3b82f6"></div> Tool Calls (x0.1)</div>' +
            '</div>';
        }
        drawBarChart('overview-chart', labels, [
          { data: sorted.map(function (d) { return d.sessions; }), color: '#f59e0b', colorEnd: '#d97706' },
          { data: sorted.map(function (d) { return Math.round(d.tool_calls * 0.1); }), color: '#3b82f6', colorEnd: '#2563eb' },
        ]);
      });

      var panelsContainer = document.querySelector('.grid-2');
      if (!panelsContainer) return;

      var sessHtml = '<div class="card"><div class="card-header"><h3>Recent Sessions</h3></div>';
      var recent = data.recent_sessions || [];
      if (recent.length) {
        sessHtml += '<div class="table-wrap"><table><tr><th>Session</th><th>Status</th><th>Tools</th><th>Files</th><th>Cost</th><th>Time</th></tr>';
        recent.slice(0, 8).forEach(function (s) {
          var badge = s.status === 'active' ? '<span class="badge badge-green glow-green">Active</span>' : '<span class="badge badge-amber">Done</span>';
          sessHtml += '<tr style="cursor:pointer" onclick="window.showSession(\'' + s.id + '\')"><td class="mono">' + esc(s.id).slice(0, 14) + '</td><td>' + badge + '</td><td>' + s.tool_calls + '</td><td>' + s.files_changed + '</td><td class="mono">' + formatCost(s.total_cost) + '</td><td class="muted">' + timeAgo(s.started_at) + '</td></tr>';
        });
        sessHtml += '</table></div>';
      } else {
        sessHtml += '<div class="empty-state"><div class="icon">&#9654;</div><h3>No sessions yet</h3><p>Start using Claude Code and sessions will appear here.</p></div>';
      }
      sessHtml += '</div>';

      var toolsHtml = '<div class="card"><div class="card-header"><h3>Top Tools</h3></div>';
      var topTools = data.top_tools || [];
      if (topTools.length) {
        var maxCount = topTools[0].count;
        topTools.slice(0, 8).forEach(function (t) {
          var pct = maxCount > 0 ? (t.count / maxCount * 100) : 0;
          toolsHtml += '<div class="tool-row"><div class="tool-name">' + esc(t.tool_name) + '</div><div class="tool-bar"><div class="tool-fill" style="width:' + pct + '%"></div></div><div class="tool-count">' + t.count + '</div></div>';
        });
      } else {
        toolsHtml += '<div class="empty-state"><div class="icon">&#9881;</div><h3>No tool data</h3><p>Tool usage analytics will appear here.</p></div>';
      }
      toolsHtml += '</div>';

      panelsContainer.innerHTML = sessHtml + toolsHtml;
    });
  }

  function statCard(label, value, change, dir) {
    return '<div class="stat-card"><div class="label">' + label + '</div><div class="value">' + value + '</div>' + (change ? '<div class="change ' + dir + '">' + change + '</div>' : '') + '</div>';
  }

  // ── Sessions Page ──────────────────────────────────────────────────────

  var sessionFilter = 'all';
  var sessionSearch = sessionStorage.getItem('hc_session_search') || '';
  var sessionPage = 0;
  var SESSIONS_PER_PAGE = 25;
  var compareIds = [];

  function renderSessions() {
    main.innerHTML = filterBar() +
      '<div class="page-header"><h2>Sessions</h2><p>All Claude Code sessions tracked by HiveCode</p></div>' +
      '<div class="input-row">' +
        '<input class="search-input" id="session-search" placeholder="Search sessions..." value="' + esc(sessionSearch) + '">' +
        '<button class="filter-btn' + (sessionFilter === 'all' ? ' active' : '') + '" onclick="window.filterSessions(\'all\')">All</button>' +
        '<button class="filter-btn' + (sessionFilter === 'active' ? ' active' : '') + '" onclick="window.filterSessions(\'active\')">Active</button>' +
        '<button class="filter-btn' + (sessionFilter === 'completed' ? ' active' : '') + '" onclick="window.filterSessions(\'completed\')">Completed</button>' +
        (compareIds.length === 2 ? '<button class="btn btn-outline" onclick="window.startCompare()">Compare (' + compareIds.length + ')</button>' : '') +
      '</div>' +
      '<div class="card" id="sessions-list">' + skeleton('table') + '</div>';

    var searchTimeout;
    document.getElementById('session-search').addEventListener('input', function (e) {
      sessionSearch = e.target.value;
      sessionStorage.setItem('hc_session_search', sessionSearch);
      sessionPage = 0;
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(loadSessions, 200);
    });
    loadSessions();
  }

  window.filterSessions = function (f) { sessionFilter = f; sessionPage = 0; renderSessions(); };

  function loadSessions() {
    api(appendFilters('/api/sessions?limit=500')).then(function (data) {
      if (!data) return;
      var el = document.getElementById('sessions-list');
      if (!el) return;
      var sessions = data.sessions || [];
      if (sessionFilter !== 'all') sessions = sessions.filter(function (s) { return s.status === sessionFilter; });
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

      var totalPages = Math.ceil(sessions.length / SESSIONS_PER_PAGE);
      var paginated = sessions.slice(sessionPage * SESSIONS_PER_PAGE, (sessionPage + 1) * SESSIONS_PER_PAGE);

      var html = '<div class="table-wrap"><table><tr><th style="width:30px"></th><th>Session ID</th><th>Status</th><th>Working Dir</th><th>Tools</th><th>Files</th><th>Tokens</th><th>Cost</th><th>Started</th><th>Duration</th></tr>';
      paginated.forEach(function (s) {
        var badge = s.status === 'active' ? '<span class="badge badge-green glow-green">Active</span>' : '<span class="badge badge-amber">Done</span>';
        var startDate = parseTS(s.started_at), endDate = parseTS(s.ended_at);
        var dur = (startDate && endDate) ? formatDuration(endDate - startDate) : 'running...';
        var checked = compareIds.indexOf(s.id) > -1 ? ' checked' : '';
        html += '<tr><td><input type="checkbox" class="compare-check" data-id="' + esc(s.id) + '"' + checked + '></td>' +
          '<td class="mono" style="cursor:pointer" onclick="window.showSession(\'' + s.id + '\')">' + esc(s.id) + '</td><td>' + badge + '</td>' +
          '<td class="truncate muted" title="' + esc(s.working_dir) + '">' + esc((s.working_dir || '').split('/').pop()) + '</td>' +
          '<td>' + s.tool_calls + '</td><td>' + s.files_changed + '</td><td class="mono">' + formatNum(s.total_tokens) + '</td>' +
          '<td class="mono">' + formatCost(s.total_cost) + '</td><td class="muted">' + timeAgo(s.started_at) + '</td><td class="muted">' + dur + '</td></tr>';
      });
      html += '</table></div>';

      // Export button
      html += '<div class="table-actions">';
      html += '<button class="btn btn-small btn-outline" onclick="window.exportSessions()">Export CSV</button>';
      if (totalPages > 1) {
        html += '<div class="pagination">';
        html += '<button class="filter-btn' + (sessionPage === 0 ? '' : ' active') + '" ' + (sessionPage === 0 ? 'disabled' : '') + ' onclick="window.sessionsPageNav(' + (sessionPage - 1) + ')">&larr;</button>';
        html += '<span class="pagination-info">Page ' + (sessionPage + 1) + '/' + totalPages + '</span>';
        html += '<button class="filter-btn' + (sessionPage >= totalPages - 1 ? '' : ' active') + '" ' + (sessionPage >= totalPages - 1 ? 'disabled' : '') + ' onclick="window.sessionsPageNav(' + (sessionPage + 1) + ')">→</button>';
        html += '</div>';
      }
      html += '</div>';

      el.innerHTML = html;

      // Wire up compare checkboxes
      el.querySelectorAll('.compare-check').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var id = cb.dataset.id;
          if (cb.checked) {
            if (compareIds.length >= 2) { compareIds.shift(); }
            compareIds.push(id);
          } else {
            compareIds = compareIds.filter(function (x) { return x !== id; });
          }
          renderSessions();
        });
      });
    });
  }

  window.sessionsPageNav = function (p) { sessionPage = p; loadSessions(); };

  window.exportSessions = function () {
    api(appendFilters('/api/sessions?limit=999')).then(function (data) {
      if (!data || !data.sessions) return;
      var rows = data.sessions.map(function (s) {
        return [s.id, s.status, s.working_dir, s.tool_calls, s.files_changed, s.total_tokens, s.total_cost, s.started_at, s.ended_at, s.summary];
      });
      var csv = csvFromArray(['ID', 'Status', 'Working Dir', 'Tool Calls', 'Files Changed', 'Tokens', 'Cost', 'Started', 'Ended', 'Summary'], rows);
      downloadFile(csv, 'hivecode-sessions-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv');
      showNotification('Sessions exported', 'success');
    });
  };

  window.startCompare = function () {
    if (compareIds.length === 2) { currentPage = 'compare'; navigate('compare'); }
  };

  window.showSession = function (id) {
    api('/api/sessions/' + id).then(function (data) {
      if (!data || !data.session) { showNotification('Session not found', 'error'); return; }
      var s = data.session;
      var startDate = parseTS(s.started_at), endDate = parseTS(s.ended_at);
      var dur = (startDate && endDate) ? formatDuration(endDate - startDate) : 'running...';

      var html = '<div class="page-header"><h2>Session Detail</h2><p class="mono">' + esc(s.id) + ' <button class="btn btn-small btn-outline" onclick="window.hcCopy(\'' + esc(s.id) + '\')">Copy</button></p></div>';
      html += '<div class="stats-grid">' +
        statCard('Status', s.status === 'active' ? 'Active' : 'Completed', '', '') +
        statCard('Duration', dur, '', '') +
        statCard('Tool Calls', '' + s.tool_calls, '', '') +
        statCard('Files Changed', '' + s.files_changed, '', '') +
        statCard('Tokens', formatNum(s.total_tokens), '', '') +
        statCard('Cost', formatCost(s.total_cost), '', '') +
        '</div>';

      if (s.summary) html += '<div class="card"><div class="card-header"><h3>Summary</h3></div><p>' + esc(s.summary) + '</p></div>';
      html += '<div class="card"><div class="card-header"><h3>Working Directory</h3></div><div class="code-block"><span>' + esc(s.working_dir) + '</span><button class="copy-btn" onclick="window.hcCopy(\'' + esc(s.working_dir) + '\')">Copy</button></div></div>';
      html += '<div class="grid-2">';

      // Files
      html += '<div class="card"><div class="card-header"><h3>File Changes</h3><span class="badge badge-blue">' + (data.files ? data.files.length : 0) + '</span></div>';
      if (data.files && data.files.length) {
        html += '<div class="table-wrap"><table><tr><th>File</th><th>Action</th><th>+/-</th><th>Time</th></tr>';
        data.files.forEach(function (f) {
          var color = f.action === 'create' ? 'var(--green)' : f.action === 'delete' ? 'var(--red)' : 'var(--accent)';
          html += '<tr><td class="mono truncate" title="' + esc(f.file_path) + '">' + esc((f.file_path || '').split('/').pop()) + '</td><td style="color:' + color + '">' + f.action + '</td><td class="mono"><span style="color:var(--green)">+' + f.lines_added + '</span> <span style="color:var(--red)">-' + f.lines_removed + '</span></td><td class="muted">' + shortTime(f.timestamp) + '</td></tr>';
        });
        html += '</table></div>';
      } else { html += '<p class="muted" style="padding:16px 0">No file changes recorded.</p>'; }
      html += '</div>';

      // Tools
      html += '<div class="card"><div class="card-header"><h3>Tool Calls</h3><span class="badge badge-blue">' + (data.tools ? data.tools.length : 0) + '</span></div>';
      if (data.tools && data.tools.length) {
        html += '<div class="table-wrap"><table><tr><th>Tool</th><th>Status</th><th>Duration</th><th>Time</th></tr>';
        data.tools.slice(0, 50).forEach(function (t) {
          html += '<tr><td class="mono">' + esc(t.tool_name) + '</td><td>' + (t.success ? '<span class="badge badge-green">OK</span>' : '<span class="badge badge-red">Failed</span>') + '</td><td class="mono">' + formatDuration(t.duration_ms) + '</td><td class="muted">' + shortTime(t.timestamp) + '</td></tr>';
        });
        if (data.tools.length > 50) html += '<tr><td colspan="4" class="muted" style="text-align:center">... and ' + (data.tools.length - 50) + ' more</td></tr>';
        html += '</table></div>';
      } else { html += '<p class="muted" style="padding:16px 0">No tool calls recorded.</p>'; }
      html += '</div></div>';

      // Timeline
      if (data.events && data.events.length) {
        html += '<div class="card"><div class="card-header"><h3>Event Timeline</h3><span class="badge badge-blue">' + data.events.length + '</span></div><div class="timeline">';
        data.events.slice(0, 30).forEach(function (ev) {
          var evData = {}; try { evData = JSON.parse(ev.data); } catch (e) {}
          var cls = ev.type === 'tool_call' ? 'tool' : ev.type === 'file_change' ? 'file' : 'token';
          var desc = ev.type === 'tool_call' ? (evData.tool || 'tool') + (evData.success === false ? ' (failed)' : '') + ' — ' + formatDuration(evData.duration) :
                     ev.type === 'file_change' ? (evData.action || '') + ': ' + ((evData.file || '').split('/').pop()) :
                     'Token usage: ' + formatNum(ev.tokens_used);
          html += '<div class="timeline-item ' + cls + '"><div class="timeline-time">' + shortTime(ev.timestamp) + '</div>' + esc(desc) + '</div>';
        });
        html += '</div></div>';
      }

      html += '<div style="margin-top:16px"><a href="#" onclick="event.preventDefault();window.navigateToPage(\'sessions\')" style="color:var(--accent)">&larr; Back to sessions</a></div>';
      main.innerHTML = html;
    });
  };

  window.navigateToPage = navigateToPage;
  window.toggleTheme = toggleTheme;

  // ── Session Comparison ─────────────────────────────────────────────────

  function renderCompare() {
    if (compareIds.length !== 2) {
      main.innerHTML = '<div class="page-header"><h2>Session Comparison</h2><p>Select 2 sessions from the Sessions page to compare.</p></div>' +
        '<div class="card"><div class="empty-state"><div class="icon">&#128203;</div><h3>No sessions selected</h3><p>Go to Sessions, check 2 boxes, and click Compare.</p></div></div>';
      return;
    }

    main.innerHTML = '<div class="page-header"><h2>Session Comparison</h2><p class="mono">' + esc(compareIds[0]) + ' vs ' + esc(compareIds[1]) + '</p></div>' + skeleton('stats');

    Promise.all([api('/api/sessions/' + compareIds[0]), api('/api/sessions/' + compareIds[1])]).then(function (results) {
      var a = results[0], b = results[1];
      if (!a || !b || !a.session || !b.session) { showNotification('Could not load sessions', 'error'); return; }
      var sa = a.session, sb = b.session;

      function delta(va, vb, fmt) {
        var diff = vb - va;
        var cls = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
        return '<div class="change ' + cls + '">' + (diff > 0 ? '+' : '') + fmt(diff) + '</div>';
      }

      var html = '<div class="compare-grid"><div class="compare-col">';
      html += '<div class="card"><div class="card-header"><h3>Session A</h3></div>';
      html += '<div class="mono muted" style="padding:0 0 8px">' + esc(sa.id) + '</div>';
      html += '<div class="settings-group">' +
        compareRow('Status', sa.status) + compareRow('Tool Calls', sa.tool_calls) +
        compareRow('Files Changed', sa.files_changed) + compareRow('Tokens', formatNum(sa.total_tokens)) +
        compareRow('Cost', formatCost(sa.total_cost)) + '</div></div></div>';

      html += '<div class="compare-col">';
      html += '<div class="card"><div class="card-header"><h3>Session B</h3></div>';
      html += '<div class="mono muted" style="padding:0 0 8px">' + esc(sb.id) + '</div>';
      html += '<div class="settings-group">' +
        compareRow('Status', sb.status) + compareRow('Tool Calls', sb.tool_calls + ' ' + delta(sa.tool_calls, sb.tool_calls, function (v) { return '' + v; }).replace(/<[^>]+>/g, '')) +
        compareRow('Files Changed', sb.files_changed) + compareRow('Tokens', formatNum(sb.total_tokens)) +
        compareRow('Cost', formatCost(sb.total_cost)) + '</div></div></div></div>';

      // Tool overlap
      var toolsA = {}, toolsB = {};
      (a.tools || []).forEach(function (t) { toolsA[t.tool_name] = (toolsA[t.tool_name] || 0) + 1; });
      (b.tools || []).forEach(function (t) { toolsB[t.tool_name] = (toolsB[t.tool_name] || 0) + 1; });
      var allTools = Object.keys(Object.assign({}, toolsA, toolsB)).sort();

      html += '<div class="card"><div class="card-header"><h3>Tool Comparison</h3></div><div class="table-wrap"><table><tr><th>Tool</th><th>Session A</th><th>Session B</th><th>Diff</th></tr>';
      allTools.forEach(function (tool) {
        var ca = toolsA[tool] || 0, cb = toolsB[tool] || 0;
        var diffVal = cb - ca;
        var diffClass = diffVal > 0 ? 'style="color:var(--green)"' : diffVal < 0 ? 'style="color:var(--red)"' : '';
        html += '<tr><td class="mono">' + esc(tool) + '</td><td>' + ca + '</td><td>' + cb + '</td><td ' + diffClass + '>' + (diffVal > 0 ? '+' : '') + diffVal + '</td></tr>';
      });
      html += '</table></div></div>';

      html += '<div style="margin-top:16px"><a href="#" onclick="event.preventDefault();window.navigateToPage(\'sessions\')" style="color:var(--accent)">&larr; Back to sessions</a></div>';
      main.innerHTML = html;
    });
  }

  function compareRow(label, value) {
    return '<div class="settings-row"><div class="settings-label">' + label + '</div><div class="settings-value">' + value + '</div></div>';
  }

  // ── Tools Page ─────────────────────────────────────────────────────────

  function renderTools() {
    main.innerHTML = filterBar() +
      '<div class="page-header"><h2>Tool Analytics</h2><p>Breakdown of tool usage across all sessions</p></div>' +
      '<div class="grid-2">' + skeleton('chart') + skeleton('chart') + '</div>' +
      skeleton('table');

    api(appendFilters('/api/tools?limit=30')).then(function (data) {
      if (!data || !data.tools || !data.tools.length) {
        main.innerHTML = filterBar() + '<div class="page-header"><h2>Tool Analytics</h2></div>' +
          '<div class="card"><div class="empty-state"><div class="icon">&#9881;</div><h3>No tool data yet</h3></div></div>';
        return;
      }

      var colors = ['#f59e0b', '#3b82f6', '#22c55e', '#a78bfa', '#ef4444', '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#14b8a6', '#f43f5e', '#8b5cf6'];
      var maxCount = data.tools[0].count;

      // Donut chart
      var donutHtml = '<div class="card"><div class="card-header"><h3>Distribution</h3></div><div class="chart-container"><canvas id="tools-donut"></canvas></div>';
      donutHtml += '<div class="donut-legend">';
      data.tools.slice(0, 8).forEach(function (t, i) {
        donutHtml += '<div class="chart-legend-item"><div class="chart-legend-dot" style="background:' + colors[i % colors.length] + '"></div> ' + esc(t.tool_name) + ' (' + t.count + ')</div>';
      });
      donutHtml += '</div></div>';

      // Bar chart
      var barHtml = '<div class="card"><div class="card-header"><h3>Usage Bars</h3></div>';
      data.tools.forEach(function (t, i) {
        var pct = maxCount > 0 ? (t.count / maxCount * 100) : 0;
        barHtml += '<div class="tool-row"><div class="tool-name">' + esc(t.tool_name) + '</div><div class="tool-bar"><div class="tool-fill" style="width:' + pct + '%;background:linear-gradient(90deg,' + colors[i % colors.length] + ',' + colors[i % colors.length] + '88)"></div></div><div class="tool-count">' + t.count + '</div></div>';
      });
      barHtml += '</div>';

      // Performance table
      var tableHtml = '<div class="card"><div class="card-header"><h3>Performance</h3><button class="btn btn-small btn-outline" onclick="window.exportTools()">Export CSV</button></div><div class="table-wrap"><table><tr><th>Tool</th><th>Calls</th><th>Success</th><th>Failed</th><th>Avg Duration</th><th>Success Rate</th></tr>';
      data.tools.forEach(function (t) {
        var rate = t.success_rate || (t.count > 0 ? '100.0' : '-');
        var rateNum = parseFloat(rate);
        var rateColor = rateNum >= 95 ? 'var(--green)' : rateNum >= 90 ? 'var(--accent)' : 'var(--red)';
        tableHtml += '<tr><td class="mono">' + esc(t.tool_name) + '</td><td>' + t.count + '</td><td style="color:var(--green)">' + (t.success_count || t.count) + '</td><td style="color:var(--red)">' + (t.fail_count || 0) + '</td><td class="mono">' + formatDuration(Math.round(t.avg_duration || 0)) + '</td><td class="mono" style="color:' + rateColor + '">' + rate + '%</td></tr>';
      });
      tableHtml += '</table></div></div>';

      main.innerHTML = filterBar() + '<div class="page-header"><h2>Tool Analytics</h2><p>Breakdown of tool usage across all sessions</p></div>' +
        '<div class="grid-2">' + donutHtml + barHtml + '</div>' + tableHtml;

      drawDonutChart('tools-donut', data.tools.slice(0, 8).map(function (t, i) {
        return { value: t.count, color: colors[i % colors.length], label: t.tool_name };
      }));
    });
  }

  window.exportTools = function () {
    api(appendFilters('/api/tools?limit=50')).then(function (data) {
      if (!data || !data.tools) return;
      var rows = data.tools.map(function (t) { return [t.tool_name, t.count, t.success_count || t.count, t.fail_count || 0, Math.round(t.avg_duration || 0), t.success_rate || '100']; });
      downloadFile(csvFromArray(['Tool', 'Calls', 'Success', 'Failed', 'Avg Duration (ms)', 'Success Rate (%)'], rows), 'hivecode-tools-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv');
      showNotification('Tools exported', 'success');
    });
  };

  // ── Files Page ─────────────────────────────────────────────────────────

  function renderFiles() {
    main.innerHTML = filterBar() +
      '<div class="page-header"><h2>File Changes</h2><p>All files modified across sessions</p></div>' +
      '<div class="input-row"><input class="search-input" id="file-search" placeholder="Search files..."></div>' +
      '<div class="card" id="files-content">' + skeleton('table') + '</div>';

    var fileTimeout;
    document.getElementById('file-search').addEventListener('input', function () {
      clearTimeout(fileTimeout);
      fileTimeout = setTimeout(loadFiles, 200);
    });
    loadFiles();
  }

  function loadFiles() {
    api(appendFilters('/api/files?limit=200')).then(function (data) {
      if (!data) return;
      var el = document.getElementById('files-content');
      if (!el) return;
      var files = data.files || [];
      var searchEl = document.getElementById('file-search');
      var q = searchEl ? searchEl.value.toLowerCase() : '';
      if (q) files = files.filter(function (f) { return (f.file_path || '').toLowerCase().includes(q); });

      if (!files.length) {
        el.innerHTML = '<div class="empty-state"><div class="icon">&#9998;</div><h3>No file changes found</h3></div>';
        return;
      }

      var html = '<div class="table-wrap"><table><tr><th>File</th><th>Action</th><th>+/-</th><th>Session</th><th>Time</th></tr>';
      files.forEach(function (f) {
        var badge = f.action === 'create' ? 'badge-green' : f.action === 'delete' ? 'badge-red' : 'badge-amber';
        html += '<tr><td class="mono truncate" title="' + esc(f.file_path) + '">' + esc(f.file_path) + '</td><td><span class="badge ' + badge + '">' + f.action + '</span></td><td class="mono"><span style="color:var(--green)">+' + f.lines_added + '</span> <span style="color:var(--red)">-' + f.lines_removed + '</span></td><td class="mono muted" style="cursor:pointer" onclick="window.showSession(\'' + esc(f.session_id) + '\')">' + esc((f.session_id || '').slice(0, 14)) + '</td><td class="muted">' + timeAgo(f.timestamp) + '</td></tr>';
      });
      html += '</table></div>';
      html += '<div class="table-actions"><button class="btn btn-small btn-outline" onclick="window.exportFiles()">Export CSV</button></div>';
      el.innerHTML = html;
    });
  }

  window.exportFiles = function () {
    api(appendFilters('/api/files?limit=999')).then(function (data) {
      if (!data || !data.files) return;
      var rows = data.files.map(function (f) { return [f.file_path, f.action, f.lines_added, f.lines_removed, f.session_id, f.timestamp]; });
      downloadFile(csvFromArray(['File', 'Action', 'Lines Added', 'Lines Removed', 'Session', 'Timestamp'], rows), 'hivecode-files-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv');
      showNotification('Files exported', 'success');
    });
  };

  // ── Costs Page ─────────────────────────────────────────────────────────

  function renderCosts() {
    main.innerHTML = filterBar() +
      '<div class="page-header"><h2>Cost Tracking</h2><p>API token usage and estimated costs</p></div>' +
      '<div id="budget-section"></div>' +
      skeleton('stats') +
      '<div class="grid-2">' + skeleton('chart') + skeleton('chart') + '</div>' +
      '<div class="card" id="cost-daily">' + skeleton('table') + '</div>';

    loadBudget();

    Promise.all([api(appendFilters('/api/stats')), api(appendFilters('/api/daily?days=30'))]).then(function (results) {
      var s = results[0], daily = results[1];
      if (!s || !daily) return;
      var t = s.totals || {};

      document.querySelector('.stats-grid').innerHTML =
        statCard('Total Cost', formatCostShort(t.total_cost), '', '') +
        statCard('Total Tokens', formatNum(t.total_tokens), '', '') +
        statCard('Avg Cost/Session', t.total_sessions > 0 ? formatCostShort(t.total_cost / t.total_sessions) : '$0.00', '', '') +
        statCard('Avg Tokens/Session', t.total_sessions > 0 ? formatNum(Math.round(t.total_tokens / t.total_sessions)) : '0', '', '');

      if (daily.stats && daily.stats.length) {
        var sorted = daily.stats.slice().reverse();
        var labels = sorted.map(function (d) { return d.date.slice(5); });
        document.querySelector('.grid-2').innerHTML =
          '<div class="card"><div class="card-header"><h3>Daily Cost Trend</h3></div><div class="chart-container"><canvas id="cost-chart"></canvas></div><div class="chart-legend"><div class="chart-legend-item"><div class="chart-legend-dot" style="background:#f59e0b"></div> Cost ($)</div></div></div>' +
          '<div class="card"><div class="card-header"><h3>Daily Token Usage</h3></div><div class="chart-container"><canvas id="token-chart"></canvas></div><div class="chart-legend"><div class="chart-legend-item"><div class="chart-legend-dot" style="background:#a78bfa"></div> Tokens</div></div></div>';
        drawLineChart('cost-chart', labels, [{ data: sorted.map(function (d) { return d.total_cost; }), color: '#f59e0b' }]);
        drawLineChart('token-chart', labels, [{ data: sorted.map(function (d) { return d.total_tokens; }), color: '#a78bfa' }]);

        var el = document.getElementById('cost-daily');
        var html = '<div class="card-header"><h3>Daily Breakdown</h3><button class="btn btn-small btn-outline" onclick="window.exportCosts()">Export CSV</button></div><div class="table-wrap"><table><tr><th>Date</th><th>Sessions</th><th>Tokens</th><th>Cost</th><th>Tool Calls</th><th>Files</th></tr>';
        daily.stats.forEach(function (d) {
          html += '<tr><td>' + d.date + '</td><td>' + d.sessions + '</td><td class="mono">' + formatNum(d.total_tokens) + '</td><td class="mono">' + formatCost(d.total_cost) + '</td><td>' + d.tool_calls + '</td><td>' + d.files_changed + '</td></tr>';
        });
        html += '</table></div>';
        el.innerHTML = html;
      }
    });
  }

  function loadBudget() {
    api('/api/budget').then(function (data) {
      if (!data) return;
      var el = document.getElementById('budget-section');
      if (!el) return;
      var html = '<div class="card"><div class="card-header"><h3>Budget</h3></div><div class="budget-grid">';

      html += budgetMeter('Daily', data.daily.budget, data.daily.spent, data.daily.pct);
      html += budgetMeter('Monthly', data.monthly.budget, data.monthly.spent, data.monthly.pct);

      html += '</div><div class="budget-edit">' +
        '<label>Daily limit: $<input type="number" id="budget-daily" value="' + (data.daily.budget || '') + '" step="0.01" min="0" placeholder="0"></label>' +
        '<label>Monthly limit: $<input type="number" id="budget-monthly" value="' + (data.monthly.budget || '') + '" step="0.01" min="0" placeholder="0"></label>' +
        '<button class="btn btn-small" onclick="window.saveBudget()">Save</button>' +
        '</div></div>';
      el.innerHTML = html;
    });
  }

  function budgetMeter(label, budget, spent, pct) {
    if (!budget) return '<div class="budget-item"><div class="budget-label">' + label + '</div><div class="muted">No budget set</div></div>';
    var cls = pct >= 90 ? 'danger' : pct >= 70 ? 'warning' : 'ok';
    return '<div class="budget-item"><div class="budget-label">' + label + ': ' + formatCostShort(spent) + ' / ' + formatCostShort(budget) + '</div>' +
      '<div class="budget-bar-track"><div class="budget-bar-fill ' + cls + '" style="width:' + Math.min(pct, 100) + '%"></div></div>' +
      '<div class="budget-pct ' + cls + '">' + pct + '%</div></div>';
  }

  window.saveBudget = function () {
    var d = parseFloat(document.getElementById('budget-daily').value) || 0;
    var m = parseFloat(document.getElementById('budget-monthly').value) || 0;
    apiPost('/api/budget', { daily: d, monthly: m }).then(function () {
      showNotification('Budget saved', 'success');
      loadBudget();
    });
  };

  window.exportCosts = function () {
    api(appendFilters('/api/daily?days=365')).then(function (data) {
      if (!data || !data.stats) return;
      var rows = data.stats.map(function (d) { return [d.date, d.sessions, d.total_tokens, d.total_cost, d.tool_calls, d.files_changed]; });
      downloadFile(csvFromArray(['Date', 'Sessions', 'Tokens', 'Cost', 'Tool Calls', 'Files Changed'], rows), 'hivecode-costs-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv');
      showNotification('Costs exported', 'success');
    });
  };

  // ── Activity Feed ──────────────────────────────────────────────────────

  function renderFeed() {
    var html = '<div class="page-header"><h2>Activity Feed</h2><p>Live stream of all Claude Code activity</p></div>';
    if (!feedItems.length) {
      html += '<div class="card"><div class="empty-state"><div class="icon">&#9889;</div><h3>Waiting for activity...</h3><p>Events will stream here in real-time.</p></div></div>';
      main.innerHTML = html;
      return;
    }
    html += '<div class="card"><div class="card-header"><h3>Live Events</h3><span class="badge badge-green">' + feedItems.length + '</span></div><div class="feed">';
    feedItems.slice(0, 100).forEach(function (item) { html += feedItemHtml(item); });
    html += '</div></div>';
    main.innerHTML = html;
  }

  function feedItemHtml(item) {
    var iconClass = 'session', icon = '&#9654;', title = item.type, detail = '';
    if (item.type === 'tool:call') {
      iconClass = 'tool'; icon = '&#9881;'; title = item.data.tool;
      detail = (item.data.success ? 'OK' : 'Failed') + (item.data.duration ? ' — ' + formatDuration(item.data.duration) : '');
    } else if (item.type === 'file:change') {
      iconClass = 'file'; icon = '&#9998;'; title = item.data.action + ': ' + (item.data.file || '').split('/').pop();
      detail = item.data.file;
    } else if (item.type === 'tokens:used') {
      iconClass = 'token'; icon = '&#36;'; title = 'Token usage';
      detail = formatNum(item.data.input + item.data.output) + ' tokens — ' + formatCost(item.data.cost);
    } else if (item.type === 'session:start') { title = 'Session started'; detail = item.data.id; }
    else if (item.type === 'session:end') { title = 'Session ended'; detail = item.data.summary || item.data.id; }
    return '<div class="feed-item"><div class="feed-time">' + shortTime(item.timestamp) + '</div><div class="feed-icon ' + iconClass + '">' + icon + '</div><div class="feed-content"><div class="title">' + esc(title) + '</div><div class="detail">' + esc(detail) + '</div></div></div>';
  }

  // ── Settings Page ─────────────────────────────────────────────────────

  function renderSettings() {
    var html = '<div class="page-header"><h2>Settings</h2><p>HiveCode configuration and data management</p></div>';

    // MCP Config
    html += '<div class="card"><div class="card-header"><h3>MCP Server Configuration</h3></div>';
    html += '<p class="muted" style="margin-bottom:12px">Add this to your Claude Code MCP settings:</p>';
    html += '<div class="code-block-wrapper"><div class="code-block"><pre><span class="comment">// ~/.claude/settings.json → mcpServers</span>\n{\n  <span class="key">"hivecode"</span>: {\n    <span class="key">"command"</span>: <span class="str">"node"</span>,\n    <span class="key">"args"</span>: [<span class="str">"PATH_TO_HIVECODE/src/mcp-server.js"</span>],\n    <span class="key">"env"</span>: {}\n  }\n}</pre></div><button class="copy-btn" onclick="window.hcCopy(window.mcpConfigText)">Copy</button></div></div>';

    // Dashboard Info
    html += '<div class="card"><div class="card-header"><h3>Dashboard</h3></div><div class="settings-group">';
    html += settingsRow('Version', '2.0.0');
    html += settingsRow('Port', location.port || '3800');
    html += settingsRow('Database', 'SQLite (local)');
    html += settingsRow('Theme', '<button class="btn btn-small btn-outline" onclick="window.hcToggleTheme()">' + (theme === 'dark' ? 'Switch to Light' : 'Switch to Dark') + '</button>');
    html += '</div></div>';

    // Orchestration
    html += '<div class="card"><div class="card-header"><h3>Orchestration</h3><span class="badge" id="orch-status-badge" style="display:none"></span></div>';

    // Connection Setup
    html += '<div class="settings-group">';
    html += '<h4 style="margin-bottom:12px;color:var(--text)">Connection</h4>';
    html += '<div class="settings-row"><div class="settings-label">API Key<div class="desc">Your hive-code.dev orchestration API key</div></div>';
    html += '<div style="display:flex;gap:8px;align-items:center">';
    html += '<div style="position:relative"><input type="password" class="search-input" id="orch-key-input" placeholder="hcdev_..." style="min-width:260px;font-family:var(--mono);font-size:12px;padding-right:36px">';
    html += '<button class="btn-icon" onclick="window.orchToggleKey()" id="orch-key-toggle" title="Show/hide key" style="position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:14px;padding:4px">&#128065;</button></div>';
    html += '<button class="btn btn-small btn-outline" onclick="window.orchTestConnection()">Test Connection</button>';
    html += '<button class="btn btn-small" onclick="window.orchSaveKey()">Save</button>';
    html += '</div></div>';
    html += '<div id="orch-connection-status" style="padding:8px 0;font-size:12px;color:var(--text-muted)"></div>';
    html += '</div>';

    // Usage Stats
    html += '<div class="settings-group" id="orch-stats-section" style="display:none">';
    html += '<h4 style="margin-bottom:12px;color:var(--text)">Usage</h4>';
    html += '<div style="display:flex;gap:16px;flex-wrap:wrap" id="orch-stats-grid"></div>';
    html += '</div>';

    // Quick Setup Guide
    html += '<div class="settings-group">';
    html += '<h4 style="margin-bottom:12px;color:var(--text)">Quick Setup Guide</h4>';
    html += '<div style="font-size:13px;line-height:1.8;color:var(--text-muted)">';
    html += '<div style="display:flex;gap:8px;align-items:baseline;margin-bottom:6px"><span class="badge badge-amber" style="min-width:20px;text-align:center">1</span> Sign up at <a href="https://hive-code.dev" target="_blank" rel="noopener" style="color:var(--accent)">hive-code.dev</a> and create an API key</div>';
    html += '<div style="display:flex;gap:8px;align-items:baseline;margin-bottom:6px"><span class="badge badge-amber" style="min-width:20px;text-align:center">2</span> Paste your API key above and click <strong style="color:var(--text)">Test Connection</strong></div>';
    html += '<div style="display:flex;gap:8px;align-items:baseline;margin-bottom:6px"><span class="badge badge-amber" style="min-width:20px;text-align:center">3</span> Click <strong style="color:var(--text)">Copy CLAUDE.md Setup</strong> below to get your orchestration config</div>';
    html += '<div style="display:flex;gap:8px;align-items:baseline;margin-bottom:6px"><span class="badge badge-amber" style="min-width:20px;text-align:center">4</span> Paste it into your project\'s <code style="font-family:var(--mono);font-size:12px;color:var(--accent);background:var(--accent-dim);padding:2px 6px;border-radius:4px">CLAUDE.md</code> file</div>';
    html += '<div style="display:flex;gap:8px;align-items:baseline;margin-bottom:6px"><span class="badge badge-amber" style="min-width:20px;text-align:center">5</span> Claude Code will now automatically use HiveCode for complex tasks</div>';
    html += '</div>';
    html += '</div>';

    // Copy CLAUDE.md Setup button
    html += '<div class="settings-group">';
    html += '<div class="settings-row"><div class="settings-label">Copy CLAUDE.md Setup<div class="desc">Get the orchestration config for your project</div></div>';
    html += '<button class="btn btn-outline" onclick="window.orchCopySetup()" id="orch-copy-btn">Copy CLAUDE.md Setup</button>';
    html += '</div>';
    html += '</div>';

    html += '</div>';

    // Notification Preferences
    html += '<div class="card"><div class="card-header"><h3>Notifications</h3></div><div class="settings-group">';
    html += notifToggle('session', 'Session start/end');
    html += notifToggle('tool_fail', 'Tool failures');
    html += notifToggle('budget', 'Budget warnings');
    html += notifToggle('file', 'File changes');
    html += notifToggle('browser', 'Browser notifications');
    html += '</div></div>';

    // Database Maintenance
    html += '<div class="card" id="db-info"><div class="card-header"><h3>Database</h3></div><div class="settings-group"><div class="skeleton-line w60"></div></div></div>';

    // MCP Tools
    html += '<div class="card"><div class="card-header"><h3>MCP Tools</h3></div><div class="table-wrap"><table><tr><th>Tool</th><th>Description</th></tr>';
    [['hivecode_start_session', 'Start tracking a session'], ['hivecode_log_tool', 'Log a tool call'],
     ['hivecode_log_file', 'Log a file change'], ['hivecode_log_tokens', 'Log token usage'],
     ['hivecode_end_session', 'End current session'], ['hivecode_stats', 'Get dashboard stats'],
     ['hivecode_orchestrate', 'Multi-agent orchestration (requires API key)']
    ].forEach(function (t) {
      html += '<tr><td class="mono" style="color:var(--accent)">' + t[0] + '</td><td class="muted">' + t[1] + '</td></tr>';
    });
    html += '</table></div></div>';

    // Keyboard Shortcuts
    html += '<div class="card"><div class="card-header"><h3>Keyboard Shortcuts</h3></div><div class="table-wrap"><table><tr><th>Key</th><th>Action</th></tr>';
    html += '<tr><td class="mono">j / &darr;</td><td>Next page</td></tr>';
    html += '<tr><td class="mono">k / &uarr;</td><td>Previous page</td></tr>';
    html += '<tr><td class="mono">r</td><td>Refresh overview</td></tr>';
    html += '<tr><td class="mono">/</td><td>Open search</td></tr>';
    html += '</table></div></div>';

    // Data Management
    html += '<div class="card"><div class="card-header"><h3>Data Management</h3></div><div class="settings-group">';
    html += '<div class="settings-row"><div class="settings-label">Export Data (JSON)<div class="desc">All sessions, stats, daily data</div></div><button class="btn btn-outline" onclick="window.exportData()">Export JSON</button></div>';
    html += '<div class="settings-row"><div class="settings-label">Retention<div class="desc">Auto-delete data older than</div></div><select id="retention-select" class="filter-select" onchange="window.setRetention(this.value)"><option value="0">Never</option><option value="30">30 days</option><option value="90">90 days</option><option value="180">180 days</option><option value="365">1 year</option></select></div>';
    html += '<div class="settings-row"><div class="settings-label">Seed Demo Data</div><button class="btn btn-outline" onclick="window.seedDemo(this)">Seed Data</button></div>';
    html += '<div class="settings-row"><div class="settings-label">Clear All Data</div><button class="btn btn-danger" onclick="window.clearData(this)">Clear Data</button></div>';
    html += '</div></div>';

    // Print
    html += '<div class="card"><div class="card-header"><h3>Reports</h3></div><div class="settings-group">';
    html += '<div class="settings-row"><div class="settings-label">Print Report<div class="desc">Generate a printable dashboard report</div></div><button class="btn btn-outline" onclick="window.printReport()">Print Report</button></div>';
    html += '</div></div>';

    main.innerHTML = html;

    // Load DB info
    api('/api/db/info').then(function (info) {
      if (!info) return;
      var el = document.getElementById('db-info');
      if (!el) return;
      el.innerHTML = '<div class="card-header"><h3>Database</h3></div><div class="settings-group">' +
        settingsRow('DB Size', formatBytes(info.file_size + info.wal_size)) +
        settingsRow('Sessions', formatNum(info.sessions)) +
        settingsRow('Events', formatNum(info.events)) +
        settingsRow('Tool Calls', formatNum(info.tool_calls)) +
        settingsRow('File Changes', formatNum(info.file_changes)) +
        '<div class="settings-row"><div class="settings-label">Optimize<div class="desc">Compact and optimize the database</div></div><button class="btn btn-small btn-outline" onclick="window.vacuumDb(this)">Vacuum</button></div>' +
        '</div>';
    });

    // Load settings (retention + orchestration key)
    api('/api/settings').then(function (s) {
      if (!s) return;
      var sel = document.getElementById('retention-select');
      if (sel && s.retention_days) sel.value = s.retention_days;
      var orchInput = document.getElementById('orch-key-input');
      if (orchInput && s.orchestrate_api_key) {
        orchInput.value = s.orchestrate_api_key;
        window._orchLoadStats(s.orchestrate_api_key);
      }
    });
  }

  function settingsRow(label, value) {
    return '<div class="settings-row"><div class="settings-label">' + label + '</div><div class="settings-value">' + value + '</div></div>';
  }

  function notifToggle(key, label) {
    var checked = notifPrefs[key] ? ' checked' : '';
    return '<div class="settings-row"><div class="settings-label">' + label + '</div><label class="toggle"><input type="checkbox"' + checked + ' onchange="window.setNotifPref(\'' + key + '\',this.checked)"><span class="toggle-slider"></span></label></div>';
  }

  window.mcpConfigText = '{\n  "hivecode": {\n    "command": "node",\n    "args": ["PATH_TO_HIVECODE/src/mcp-server.js"],\n    "env": {}\n  }\n}';
  window.hcCopy = function (text) { copyToClipboard(text); };
  window.hcToggleTheme = toggleTheme;

  window.setNotifPref = function (key, val) {
    notifPrefs[key] = val;
    localStorage.setItem('hc_notif_prefs', JSON.stringify(notifPrefs));
    if (key === 'browser' && val && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  };

  window.orchToggleKey = function () {
    var inp = document.getElementById('orch-key-input');
    if (!inp) return;
    if (inp.type === 'password') {
      inp.type = 'text';
      var toggle = document.getElementById('orch-key-toggle');
      if (toggle) toggle.innerHTML = '&#128064;';
    } else {
      inp.type = 'password';
      var toggle2 = document.getElementById('orch-key-toggle');
      if (toggle2) toggle2.innerHTML = '&#128065;';
    }
  };

  window.orchSaveKey = function () {
    var inp = document.getElementById('orch-key-input');
    if (!inp) return;
    var val = inp.value.trim();
    apiPost('/api/settings', { orchestrate_api_key: val }).then(function (r) {
      if (r) showNotification('Orchestration API key saved', 'success');
    });
  };

  window.orchTestConnection = function () {
    var inp = document.getElementById('orch-key-input');
    var statusEl = document.getElementById('orch-connection-status');
    var badge = document.getElementById('orch-status-badge');
    if (!inp || !statusEl) return;
    var key = inp.value.trim();
    if (!key) {
      statusEl.innerHTML = '<span style="color:var(--red)">Enter your API key first</span>';
      return;
    }
    statusEl.innerHTML = '<span style="color:var(--accent)">Testing connection...</span>';
    if (badge) { badge.style.display = 'inline-block'; badge.className = 'badge badge-amber'; badge.textContent = 'Testing...'; }
    fetch('https://hive-code.dev/api/orchestrate/health', {
      headers: { 'X-API-Key': key }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function () {
      statusEl.innerHTML = '<span style="color:var(--green)">&#10003; Connected to hive-code.dev</span>';
      if (badge) { badge.className = 'badge badge-green'; badge.textContent = 'Connected'; }
      window._orchLoadStats(key);
    }).catch(function (err) {
      statusEl.innerHTML = '<span style="color:var(--red)">&#10007; Connection failed — ' + esc(err.message) + '</span>';
      if (badge) { badge.className = 'badge badge-red'; badge.textContent = 'Not Connected'; }
    });
  };

  window._orchLoadStats = function (key) {
    if (!key) return;
    var section = document.getElementById('orch-stats-section');
    var grid = document.getElementById('orch-stats-grid');
    if (!section || !grid) return;
    fetch('https://hive-code.dev/api/analytics/summary', {
      headers: { 'X-API-Key': key }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      section.style.display = 'block';
      var totalRuns = data.total_runs != null ? data.total_runs : (data.totalRuns != null ? data.totalRuns : '—');
      var successRate = data.success_rate != null ? data.success_rate : (data.successRate != null ? data.successRate : '—');
      var totalCost = data.total_cost != null ? data.total_cost : (data.totalCost != null ? data.totalCost : '—');
      if (typeof successRate === 'number') successRate = successRate + '%';
      if (typeof totalCost === 'number') totalCost = '$' + totalCost.toFixed(2);
      grid.innerHTML =
        '<div style="background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px 16px;min-width:120px"><div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Total Runs</div><div style="font-size:20px;font-weight:700;font-family:var(--mono);color:var(--accent)">' + esc(String(totalRuns)) + '</div></div>' +
        '<div style="background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px 16px;min-width:120px"><div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Success Rate</div><div style="font-size:20px;font-weight:700;font-family:var(--mono);color:var(--green)">' + esc(String(successRate)) + '</div></div>' +
        '<div style="background:var(--bg);border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px 16px;min-width:120px"><div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Total Cost</div><div style="font-size:20px;font-weight:700;font-family:var(--mono);color:var(--text)">' + esc(String(totalCost)) + '</div></div>';
    }).catch(function () {
      section.style.display = 'block';
      grid.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">Stats unavailable</div>';
    });
  };

  window.orchCopySetup = function () {
    var inp = document.getElementById('orch-key-input');
    var key = inp ? inp.value.trim() : '';
    if (!key) {
      showNotification('Enter your API key first', 'error');
      return;
    }
    var btn = document.getElementById('orch-copy-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Fetching...'; }
    fetch('https://hive-code.dev/api/setup', {
      headers: { 'X-API-Key': key }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (text) {
      copyToClipboard(text);
      if (btn) { btn.disabled = false; btn.textContent = 'Copy CLAUDE.md Setup'; }
    }).catch(function (err) {
      showNotification('Failed to fetch setup config — ' + err.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Copy CLAUDE.md Setup'; }
    });
  };

  window.setRetention = function (days) {
    apiPost('/api/settings', { retention_days: days }).then(function (r) {
      if (r) showNotification('Retention set to ' + (days === '0' ? 'never' : days + ' days'), 'success');
    });
  };

  window.vacuumDb = function (btn) {
    btn.disabled = true; btn.textContent = 'Optimizing...';
    fetch('/api/db/vacuum', { method: 'POST' }).then(function (r) { return r.json(); }).then(function (data) {
      showNotification('Database optimized' + (data.file_size ? ' — ' + formatBytes(data.file_size) : ''), 'success');
      btn.disabled = false; btn.textContent = 'Vacuum';
    }).catch(function () { showNotification('Vacuum failed', 'error'); btn.disabled = false; btn.textContent = 'Vacuum'; });
  };

  window.exportData = function () {
    Promise.all([api('/api/sessions?limit=999'), api('/api/stats'), api('/api/daily?days=365')]).then(function (r) {
      if (!r[0] || !r[1]) return;
      downloadFile(JSON.stringify({ sessions: r[0], stats: r[1], daily: r[2] }, null, 2), 'hivecode-export-' + new Date().toISOString().slice(0, 10) + '.json', 'application/json');
      showNotification('Data exported', 'success');
    });
  };

  window.seedDemo = function (btn) {
    if (!confirm('This will add demo data. Continue?')) return;
    btn.disabled = true; btn.textContent = 'Seeding...';
    fetch('/api/seed-demo', { method: 'POST' }).then(function () {
      showNotification('Demo data seeded', 'success');
      setTimeout(function () { location.reload(); }, 500);
    }).catch(function () { showNotification('Seed failed', 'error'); btn.disabled = false; btn.textContent = 'Seed Demo Data'; });
  };

  window.clearData = function (btn) {
    if (!confirm('This will permanently delete ALL data. Are you sure?')) return;
    btn.disabled = true; btn.textContent = 'Clearing...';
    fetch('/api/clear-data', { method: 'POST' }).then(function () {
      showNotification('All data cleared', 'success');
      setTimeout(function () { location.reload(); }, 500);
    }).catch(function () { showNotification('Clear failed', 'error'); btn.disabled = false; btn.textContent = 'Clear All Data'; });
  };

  window.printReport = function () {
    window.print();
  };

  // ── Update Checker ──────────────────────────────────────────────────

  var updateDismissed = sessionStorage.getItem('hc_update_dismissed');

  function checkForUpdates() {
    api('/api/version/check').then(function (data) {
      if (!data || !data.update_available || updateDismissed === data.latest) return;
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
        '<div class="update-content"><div class="update-icon">&#9889;</div><div class="update-text"><strong>HiveCode v' + esc(data.latest) + ' available</strong><span class="update-sub">Current: v' + esc(data.current) + '</span></div><div class="update-actions">' +
        '<button class="update-btn changelog-btn" onclick="document.getElementById(\'update-changelog\').style.display=document.getElementById(\'update-changelog\').style.display===\'none\'?\'block\':\'none\'">What\'s new</button>' +
        '<button class="update-btn update-primary" onclick="window.showUpdateInstructions()">Update</button>' +
        '<button class="update-btn dismiss-btn" onclick="window.dismissUpdate(\'' + esc(data.latest) + '\')">&#10005;</button></div></div>' + changelogHtml;
      document.body.insertBefore(banner, document.body.firstChild);
    });
  }

  window.dismissUpdate = function (v) {
    sessionStorage.setItem('hc_update_dismissed', v);
    updateDismissed = v;
    var b = document.getElementById('update-banner');
    if (b) { b.style.animation = 'slideUp 0.3s ease forwards'; setTimeout(function () { b.remove(); }, 300); }
  };

  window.showUpdateInstructions = function () {
    var modal = document.createElement('div');
    modal.className = 'update-modal-overlay';
    modal.onclick = function (e) { if (e.target === modal) modal.remove(); };
    modal.innerHTML =
      '<div class="update-modal"><h3>Update HiveCode</h3><p>Run in your terminal:</p>' +
      '<div class="code-block-wrapper"><div class="code-block"><pre>cd hivecode\ngit pull origin main\nnpm install\npm2 restart hivecode</pre></div><button class="copy-btn" onclick="window.hcCopy(\'cd hivecode && git pull origin main && npm install && pm2 restart hivecode\')">Copy</button></div>' +
      '<div style="margin-top:16px;text-align:right"><button class="btn" onclick="this.closest(\'.update-modal-overlay\').remove()">Got it</button></div></div>';
    document.body.appendChild(modal);
  };

  checkForUpdates();
  setInterval(checkForUpdates, 3600000);

  // ── Load Projects + Init ──────────────────────────────────────────────

  api('/api/projects').then(function (data) {
    if (data && data.projects) projects = data.projects;
  });

  renderOverview();

  setInterval(function () {
    if (currentPage === 'overview') refreshStats();
  }, 10000);

  // Refresh projects list periodically
  setInterval(function () {
    api('/api/projects').then(function (data) {
      if (data && data.projects) projects = data.projects;
    });
  }, 60000);

})();
