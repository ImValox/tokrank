(() => {
  const STORAGE_THEME = 'tokrank_light_theme';

  const CLIENT_NAMES = {
    antigravity: 'Antigravity',
    'antigravity-cli': 'Antigravity CLI',
    claude: 'Claude Code',
    codex: 'Codex CLI',
    opencode: 'OpenCode',
    gemini: 'Gemini CLI',
    copilot: 'Copilot CLI',
    cursor: 'Cursor',
    cline: 'Cline',
    roocode: 'Roo Code',
    custom: 'Custom / API',
  };

  const CLIENT_COLORS = {
    antigravity: '#0071E3',
    'antigravity-cli': '#2563EB',
    claude: '#EA580C',
    codex: '#059669',
    opencode: '#7C3AED',
    gemini: '#2563EB',
    copilot: '#4F46E5',
    cursor: '#DB2777',
    cline: '#0D9488',
    roocode: '#D97706',
    custom: '#64748B',
  };

  const THEMES = {
    apple: ['#ebedf0', '#a7f3d0', '#34d399', '#10b981', '#047857'],
    linear: ['#ebedf0', '#c7d2fe', '#818cf8', '#5e6ad2', '#3730a3'],
    ocean: ['#ebedf0', '#bae6fd', '#38bdf8', '#0071e3', '#075985'],
    amber: ['#ebedf0', '#fde68a', '#fbbf24', '#d97706', '#92400e'],
    graphite: ['#ebedf0', '#cbd5e1', '#94a3b8', '#475569', '#0f172a'],
  };

  const VIEW_META = {
    leaderboard: { title: 'Classement', sub: 'Comparatif temps réel' },
    profile: { title: 'Activité 2D / 3D', sub: 'Historique et répartition par membre' },
    analytics: { title: 'Plateformes & Modèles', sub: 'Part d’utilisation globale' },
    compare: { title: 'Duel 1v1', sub: 'Comparaison directe entre deux membres' },
    wrapped: { title: 'Wrapped', sub: 'Carte récapitulative exportable en PNG' },
    devices: { title: 'Appareils', sub: 'Liaison sécurisée avec votre Mac ou PC' },
    admin: { title: 'Administration', sub: 'Modération des utilisateurs et réglages du site' },
  };

  const VIEW_FILTERS = {
    leaderboard: { period: true, client: true, sort: true },
    profile: { period: true, client: true, sort: false },
    analytics: { period: true, client: false, sort: false },
    compare: { period: true, client: true, sort: false },
    wrapped: { period: true, client: true, sort: false },
    devices: { period: false, client: false, sort: false },
    admin: { period: false, client: false, sort: false },
  };

  const DEFAULT_YAW = -0.68;
  const DEFAULT_PITCH = 0.56;

  const state = {
    user: null,
    site: { siteName: 'TokRank', registrationOpen: true },
    devices: [],
    adminUsers: [],
    adminFlags: [],
    adminSettings: null,
    adminSearch: '',
    theme: localStorage.getItem(STORAGE_THEME) || 'apple',
    graphMode: '3d',
    yaw: DEFAULT_YAW,
    pitch: DEFAULT_PITCH,
    dragging3d: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartYaw: DEFAULT_YAW,
    dragStartPitch: DEFAULT_PITCH,
    view: 'leaderboard',
    period: 'all',
    client: 'all',
    sort: 'tokens',
    search: '',
    leaderboard: null,
    selectedUsername: '',
    profile: null,
    hitBoxes: [],
    pendingLinkCode: location.pathname === '/link' ? (new URLSearchParams(location.search).get('code') || '').trim().toUpperCase() : '',
    pendingLinkInfo: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  function fmtTokens(n) {
    n = Number(n) || 0;
    const a = Math.abs(n);
    if (a >= 1e12) return (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return Math.round(n).toLocaleString('fr-FR');
  }

  function fmtCost(v) {
    v = Number(v) || 0;
    if (v <= 0) return '$0.00';
    if (v < 0.01) return '$' + v.toFixed(4);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtRelTime(iso) {
    if (!iso) return 'Jamais synchronisé';
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return 'Synchronisé à l’instant';
    if (diffSec < 3600) return `Synchronisé il y a ${Math.floor(diffSec / 60)} min`;
    if (diffSec < 86400) return `Synchronisé il y a ${Math.floor(diffSec / 3600)} h`;
    return `Synchronisé il y a ${Math.floor(diffSec / 86400)} j`;
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
  }

  async function api(path, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { credentials: 'same-origin', ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erreur HTTP ${res.status}`);
    return data;
  }

  async function boot() {
    $('#theme-select').value = state.theme;
    bindEvents();

    try {
      const health = await fetch('/api/health').then((r) => r.json());
      if (health.siteName) {
        $('#auth-site-name').textContent = health.siteName;
        document.title = `${health.siteName} — Classement IA`;
      }
      if (health.requiresPassphrase) $('#passphrase-wrap').classList.remove('hidden');
    } catch {}

    if (state.pendingLinkCode) {
      try {
        const res = await fetch(`/api/device/info?code=${encodeURIComponent(state.pendingLinkCode)}`).then((r) => r.json());
        if (res.link) state.pendingLinkInfo = res.link;
      } catch {}
    }

    try {
      await loadSession();
    } catch {
      showAuth();
    }
  }

  function showAuth() {
    $('#shell').classList.add('hidden');
    $('#link-screen').classList.add('hidden');
    $('#auth-screen').classList.remove('hidden');

    if (state.pendingLinkCode) {
      const dev = state.pendingLinkInfo?.deviceName || 'votre appareil';
      $('#auth-link-banner-text').textContent = `Connectez-vous ou créez votre compte pour lier ${dev} (${state.pendingLinkCode}).`;
      $('#auth-link-banner').classList.remove('hidden');
    } else {
      $('#auth-link-banner').classList.add('hidden');
    }
  }

  function showLinkApproval() {
    $('#auth-screen').classList.add('hidden');
    $('#shell').classList.add('hidden');
    $('#link-screen').classList.remove('hidden');

    $('#link-account-handle').textContent = `@${state.user.username}`;
    $('#link-code-display').textContent = state.pendingLinkCode;
    $('#link-device-name').textContent = state.pendingLinkInfo?.deviceName || 'Ordinateur';
    $('#link-device-os').textContent = state.pendingLinkInfo?.os || 'Desktop';

    const errEl = $('#link-error');
    errEl.classList.add('hidden');
    if (!state.pendingLinkInfo || state.pendingLinkInfo.status !== 'pending') {
      errEl.textContent =
        state.pendingLinkInfo?.status === 'approved' || state.pendingLinkInfo?.status === 'consumed'
          ? 'Cet appareil a déjà été autorisé.'
          : 'Ce code de liaison est invalide ou expiré. Relancez la connexion depuis l’app TokRank.';
      errEl.classList.remove('hidden');
      $('#btn-approve-device').classList.add('hidden');
    }
  }

  async function loadSession() {
    const me = await api('/api/me');
    state.user = me.user;
    state.devices = me.devices || [];
    state.site = me.site || { siteName: 'TokRank', registrationOpen: true };
    state.selectedUsername = state.user.username;

    if (state.pendingLinkCode) {
      showLinkApproval();
      return;
    }

    $('#auth-screen').classList.add('hidden');
    $('#link-screen').classList.add('hidden');
    $('#shell').classList.remove('hidden');

    renderSidebar();
    await refreshLeaderboard();
    if (state.view === 'admin' && state.user.role === 'admin') {
      await loadAdminPanel();
    }
  }

  function renderSidebar() {
    const siteName = state.site?.siteName || 'TokRank';
    $('#sidebar-site-name').textContent = siteName;
    document.title = `${siteName} — Classement IA`;
    $('#nav-admin').classList.toggle('hidden', state.user.role !== 'admin');

    $('#user-pill').innerHTML = `
      <span class="avatar" style="background:${esc(state.user.avatarColor)}">${esc(state.user.displayName.slice(0, 2).toUpperCase())}</span>
      <div class="user-info-text">
        <div class="user-info-name">${esc(state.user.displayName)}</div>
        <div class="user-info-handle">@${esc(state.user.username)}${state.user.role === 'admin' ? ' · admin' : ''}</div>
      </div>
    `;
    renderDevicesPanel();
  }

  async function refreshLeaderboard() {
    const effectiveClient = state.view === 'analytics' ? 'all' : state.client;
    const qs = new URLSearchParams({ period: state.period, client: effectiveClient, sort: state.sort });
    state.leaderboard = await api(`/api/leaderboard?${qs}`);

    const entries = state.leaderboard.entries || [];
    const optsHtml = entries
      .map((e) => `<option value="${esc(e.username)}">${esc(e.displayName)} (@${esc(e.username)})</option>`)
      .join('');
    for (const id of ['#profile-member-select', '#wrapped-member-select', '#compare-a', '#compare-b']) {
      const el = $(id);
      if (el) el.innerHTML = optsHtml;
    }
    if (!entries.some((e) => e.username === state.selectedUsername) && entries[0]) {
      state.selectedUsername = entries[0].username;
    }
    $('#profile-member-select').value = state.selectedUsername;
    $('#wrapped-member-select').value = state.selectedUsername;
    if (entries[0]) $('#compare-a').value = entries[0].username;
    if (entries[1]) $('#compare-b').value = entries[1].username;

    renderLeaderboardView();
    renderAnalyticsView();
    if (state.view === 'profile' || state.view === 'wrapped') {
      await loadSelectedProfile();
    } else if (state.view === 'compare') {
      await runCompare();
    }
  }

  function renderLeaderboardView() {
    const lb = state.leaderboard;
    if (!lb) return;
    const entries = lb.entries.filter((e) => {
      if (!state.search) return true;
      const q = state.search.toLowerCase();
      return e.username.toLowerCase().includes(q) || e.displayName.toLowerCase().includes(q);
    });

    const avgCost = lb.entries.length > 0 ? lb.totals.cost / lb.entries.length : 0;
    const topPlatform = lb.clients[0];

    $('#group-kpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Tokens cumulés</div>
        <div class="kpi-value">${fmtTokens(lb.totals.totalTokens)}</div>
        <div class="kpi-sub">${fmtTokens(lb.totals.outputTokens)} output & raisonnement</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Valeur API estimée</div>
        <div class="kpi-value" style="color:var(--green)">${fmtCost(lb.totals.cost)}</div>
        <div class="kpi-sub">${fmtCost(avgCost)} / membre</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Plateforme principale</div>
        <div class="kpi-value" style="font-size:20px">${esc(topPlatform ? topPlatform.displayName : '—')}</div>
        <div class="kpi-sub">${topPlatform ? topPlatform.sharePct.toFixed(1) + '% du volume' : 'Aucune donnée'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Membres classés</div>
        <div class="kpi-value">${lb.entries.length}</div>
        <div class="kpi-sub">${lb.totals.messages.toLocaleString('fr-FR')} échanges</div>
      </div>
    `;

    $('#podium-grid').innerHTML = lb.entries
      .slice(0, 3)
      .map(
        (e, idx) => `
      <div class="podium-card rank-${idx + 1}" data-open-user="${esc(e.username)}">
        <div class="podium-top">
          <div class="podium-who">
            <span class="avatar" style="background:${esc(e.avatarColor)}">${esc(e.displayName.slice(0, 2).toUpperCase())}</span>
            <div>
              <div class="member-name">${esc(e.displayName)}</div>
              <div class="member-sub">@${esc(e.username)} · ${e.tier.level}</div>
            </div>
          </div>
          <span class="rank-badge">#${idx + 1}</span>
        </div>
        <div class="podium-tokens">${fmtTokens(e.totalTokens)} <span>tokens</span></div>
        <div class="podium-meta">
          <span style="color:var(--green);font-weight:600">${fmtCost(e.cost)}</span>
          <span>Out ${fmtTokens(e.outputTokens + e.reasoningTokens)}</span>
          <span>${e.currentStreak}j streak</span>
          <span>${esc(CLIENT_NAMES[e.topClient] || e.topClient)}</span>
        </div>
      </div>`
      )
      .join('');

    $('#leaderboard-tbody').innerHTML = entries
      .map((e) => {
        const isMe = e.username === state.user.username;
        const chips = Object.entries(e.clients || {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([c]) => `<span class="chip">${esc(CLIENT_NAMES[c] || c)}</span>`)
          .join('');
        return `
        <tr class="${isMe ? 'is-me' : ''}" data-open-user="${esc(e.username)}">
          <td class="val-muted">${e.rank}</td>
          <td>
            <div class="member-cell">
              <span class="avatar" style="background:${esc(e.avatarColor)}">${esc(e.displayName.slice(0, 2).toUpperCase())}</span>
              <div>
                <div class="member-name">${esc(e.displayName)}${isMe ? '<span class="chip chip-me">vous</span>' : ''}</div>
                <div class="member-sub">@${esc(e.username)} · ${e.activeDays}j actifs</div>
              </div>
            </div>
          </td>
          <td class="num val-strong">${fmtTokens(e.totalTokens)}</td>
          <td class="num">${fmtTokens(e.outputTokens + e.reasoningTokens)}</td>
          <td class="num val-muted">${fmtTokens(e.cacheReadTokens)}</td>
          <td class="num val-cost">${fmtCost(e.cost)}</td>
          <td class="num">${e.currentStreak}j</td>
          <td><div class="chips">${chips || '<span class="val-muted">—</span>'}</div></td>
          <td class="num"><span class="tier-tag">${e.tier.level}</span></td>
        </tr>`;
      })
      .join('');

    for (const el of $$('[data-open-user]')) {
      el.addEventListener('click', () => {
        state.selectedUsername = el.getAttribute('data-open-user');
        $('#profile-member-select').value = state.selectedUsername;
        switchView('profile');
      });
    }

    drawRaceChart();
  }

  function drawRaceChart() {
    const lb = state.leaderboard;
    const canvas = $('#race-canvas');
    if (!lb || !canvas) return;
    const series = (lb.dailySeries || []).slice(-30);
    const topMembers = lb.entries.slice(0, 5);

    $('#race-legend').innerHTML = topMembers
      .map((m) => `<span class="legend-item"><span class="legend-dot" style="background:${esc(m.avatarColor)}"></span>${esc(m.displayName)}</span>`)
      .join('');

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.parentElement.clientWidth || 800;
    const h = 220;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (series.length === 0) {
      ctx.fillStyle = '#8b95a5';
      ctx.font = '13px -apple-system, sans-serif';
      ctx.fillText('Aucune activité synchronisée pour le moment.', 16, 110);
      return;
    }

    const pad = { l: 52, r: 16, t: 16, b: 28 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;

    let maxY = 1;
    for (const day of series) {
      for (const m of topMembers) maxY = Math.max(maxY, day.byUser[m.username] || 0);
    }

    ctx.strokeStyle = '#eef0f3';
    ctx.fillStyle = '#8b95a5';
    ctx.font = '11px ui-monospace, Menlo, monospace';
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + (ch * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(fmtTokens(maxY * (1 - i / 4)), 4, y + 4);
    }

    const stepX = series.length > 1 ? cw / (series.length - 1) : cw;
    const labelStep = Math.max(1, Math.ceil(series.length / 7));
    series.forEach((d, idx) => {
      if (idx % labelStep === 0 || idx === series.length - 1) {
        const x = pad.l + idx * stepX;
        ctx.fillText(d.date.slice(5), Math.min(w - 40, Math.max(pad.l, x - 16)), h - 7);
      }
    });

    for (const m of topMembers) {
      ctx.beginPath();
      ctx.strokeStyle = m.avatarColor;
      ctx.lineWidth = 2;
      series.forEach((d, idx) => {
        const x = pad.l + idx * stepX;
        const y = pad.t + ch - ((d.byUser[m.username] || 0) / maxY) * ch;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  }

  function renderAnalyticsView() {
    const lb = state.leaderboard;
    if (!lb) return;
    $('#analytics-clients').innerHTML =
      `<div class="bar-list">` +
      (lb.clients.length
        ? lb.clients
            .map(
              (c) => `<div>
              <div class="bar-top">
                <span><strong>${esc(c.displayName)}</strong> <span class="val-muted">${c.sharePct.toFixed(1)}%</span></span>
                <span><strong>${fmtTokens(c.totalTokens)}</strong> · <span style="color:var(--green)">${fmtCost(c.cost)}</span></span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, c.sharePct)}%;background:${CLIENT_COLORS[c.client] || '#0071E3'}"></div></div>
            </div>`
            )
            .join('')
        : '<p class="desc">Aucune donnée</p>') +
      `</div>`;

    $('#analytics-models').innerHTML =
      `<div class="bar-list">` +
      (lb.models.length
        ? lb.models
            .slice(0, 12)
            .map(
              (m) => `<div>
              <div class="bar-top">
                <span><strong>${esc(m.model)}</strong> <span class="val-muted">${m.sharePct.toFixed(1)}%</span></span>
                <span><strong>${fmtTokens(m.totalTokens)}</strong> · <span style="color:var(--green)">${fmtCost(m.cost)}</span></span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, m.sharePct)}%;background:#111827"></div></div>
            </div>`
            )
            .join('')
        : '<p class="desc">Aucune donnée</p>') +
      `</div>`;
  }

  async function loadSelectedProfile() {
    if (!state.selectedUsername) return;
    const qs = new URLSearchParams({ period: state.period, client: state.client });
    state.profile = await api(
      `/api/users/${encodeURIComponent(state.selectedUsername)}/profile?${qs}`
    );
    renderProfileView();
    if (state.view === 'wrapped') renderWrappedCanvas();
  }

  function renderProfileView() {
    const p = state.profile;
    if (!p) return;
    const t = p.totals;
    const s = p.streaks;

    $('#profile-inline-summary').innerHTML =
      `<strong>${fmtTokens(t.totalTokens)}</strong> tokens · <strong style="color:var(--green)">${fmtCost(t.cost)}</strong> · ${s.currentStreak}j streak · ${(s.cacheHitRatio * 100).toFixed(1)}% cache · ${p.tier.level}`;

    const parts = [
      { label: 'Input', val: t.input, color: '#0071E3' },
      { label: 'Output', val: t.output, color: '#5E6AD2' },
      { label: 'Raisonnement', val: t.reasoning, color: '#7C3AED' },
      { label: 'Cache Read', val: t.cacheRead, color: '#059669' },
      { label: 'Cache Write', val: t.cacheWrite, color: '#D97706' },
    ];
    $('#profile-breakdown').innerHTML =
      `<div class="bar-list">` +
      parts
        .map((pt) => {
          const pct = t.totalTokens > 0 ? (pt.val / t.totalTokens) * 100 : 0;
          return `<div>
            <div class="bar-top"><span>${pt.label}</span><span><strong>${fmtTokens(pt.val)}</strong> <span class="val-muted">(${pct.toFixed(1)}%)</span></span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.max(pt.val > 0 ? 1.5 : 0, pct)}%;background:${pt.color}"></div></div>
          </div>`;
        })
        .join('') +
      `</div>`;

    const badgeUrl = `${location.origin}/api/badge/${encodeURIComponent(p.user.username)}.svg`;
    const md = `![TokRank](${badgeUrl})`;
    $('#profile-badge-box').innerHTML = `
      <img src="${badgeUrl}" alt="Badge TokRank" />
      <div class="inline-row">
        <input readonly value="${esc(md)}" style="font-family:ui-monospace,monospace;font-size:12px" />
        <button class="btn btn-secondary btn-sm" id="btn-copy-badge">Copier</button>
      </div>
    `;
    $('#btn-copy-badge').addEventListener('click', () => {
      navigator.clipboard?.writeText(md);
      toast('Badge Markdown copié');
    });

    $('#profile-clients').innerHTML =
      `<div class="bar-list">` +
      p.clients
        .map(
          (c) => `<div>
          <div class="bar-top"><span><strong>${esc(c.displayName)}</strong></span><span>${fmtTokens(c.totalTokens)} · <span style="color:var(--green)">${fmtCost(c.cost)}</span></span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, c.sharePct)}%;background:${CLIENT_COLORS[c.client] || '#0071E3'}"></div></div>
        </div>`
        )
        .join('') +
      `</div>`;

    $('#profile-models').innerHTML =
      `<div class="bar-list">` +
      p.models
        .slice(0, 10)
        .map(
          (m) => `<div>
          <div class="bar-top"><span><strong>${esc(m.model)}</strong></span><span>${fmtTokens(m.totalTokens)} · <span style="color:var(--green)">${fmtCost(m.cost)}</span></span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, m.sharePct)}%;background:#111827"></div></div>
        </div>`
        )
        .join('') +
      `</div>`;

    drawContributionGraph();
    drawHourlyChart();
  }

  function drawContributionGraph() {
    const p = state.profile;
    const canvas = $('#contrib-canvas');
    if (!p || !canvas) return;

    const is3d = state.graphMode === '3d';
    canvas.classList.toggle('is-3d', is3d);
    $('#btn-reset-3d')?.classList.toggle('hidden', !is3d);

    const palette = THEMES[state.theme] || THEMES.apple;
    const dayMap = new Map(p.daily.map((d) => [d.date, d]));
    const maxTok = Math.max(1, ...p.daily.map((d) => d.totalTokens));

    const weeks = is3d ? 28 : 52;
    const today = new Date();
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const start = new Date(end);
    start.setDate(start.getDate() - (weeks * 7 - 1) - start.getDay());

    const cells = [];
    const cursor = new Date(start);
    let col = 0;
    while (cursor <= end) {
      const dow = cursor.getDay();
      if (dow === 0 && cells.length > 0) col++;
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
      const data = dayMap.get(key) || { date: key, totalTokens: 0, cost: 0, intensity: 0, messages: 0 };
      cells.push({ col, row: dow, data });
      cursor.setDate(cursor.getDate() + 1);
    }

    const dpr = window.devicePixelRatio || 1;
    const w = canvas.parentElement.clientWidth || 920;
    const h = is3d ? 340 : 176;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    state.hitBoxes = [];

    if (!is3d) {
      const padL = 32;
      const padT = 18;
      const gap = 3;
      const size = Math.max(8, Math.min(15, Math.floor((w - padL - 12) / (col + 1) - gap)));
      const dayLabels = ['', 'Lun', '', 'Mer', '', 'Ven', ''];
      ctx.fillStyle = '#8b95a5';
      ctx.font = '11px -apple-system, sans-serif';
      dayLabels.forEach((lbl, r) => {
        if (lbl) ctx.fillText(lbl, 0, padT + r * (size + gap) + size - 2);
      });

      for (const c of cells) {
        const x = padL + c.col * (size + gap);
        const y = padT + c.row * (size + gap);
        ctx.fillStyle = palette[c.data.intensity];
        ctx.beginPath();
        ctx.roundRect(x, y, size, size, 3);
        ctx.fill();
        state.hitBoxes.push({ x, y, w: size, h: size, data: c.data });
      }
      return;
    }

    // Interactive 3D Orbit Camera (yaw + pitch) with exact face culling & depth sorting
    const colsTotal = col + 1;
    const centerC = (colsTotal - 1) / 2;
    const centerR = 3;

    const cosY = Math.cos(state.yaw);
    const sinY = Math.sin(state.yaw);
    const cosP = Math.cos(state.pitch);
    const sinP = Math.sin(state.pitch);

    const rot = (x, y, z) => {
      // Rotate around Y (yaw), then around X (pitch)
      const rx = x * cosY - z * sinY;
      const rz = x * sinY + z * cosY;
      const ry = y * cosP - rz * sinP;
      const depth = y * sinP + rz * cosP;
      return { x: rx, y: -ry, depth };
    };

    const maxBarUnits = 5.4;
    const half = 0.42;

    // Auto-fit scale for current yaw/pitch so all 4 corners + max bars fit cleanly inside canvas
    const corners = [
      [-centerC - 0.6, 0, -centerR - 0.6],
      [colsTotal - 1 - centerC + 0.6, 0, -centerR - 0.6],
      [-centerC - 0.6, 0, 6 - centerR + 0.6],
      [colsTotal - 1 - centerC + 0.6, 0, 6 - centerR + 0.6],
      [-centerC - 0.6, maxBarUnits, -centerR - 0.6],
      [colsTotal - 1 - centerC + 0.6, maxBarUnits, 6 - centerR + 0.6],
    ].map(([x, y, z]) => rot(x, y, z));

    const minPX = Math.min(...corners.map((c) => c.x));
    const maxPX = Math.max(...corners.map((c) => c.x));
    const minPY = Math.min(...corners.map((c) => c.y));
    const maxPY = Math.max(...corners.map((c) => c.y));
    const spanX = Math.max(1, maxPX - minPX);
    const spanY = Math.max(1, maxPY - minPY);
    const scale = Math.min((w - 56) / spanX, (h - 44) / spanY);
    const offX = w / 2 - ((minPX + maxPX) / 2) * scale;
    const offY = h / 2 - ((minPY + maxPY) / 2) * scale;

    const project = (x, y, z) => {
      const r = rot(x, y, z);
      return { sx: offX + r.x * scale, sy: offY + r.y * scale, depth: r.depth };
    };

    const shade = (hex, factor) => {
      const n = parseInt(hex.slice(1), 16);
      const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * factor)));
      const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * factor)));
      const b = Math.min(255, Math.max(0, Math.round((n & 255) * factor)));
      return `rgb(${r},${g},${b})`;
    };

    // Sort cells back-to-front by camera depth
    const prisms = cells.map((c) => {
      const gx = c.col - centerC;
      const gz = c.row - centerR;
      const ratio = c.data.totalTokens > 0 ? Math.pow(c.data.totalTokens / maxTok, 0.6) : 0;
      const bh = c.data.totalTokens > 0 ? Math.max(0.45, ratio * maxBarUnits) : 0.16;
      const centerDepth = rot(gx, bh * 0.5, gz).depth;
      return { c, gx, gz, bh, centerDepth };
    });
    prisms.sort((a, b) => a.centerDepth - b.centerDepth);

    const drawQuad = (pts, fill) => {
      // Back-face culling via 2D signed area (only draw front-facing polygons)
      const area =
        (pts[1].sx - pts[0].sx) * (pts[2].sy - pts[0].sy) -
        (pts[1].sy - pts[0].sy) * (pts[2].sx - pts[0].sx);
      if (area <= 0) return;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(pts[0].sx, pts[0].sy);
      ctx.lineTo(pts[1].sx, pts[1].sy);
      ctx.lineTo(pts[2].sx, pts[2].sy);
      ctx.lineTo(pts[3].sx, pts[3].sy);
      ctx.closePath();
      ctx.fill();
    };

    for (const pr of prisms) {
      const { c, gx, gz, bh } = pr;
      const x0 = gx - half;
      const x1 = gx + half;
      const z0 = gz - half;
      const z1 = gz + half;

      // 8 corners: bottom (b0..b3) & top (t0..t3)
      const b0 = project(x0, 0, z0);
      const b1 = project(x1, 0, z0);
      const b2 = project(x1, 0, z1);
      const b3 = project(x0, 0, z1);
      const t0 = project(x0, bh, z0);
      const t1 = project(x1, bh, z0);
      const t2 = project(x1, bh, z1);
      const t3 = project(x0, bh, z1);

      const baseColor = palette[c.data.intensity];
      const isEmpty = c.data.intensity === 0;
      const cTop = isEmpty ? '#f3f4f6' : shade(baseColor, 1.07);
      const cFront = isEmpty ? '#e2e6ec' : shade(baseColor, 0.9);
      const cSide = isEmpty ? '#d5dbe3' : shade(baseColor, 0.78);
      const cBack = isEmpty ? '#dde2e8' : shade(baseColor, 0.84);

      // 4 side faces (ordered CCW outward so area > 0 means front-facing)
      drawQuad([t3, t2, b2, b3], cFront); // +Z face
      drawQuad([t2, t1, b1, b2], cSide);  // +X face
      drawQuad([t1, t0, b0, b1], cBack);  // -Z face
      drawQuad([t0, t3, b3, b0], cSide);  // -X face
      // Top face
      drawQuad([t0, t1, t2, t3], cTop);

      const allPts = [b0, b1, b2, b3, t0, t1, t2, t3];
      const minX = Math.min(...allPts.map((pt) => pt.sx));
      const maxX = Math.max(...allPts.map((pt) => pt.sx));
      const minY = Math.min(...allPts.map((pt) => pt.sy));
      const maxY = Math.max(...allPts.map((pt) => pt.sy));
      state.hitBoxes.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY, data: c.data });
    }
  }

  function drawHourlyChart() {
    const p = state.profile;
    const canvas = $('#hourly-canvas');
    if (!p || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.parentElement.clientWidth || 460;
    const h = 200;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.height = h + 'px';
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const hourly = p.hourly || [];
    const maxV = Math.max(1, ...hourly.map((x) => x.totalTokens));
    const pad = { l: 8, r: 8, t: 12, b: 24 };
    const cw = w - pad.l - pad.r;
    const ch = h - pad.t - pad.b;
    const barW = Math.max(6, cw / 24 - 4);

    hourly.forEach((item, idx) => {
      const x = pad.l + (idx * cw) / 24 + 2;
      const bh = (item.totalTokens / maxV) * ch;
      const y = pad.t + ch - bh;
      ctx.fillStyle = item.totalTokens > 0 ? '#0071E3' : '#eef0f3';
      ctx.beginPath();
      ctx.roundRect(x, Math.min(y, pad.t + ch - 3), barW, Math.max(3, bh), 3);
      ctx.fill();

      if (idx % 3 === 0) {
        ctx.fillStyle = '#8b95a5';
        ctx.font = '10px ui-monospace, Menlo, monospace';
        ctx.fillText(String(idx).padStart(2, '0') + 'h', x - 2, h - 6);
      }
    });
  }

  async function runCompare() {
    const a = $('#compare-a').value;
    const b = $('#compare-b').value;
    if (!a || !b) return;
    const qs = new URLSearchParams({ a, b, period: state.period, client: state.client });
    const data = await api(`/api/compare?${qs}`);
    const pa = data.a;
    const pb = data.b;
    const rows = [
      { label: 'Total Tokens', a: pa.totals.totalTokens, b: pb.totals.totalTokens, fmt: fmtTokens },
      { label: 'Output & Raisonnement', a: pa.totals.output + pa.totals.reasoning, b: pb.totals.output + pb.totals.reasoning, fmt: fmtTokens },
      { label: 'Valeur API estimée', a: pa.totals.cost, b: pb.totals.cost, fmt: fmtCost },
      { label: 'Taux de cache hit', a: pa.streaks.cacheHitRatio * 100, b: pb.streaks.cacheHitRatio * 100, fmt: (v) => v.toFixed(1) + '%' },
      { label: 'Streak actuel', a: pa.streaks.currentStreak, b: pb.streaks.currentStreak, fmt: (v) => v + 'j' },
      { label: 'Meilleur streak', a: pa.streaks.longestStreak, b: pb.streaks.longestStreak, fmt: (v) => v + 'j' },
      { label: 'Jours actifs', a: pa.streaks.activeDays, b: pb.streaks.activeDays, fmt: (v) => v + 'j' },
    ];

    $('#compare-results').innerHTML = `
      <div class="compare-list">
        <div class="compare-row" style="background:transparent">
          <div class="compare-val left">${esc(pa.user.displayName)} <span class="val-muted" style="font-size:12px">@${esc(pa.user.username)}</span></div>
          <div class="compare-metric">${esc(state.period.toUpperCase())}</div>
          <div class="compare-val">${esc(pb.user.displayName)} <span class="val-muted" style="font-size:12px">@${esc(pb.user.username)}</span></div>
        </div>
        ${rows
          .map(
            (r) => `<div class="compare-row">
              <div class="compare-val left ${r.a > r.b ? 'win' : ''}">${r.fmt(r.a)}</div>
              <div class="compare-metric">${r.label}</div>
              <div class="compare-val ${r.b > r.a ? 'win' : ''}">${r.fmt(r.b)}</div>
            </div>`
          )
          .join('')}
      </div>
    `;
  }

  function renderWrappedCanvas() {
    const p = state.profile;
    const canvas = $('#wrapped-canvas');
    if (!p || !canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;

    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#f8fafc');
    grad.addColorStop(1, '#ffffff');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#8b95a5';
    ctx.font = '600 16px -apple-system, Inter, sans-serif';
    ctx.fillText(`${(state.site.siteName || 'TOKRANK').toUpperCase()} WRAPPED`, 60, 66);

    const tierText = `${p.tier.level} · ${p.tier.name}`;
    ctx.font = '600 15px -apple-system, Inter, sans-serif';
    const tw = ctx.measureText(tierText).width + 32;
    ctx.fillStyle = '#f1f5f9';
    ctx.beginPath();
    ctx.roundRect(W - 60 - tw, 40, tw, 34, 17);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.fillText(tierText, W - 60 - tw + 16, 62);

    ctx.fillStyle = '#475569';
    ctx.font = '600 22px -apple-system, Inter, sans-serif';
    ctx.fillText(`${p.user.displayName} (@${p.user.username})`, 60, 122);

    ctx.fillStyle = '#0f172a';
    ctx.font = '800 84px -apple-system, Inter, sans-serif';
    ctx.fillText(`${fmtTokens(p.totals.totalTokens)} tokens`, 56, 208);

    ctx.fillStyle = '#475569';
    ctx.font = '500 20px -apple-system, Inter, sans-serif';
    ctx.fillText(
      `Valeur estimée ${fmtCost(p.totals.cost)}  ·  ${p.totals.messages.toLocaleString('fr-FR')} échanges  ·  ${p.streaks.activeDays} jours actifs`,
      60,
      248
    );

    const stats = [
      { k: 'OUTPUT & RAISONNEMENT', v: fmtTokens(p.totals.output + p.totals.reasoning) },
      { k: 'CACHE HIT', v: (p.streaks.cacheHitRatio * 100).toFixed(1) + '%' },
      { k: 'RECORD STREAK', v: `${p.streaks.longestStreak} jours` },
      { k: 'JOUR RECORD', v: p.streaks.peakDay ? fmtTokens(p.streaks.peakDay.totalTokens) : '—' },
    ];
    stats.forEach((st, i) => {
      const bx = 60 + i * 274;
      const by = 286;
      ctx.fillStyle = '#f7f8fa';
      ctx.strokeStyle = '#e6e8ec';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bx, by, 258, 96, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#8b95a5';
      ctx.font = '600 12px -apple-system, Inter, sans-serif';
      ctx.fillText(st.k, bx + 20, by + 32);
      ctx.fillStyle = '#0f172a';
      ctx.font = '700 28px -apple-system, Inter, sans-serif';
      ctx.fillText(st.v, bx + 20, by + 70);
    });

    const drawCol = (title, items, x, y, width) => {
      ctx.fillStyle = '#f7f8fa';
      ctx.strokeStyle = '#e6e8ec';
      ctx.beginPath();
      ctx.roundRect(x, y, width, 206, 14);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#8b95a5';
      ctx.font = '600 12px -apple-system, Inter, sans-serif';
      ctx.fillText(title, x + 22, y + 32);

      items.slice(0, 4).forEach((item, idx) => {
        const ry = y + 64 + idx * 35;
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px -apple-system, Inter, sans-serif';
        ctx.fillText(item.label.slice(0, 28), x + 22, ry);
        ctx.fillStyle = '#475569';
        ctx.textAlign = 'right';
        ctx.fillText(`${fmtTokens(item.val)} (${item.pct.toFixed(0)}%)`, x + width - 22, ry);
        ctx.textAlign = 'left';

        ctx.fillStyle = '#e6e8ec';
        ctx.beginPath();
        ctx.roundRect(x + 22, ry + 8, width - 44, 6, 3);
        ctx.fill();
        ctx.fillStyle = item.color || '#0071E3';
        ctx.beginPath();
        ctx.roundRect(x + 22, ry + 8, Math.max(8, ((width - 44) * item.pct) / 100), 6, 3);
        ctx.fill();
      });
    };

    drawCol(
      'PLATEFORMES',
      p.clients.map((c) => ({ label: c.displayName, val: c.totalTokens, pct: c.sharePct, color: CLIENT_COLORS[c.client] })),
      60,
      412,
      526
    );
    drawCol(
      'MODÈLES PRINCIPAUX',
      p.models.map((m) => ({ label: m.model, val: m.totalTokens, pct: m.sharePct, color: '#0f172a' })),
      614,
      412,
      526
    );

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 13px -apple-system, Inter, sans-serif';
    ctx.fillText(location.host, 60, 652);
    ctx.textAlign = 'right';
    ctx.fillText(new Date().toISOString().slice(0, 10), W - 60, 652);
    ctx.textAlign = 'left';
  }

  function renderDevicesPanel() {
    $('#server-dns-value').textContent = location.host;
    $('#device-count-pill').textContent = String(state.devices.length);
    const listEl = $('#devices-list');
    if (state.devices.length === 0) {
      listEl.innerHTML = `<p class="desc" style="margin-top:8px">Aucun appareil lié pour l’instant. Lancez <strong>TokRank</strong> et saisissez <code>${esc(location.host)}</code>.</p>`;
    } else {
      listEl.innerHTML = state.devices
        .map(
          (d) => `
        <div class="device-row">
          <div class="device-row-left">
            <span class="status-dot"></span>
            <div>
              <div class="member-name">${esc(d.deviceName)}</div>
              <div class="member-sub">${esc(d.os)} · ${fmtRelTime(d.lastSyncedAt)}</div>
            </div>
          </div>
          <button class="btn btn-danger-ghost btn-sm" data-revoke-device="${esc(d.id)}">Révoquer</button>
        </div>`
        )
        .join('');
      for (const btn of $$('[data-revoke-device]')) {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-revoke-device');
          await api(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
          toast('Appareil révoqué');
          await loadSession();
        });
      }
    }
  }

  // ==================== ADMIN VIEW ====================

  async function loadAdminPanel() {
    const data = await api('/api/admin/overview');
    state.adminSettings = data.settings;
    state.adminUsers = data.users || [];
    state.adminFlags = data.flags || [];

    $('#admin-site-name').value = data.settings.siteName || 'TokRank';
    $('#admin-reg-open').checked = Boolean(data.settings.registrationOpen);
    $('#webhook-url').value = data.settings.webhookUrl || '';

    const hasDemo = state.adminUsers.some((u) => u.isDemo);
    $('#btn-admin-demo').textContent = hasDemo ? 'Supprimer les démos' : 'Ajouter 4 utilisateurs démo';

    renderAdminFlags();
    renderAdminUsersTable();
  }

  function renderAdminFlags() {
    const flags = state.adminFlags || [];
    $('#admin-flags-count').textContent = String(flags.length);
    const el = $('#admin-flags-list');
    if (flags.length === 0) {
      el.innerHTML = `<div class="flag-empty">Aucune anomalie détectée. Toutes les soumissions respectent les contrôles anti-triche.</div>`;
      return;
    }

    el.innerHTML = flags
      .map(
        (f) => `
      <div class="flag-row ${f.severity === 'high' ? 'high' : ''}">
        <div class="flag-body">
          <div class="flag-title">
            <span class="status-pill ${f.severity === 'high' ? 'status-banned' : 'status-hidden'}">${f.severity === 'high' ? 'Critique' : 'Avertissement'}</span>
            <strong>${esc(f.displayName)}</strong>
            <span class="val-muted">@${esc(f.username)} · ${esc(f.code)}</span>
          </div>
          <div class="flag-reason">${esc(f.reason)}</div>
        </div>
        <div class="admin-actions">
          <button class="btn btn-secondary btn-sm" data-flag-dismiss="${esc(f.id)}">Ignorer</button>
          <button class="btn btn-secondary btn-sm" data-flag-reset="${esc(f.userId)}" data-uname="${esc(f.username)}">Reset stats</button>
          <button class="btn btn-danger-ghost btn-sm" data-flag-ban="${esc(f.userId)}">Bannir</button>
        </div>
      </div>`
      )
      .join('');

    for (const btn of $$('[data-flag-dismiss]')) {
      btn.addEventListener('click', async () => {
        await api(`/api/admin/flags/${btn.getAttribute('data-flag-dismiss')}/dismiss`, { method: 'POST' });
        toast('Alerte ignorée');
        await loadAdminPanel();
      });
    }
    for (const btn of $$('[data-flag-reset]')) {
      btn.addEventListener('click', async () => {
        const uname = btn.getAttribute('data-uname');
        if (!confirm(`Réinitialiser tous les compteurs de @${uname} ?`)) return;
        await api(`/api/admin/users/${btn.getAttribute('data-flag-reset')}/reset-usage`, { method: 'POST' });
        toast(`Stats de @${uname} réinitialisées`);
        await Promise.all([loadAdminPanel(), refreshLeaderboard()]);
      });
    }
    for (const btn of $$('[data-flag-ban]')) {
      btn.addEventListener('click', async () => {
        await api(`/api/admin/users/${btn.getAttribute('data-flag-ban')}`, {
          method: 'PATCH',
          body: JSON.stringify({ isBanned: true }),
        });
        toast('Utilisateur banni');
        await Promise.all([loadAdminPanel(), refreshLeaderboard()]);
      });
    }
  }

  function renderAdminUsersTable() {
    const q = state.adminSearch.toLowerCase();
    const list = state.adminUsers.filter((u) => {
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
      );
    });

    $('#admin-users-tbody').innerHTML = list
      .map((u) => {
        const isSelf = u.id === state.user.id;
        const pills = [];
        if (u.isBanned) pills.push('<span class="status-pill status-banned">Banni</span>');
        else if (u.isHidden) pills.push('<span class="status-pill status-hidden">Masqué</span>');
        else pills.push('<span class="status-pill status-active">Visible</span>');
        if (u.role === 'admin') pills.push('<span class="status-pill status-admin">Admin</span>');
        if (u.openFlags > 0) pills.push(`<span class="status-pill status-flag">${u.openFlags} alerte${u.openFlags > 1 ? 's' : ''}</span>`);
        if (u.isDemo) pills.push('<span class="status-pill status-demo">Démo</span>');

        return `
        <tr>
          <td>
            <div class="member-cell">
              <span class="avatar" style="background:${esc(u.avatarColor)}">${esc(u.displayName.slice(0, 2).toUpperCase())}</span>
              <div>
                <div class="member-name">${esc(u.displayName)}${isSelf ? '<span class="chip chip-me">vous</span>' : ''}</div>
                <div class="member-sub">@${esc(u.username)} · ${esc(u.email)}</div>
              </div>
            </div>
          </td>
          <td><div class="status-pills">${pills.join('')}</div></td>
          <td class="num val-strong">${fmtTokens(u.totalTokens)}</td>
          <td class="num val-cost">${fmtCost(u.cost)}</td>
          <td class="num val-muted">${u.deviceCount}</td>
          <td class="num">
            <div class="admin-actions">
              <button class="btn btn-secondary btn-sm" data-admin-action="hide" data-uid="${esc(u.id)}" data-val="${!u.isHidden}">
                ${u.isHidden ? 'Afficher' : 'Masquer'}
              </button>
              ${
                !isSelf
                  ? `<button class="btn btn-secondary btn-sm" data-admin-action="role" data-uid="${esc(u.id)}" data-val="${u.role === 'admin' ? 'member' : 'admin'}">
                      ${u.role === 'admin' ? 'Retirer admin' : 'Admin'}
                    </button>
                    <button class="btn btn-secondary btn-sm" data-admin-action="reset" data-uid="${esc(u.id)}" data-uname="${esc(u.username)}">
                      Reset stats
                    </button>
                    <button class="btn ${u.isBanned ? 'btn-secondary' : 'btn-danger-ghost'} btn-sm" data-admin-action="ban" data-uid="${esc(u.id)}" data-val="${!u.isBanned}">
                      ${u.isBanned ? 'Débannir' : 'Bannir'}
                    </button>
                    <button class="btn btn-danger-ghost btn-sm" data-admin-action="delete" data-uid="${esc(u.id)}" data-uname="${esc(u.username)}">
                      Supprimer
                    </button>`
                  : ''
              }
            </div>
          </td>
        </tr>`;
      })
      .join('');

    for (const btn of $$('[data-admin-action]')) {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-admin-action');
        const uid = btn.getAttribute('data-uid');
        const val = btn.getAttribute('data-val');
        try {
          if (action === 'hide') {
            await api(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ isHidden: val === 'true' }) });
            toast(val === 'true' ? 'Utilisateur masqué du classement' : 'Utilisateur réaffiché');
          } else if (action === 'ban') {
            await api(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ isBanned: val === 'true' }) });
            toast(val === 'true' ? 'Utilisateur banni et déconnecté' : 'Utilisateur débanni');
          } else if (action === 'role') {
            await api(`/api/admin/users/${uid}`, { method: 'PATCH', body: JSON.stringify({ role: val }) });
            toast(val === 'admin' ? 'Promu administrateur' : 'Droits admin retirés');
          } else if (action === 'reset') {
            const uname = btn.getAttribute('data-uname');
            if (!confirm(`Réinitialiser tous les compteurs de @${uname} ?`)) return;
            await api(`/api/admin/users/${uid}/reset-usage`, { method: 'POST' });
            toast(`Compteurs de @${uname} réinitialisés`);
          } else if (action === 'delete') {
            const uname = btn.getAttribute('data-uname');
            if (!confirm(`Supprimer définitivement @${uname} et tout son historique ?`)) return;
            await api(`/api/admin/users/${uid}`, { method: 'DELETE' });
            toast(`@${uname} supprimé`);
          }
          await Promise.all([loadAdminPanel(), refreshLeaderboard()]);
        } catch (err) {
          toast(err.message);
        }
      });
    }
  }

  function syncHeaderFiltersVisibility(view) {
    const cfg = VIEW_FILTERS[view] || { period: false, client: false, sort: false };
    const anyVisible = cfg.period || cfg.client || cfg.sort;
    $('#global-filters').classList.toggle('hidden', !anyVisible);
    $('#period-pills').classList.toggle('hidden', !cfg.period);
    $('#client-filter').classList.toggle('hidden', !cfg.client);
    $('#sort-filter').classList.toggle('hidden', !cfg.sort);
  }

  function switchView(view) {
    state.view = view;
    for (const btn of $$('.side-link')) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === view);
    }
    for (const sec of $$('.view')) {
      sec.classList.toggle('hidden', sec.id !== `view-${view}`);
    }
    const meta = VIEW_META[view] || VIEW_META.leaderboard;
    $('#page-title').textContent = meta.title;
    $('#page-subtitle').textContent = meta.sub;
    syncHeaderFiltersVisibility(view);

    if (view === 'profile' || view === 'wrapped') void loadSelectedProfile();
    else if (view === 'compare') void runCompare();
    else if (view === 'analytics') void refreshLeaderboard();
    else if (view === 'leaderboard') void refreshLeaderboard();
    else if (view === 'admin') void loadAdminPanel();
  }

  function bindEvents() {
    for (const tab of $$('#auth-mode-tabs .seg')) {
      tab.addEventListener('click', () => {
        const mode = tab.getAttribute('data-auth-mode');
        $$('#auth-mode-tabs .seg').forEach((t) => t.classList.toggle('active', t === tab));
        $('#login-form').classList.toggle('hidden', mode !== 'login');
        $('#signup-form').classList.toggle('hidden', mode !== 'signup');
      });
    }

    $('#login-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const errEl = $('#login-error');
      errEl.classList.add('hidden');
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ identifier: fd.get('identifier'), password: fd.get('password') }),
        });
        await loadSession();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    $('#signup-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const errEl = $('#signup-error');
      errEl.classList.add('hidden');
      try {
        await api('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({
            email: fd.get('email'),
            username: fd.get('username'),
            displayName: fd.get('displayName') || undefined,
            password: fd.get('password'),
            serverPassphrase: fd.get('serverPassphrase') || undefined,
          }),
        });
        await loadSession();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    $('#btn-approve-device').addEventListener('click', async () => {
      const errEl = $('#link-error');
      errEl.classList.add('hidden');
      try {
        await api('/api/device/approve', {
          method: 'POST',
          body: JSON.stringify({ code: state.pendingLinkCode }),
        });
        $('#link-success').classList.remove('hidden');
        $('#btn-approve-device').classList.add('hidden');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });

    $('#btn-cancel-link').addEventListener('click', () => {
      state.pendingLinkCode = '';
      history.replaceState({}, '', '/');
      void loadSession();
    });

    for (const btn of $$('.side-link')) {
      btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')));
    }

    $('#btn-copy-dns').addEventListener('click', () => {
      navigator.clipboard?.writeText(location.host);
      toast(`Domaine ${location.host} copié`);
    });

    $('#btn-logout').addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      state.user = null;
      showAuth();
    });

    for (const pill of $$('#period-pills .seg')) {
      pill.addEventListener('click', () => {
        state.period = pill.getAttribute('data-period');
        $$('#period-pills .seg').forEach((p) => p.classList.toggle('active', p === pill));
        void refreshLeaderboard();
      });
    }
    $('#client-filter').addEventListener('change', (e) => {
      state.client = e.target.value;
      void refreshLeaderboard();
    });
    $('#sort-filter').addEventListener('change', (e) => {
      state.sort = e.target.value;
      void refreshLeaderboard();
    });
    $('#member-search').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderLeaderboardView();
    });

    $('#profile-member-select').addEventListener('change', (e) => {
      state.selectedUsername = e.target.value;
      $('#wrapped-member-select').value = state.selectedUsername;
      void loadSelectedProfile();
    });
    $('#wrapped-member-select').addEventListener('change', (e) => {
      state.selectedUsername = e.target.value;
      $('#profile-member-select').value = state.selectedUsername;
      void loadSelectedProfile();
    });

    for (const seg of $$('#graph-mode-toggle .seg')) {
      seg.addEventListener('click', () => {
        state.graphMode = seg.getAttribute('data-mode');
        $$('#graph-mode-toggle .seg').forEach((s) => s.classList.toggle('active', s === seg));
        drawContributionGraph();
      });
    }
    $('#btn-reset-3d').addEventListener('click', () => {
      state.yaw = DEFAULT_YAW;
      state.pitch = DEFAULT_PITCH;
      drawContributionGraph();
    });
    $('#theme-select').addEventListener('change', (e) => {
      state.theme = e.target.value;
      localStorage.setItem(STORAGE_THEME, state.theme);
      drawContributionGraph();
    });

    // Interactive 3D drag-to-rotate + hover tooltips
    const contribCanvas = $('#contrib-canvas');
    contribCanvas.addEventListener('pointerdown', (ev) => {
      if (state.graphMode !== '3d') return;
      state.dragging3d = true;
      state.dragStartX = ev.clientX;
      state.dragStartY = ev.clientY;
      state.dragStartYaw = state.yaw;
      state.dragStartPitch = state.pitch;
      contribCanvas.classList.add('dragging');
      contribCanvas.setPointerCapture?.(ev.pointerId);
    });
    contribCanvas.addEventListener('pointermove', (ev) => {
      if (state.dragging3d && state.graphMode === '3d') {
        const dx = ev.clientX - state.dragStartX;
        const dy = ev.clientY - state.dragStartY;
        state.yaw = state.dragStartYaw + dx * 0.008;
        state.pitch = Math.max(0.22, Math.min(1.38, state.dragStartPitch + dy * 0.006));
        drawContributionGraph();
        return;
      }
      const rect = contribCanvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      for (let i = state.hitBoxes.length - 1; i >= 0; i--) {
        const b = state.hitBoxes[i];
        if (mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h) {
          const d = b.data;
          $('#graph-hover-info').textContent = `${d.date} · ${fmtTokens(d.totalTokens)} tokens · ${fmtCost(d.cost)} · ${d.messages} échanges`;
          return;
        }
      }
    });
    const endDrag = () => {
      if (!state.dragging3d) return;
      state.dragging3d = false;
      contribCanvas.classList.remove('dragging');
    };
    contribCanvas.addEventListener('pointerup', endDrag);
    contribCanvas.addEventListener('pointercancel', endDrag);

    $('#btn-run-compare').addEventListener('click', () => void runCompare());
    $('#btn-export-png').addEventListener('click', () => {
      const a = document.createElement('a');
      a.download = `tokrank-wrapped-${state.selectedUsername || 'card'}.png`;
      a.href = $('#wrapped-canvas').toDataURL('image/png');
      a.click();
      toast('Carte Wrapped PNG téléchargée');
    });

    // Admin events
    $('#admin-user-search').addEventListener('input', (e) => {
      state.adminSearch = e.target.value;
      renderAdminUsersTable();
    });

    $('#btn-admin-demo').addEventListener('click', async () => {
      const hasDemo = state.adminUsers.some((u) => u.isDemo);
      await api(hasDemo ? '/api/admin/demo/clear' : '/api/admin/demo/seed', { method: 'POST' });
      toast(hasDemo ? 'Utilisateurs démo supprimés' : '4 utilisateurs démo ajoutés');
      await Promise.all([loadAdminPanel(), refreshLeaderboard()]);
    });

    $('#btn-save-sitename').addEventListener('click', async () => {
      const siteName = $('#admin-site-name').value.trim();
      const res = await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ siteName }) });
      state.site = res.settings;
      renderSidebar();
      toast('Nom du site enregistré');
    });

    $('#admin-reg-open').addEventListener('change', async (e) => {
      const registrationOpen = e.target.checked;
      await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ registrationOpen }) });
      toast(registrationOpen ? 'Inscriptions ouvertes' : 'Inscriptions fermées');
    });

    $('#btn-save-webhook').addEventListener('click', async () => {
      try {
        const webhookUrl = $('#webhook-url').value.trim() || null;
        await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ webhookUrl }) });
        $('#webhook-status').textContent = 'Enregistré';
      } catch (e) {
        $('#webhook-status').textContent = e.message;
      }
    });

    $('#btn-send-webhook').addEventListener('click', async () => {
      try {
        await api('/api/admin/webhook/notify?period=7d', { method: 'POST' });
        $('#webhook-status').textContent = 'Podium envoyé !';
      } catch (e) {
        $('#webhook-status').textContent = e.message;
      }
    });

    window.addEventListener('resize', () => {
      if (state.view === 'leaderboard') drawRaceChart();
      if (state.view === 'profile') {
        drawContributionGraph();
        drawHourlyChart();
      }
    });
  }

  boot();
})();
