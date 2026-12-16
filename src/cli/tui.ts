import readline from 'node:readline';
import {
  clientDisplayName,
  formatCost,
  formatNumber,
  formatPct,
  formatTokens,
  toLocalDateKey,
} from '../shared/format.js';
import type { AggregatedReport, LeaderboardEntry } from '../shared/types.js';
import { loadConfig, saveConfig } from './config.js';
import {
  ANSI,
  HEATMAP_THEMES,
  THEME_NAMES,
  pad,
  renderBar,
  renderContributionHeatmap,
} from './light.js';
import { fetchRemoteLeaderboard } from './sync.js';

const TABS = [
  { id: 'overview', label: '1 Overview' },
  { id: 'models', label: '2 Models' },
  { id: 'clients', label: '3 Platforms' },
  { id: 'daily', label: '4 Daily' },
  { id: 'hourly', label: '5 Hourly' },
  { id: 'monthly', label: '6 Monthly' },
  { id: 'projects', label: '7 Projects' },
  { id: 'sessions', label: '8 Sessions' },
  { id: 'stats', label: '9 Stats' },
  { id: 'leaderboard', label: '0 Leaderboard' },
] as const;

type TabId = (typeof TABS)[number]['id'];

export async function runInteractiveTui(
  initialReport: AggregatedReport,
  initialTab: string,
  rescan: () => Promise<AggregatedReport>
): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log('TTY not detected — falling back to --light mode.');
    return;
  }

  const cfg = loadConfig();
  let report = initialReport;
  let activeIdx = Math.max(
    0,
    TABS.findIndex((t) => t.id === initialTab)
  );
  let scrollOffset = 0;
  let sortByCost = false;
  let privacyMode = Boolean(cfg.privacyMode);
  let themeIdx = Math.max(0, THEME_NAMES.indexOf(cfg.theme || 'emerald'));
  let statusMsg = '';
  let leaderboardData: { groupName: string; period: string; entries: LeaderboardEntry[] } | null = null;
  let leaderboardLoading = false;

  const loadLeaderboard = async () => {
    if (leaderboardLoading) return;
    leaderboardLoading = true;
    leaderboardData = await fetchRemoteLeaderboard({ period: 'all' });
    leaderboardLoading = false;
    render();
  };

  // Preload private leaderboard in background if logged in
  if (cfg.serverUrl && cfg.apiToken) {
    void loadLeaderboard();
  }

  const render = () => {
    const cols = Math.max(80, process.stdout.columns || 110);
    const rows = Math.max(24, process.stdout.rows || 34);
    const themeName = THEME_NAMES[themeIdx];
    const t = report.totals;
    const s = report.streaks;

    const lines: string[] = [];

    // Header bar
    const title = `${ANSI.bold}${ANSI.cyan} ⚡ TOKRANK ${ANSI.reset} ${ANSI.dim}Private Token Analytics${ANSI.reset}`;
    const meta = `${ANSI.yellow}${report.tier.badge} ${report.tier.level}${ANSI.reset}  ${ANSI.bold}${formatTokens(t.totalTokens)}${ANSI.reset} tok  ${ANSI.green}${formatCost(t.cost)}${ANSI.reset}  🔥 ${s.currentStreak}d`;
    lines.push(`${title}    ${meta}`);

    // Tabs bar
    const tabBar = TABS.map((tab, idx) =>
      idx === activeIdx
        ? `${ANSI.bgAccent}${ANSI.white}${ANSI.bold} ${tab.label} ${ANSI.reset}`
        : `${ANSI.dim} ${tab.label} ${ANSI.reset}`
    ).join('');
    lines.push(tabBar);
    lines.push(`${ANSI.dim}${'─'.repeat(Math.min(cols, 130))}${ANSI.reset}`);

    const body: string[] = [];
    const tabId: TabId = TABS[activeIdx].id;

    if (tabId === 'overview') {
      body.push(
        `  ${ANSI.bold}Tokens:${ANSI.reset} ${ANSI.cyan}${formatNumber(t.totalTokens)}${ANSI.reset}   ${ANSI.bold}In:${ANSI.reset} ${formatTokens(t.input)}   ${ANSI.bold}Out:${ANSI.reset} ${formatTokens(t.output)}   ${ANSI.bold}Think:${ANSI.reset} ${formatTokens(t.reasoning)}   ${ANSI.bold}CacheR:${ANSI.reset} ${formatTokens(t.cacheRead)} (${formatPct(s.cacheHitRatio)})   ${ANSI.bold}CacheW:${ANSI.reset} ${formatTokens(t.cacheWrite)}`
      );
      body.push(
        `  ${ANSI.bold}Value:${ANSI.reset} ${ANSI.green}${formatCost(t.cost)}${ANSI.reset}   ${ANSI.bold}Turns:${ANSI.reset} ${formatNumber(t.messages)}   ${ANSI.bold}Sessions:${ANSI.reset} ${formatNumber(t.sessions)}   ${ANSI.bold}Active Days:${ANSI.reset} ${s.activeDays}   ${ANSI.bold}Best Streak:${ANSI.reset} ${s.longestStreak}d`
      );
      body.push('');
      body.push(`  ${ANSI.bold}Contribution Graph${ANSI.reset} ${ANSI.dim}(Theme: ${HEATMAP_THEMES[themeName].name} — press [t] to cycle)${ANSI.reset}`);
      const weeks = cols >= 120 ? 44 : cols >= 100 ? 34 : 26;
      for (const l of renderContributionHeatmap(report, themeName, weeks)) {
        body.push('  ' + l);
      }
      body.push('');
      body.push(`  ${ANSI.bold}Platforms Breakdown${ANSI.reset}`);
      for (const c of report.clients.slice(0, 6)) {
        body.push(
          `    ${pad(c.displayName, 18)} ${renderBar(c.sharePct / 100, 22)} ${pad(formatTokens(c.totalTokens), 9, 'right')}  ${ANSI.green}${pad(formatCost(c.cost), 9, 'right')}${ANSI.reset}  ${ANSI.dim}${c.sharePct.toFixed(1)}% · ${c.sessions} sessions${ANSI.reset}`
        );
      }
      body.push('');
      body.push(`  ${ANSI.bold}Top Models${ANSI.reset}`);
      for (const m of report.models.slice(0, 6)) {
        body.push(
          `    ${pad(m.model, 34)} ${pad(formatTokens(m.totalTokens), 9, 'right')}  ${ANSI.green}${pad(formatCost(m.cost), 9, 'right')}${ANSI.reset}  ${ANSI.dim}${m.sharePct.toFixed(1)}% · ${m.clients.map(clientDisplayName).join(', ')}${ANSI.reset}`
        );
      }
    } else if (tabId === 'models') {
      const sorted = [...report.models].sort((a, b) =>
        sortByCost ? b.cost - a.cost : b.totalTokens - a.totalTokens
      );
      body.push(
        `  ${ANSI.bold}${pad('Model', 34)} ${pad('Input', 9, 'right')} ${pad('Output', 9, 'right')} ${pad('Think', 9, 'right')} ${pad('CacheR', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')} ${pad('Share', 7, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(102)}${ANSI.reset}`);
      for (const m of sorted) {
        body.push(
          `  ${pad(m.model, 34)} ${pad(formatTokens(m.tokens.input), 9, 'right')} ${pad(formatTokens(m.tokens.output), 9, 'right')} ${pad(formatTokens(m.tokens.reasoning), 9, 'right')} ${pad(formatTokens(m.tokens.cacheRead), 9, 'right')} ${ANSI.bold}${pad(formatTokens(m.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(m.cost), 9, 'right')}${ANSI.reset} ${pad(m.sharePct.toFixed(1) + '%', 7, 'right')}`
        );
      }
    } else if (tabId === 'clients') {
      const sorted = [...report.clients].sort((a, b) =>
        sortByCost ? b.cost - a.cost : b.totalTokens - a.totalTokens
      );
      body.push(
        `  ${ANSI.bold}${pad('Platform', 20)} ${pad('Bar', 22)} ${pad('Sessions', 9, 'right')} ${pad('Turns', 8, 'right')} ${pad('Output', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(94)}${ANSI.reset}`);
      for (const c of sorted) {
        body.push(
          `  ${pad(c.displayName, 20)} ${renderBar(c.sharePct / 100, 20)}  ${pad(formatNumber(c.sessions), 9, 'right')} ${pad(formatNumber(c.messages), 8, 'right')} ${pad(formatTokens(c.tokens.output + c.tokens.reasoning), 9, 'right')} ${ANSI.bold}${pad(formatTokens(c.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(c.cost), 9, 'right')}${ANSI.reset}`
        );
      }
    } else if (tabId === 'daily') {
      const list = [...report.daily].reverse();
      const maxVal = Math.max(1, ...list.map((d) => (sortByCost ? d.cost : d.totalTokens)));
      body.push(
        `  ${ANSI.bold}${pad('Date', 12)} ${pad('Activity', 24)} ${pad('Total', 10, 'right')} ${pad('Output', 9, 'right')} ${pad('CacheR', 9, 'right')} ${pad('Cost', 9, 'right')} ${pad('Turns', 7, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(86)}${ANSI.reset}`);
      for (const d of list) {
        const ratio = (sortByCost ? d.cost : d.totalTokens) / maxVal;
        body.push(
          `  ${pad(d.date, 12)} ${renderBar(ratio, 22)}  ${ANSI.bold}${pad(formatTokens(d.totalTokens), 10, 'right')}${ANSI.reset} ${pad(formatTokens(d.tokens.output + d.tokens.reasoning), 9, 'right')} ${pad(formatTokens(d.tokens.cacheRead), 9, 'right')} ${ANSI.green}${pad(formatCost(d.cost), 9, 'right')}${ANSI.reset} ${pad(formatNumber(d.messages), 7, 'right')}`
        );
      }
    } else if (tabId === 'hourly') {
      const maxVal = Math.max(1, ...report.hourly.map((h) => (sortByCost ? h.cost : h.totalTokens)));
      body.push(`  ${ANSI.bold}24-Hour Activity Profile (Local Time)${ANSI.reset}`);
      body.push('');
      for (const h of report.hourly) {
        const hh = `${String(h.hour).padStart(2, '0')}:00`;
        const ratio = (sortByCost ? h.cost : h.totalTokens) / maxVal;
        body.push(
          `  ${hh}  ${renderBar(ratio, 34, ANSI.magenta)}  ${pad(formatTokens(h.totalTokens), 10, 'right')}  ${ANSI.green}${pad(formatCost(h.cost), 9, 'right')}${ANSI.reset}  ${ANSI.dim}${formatNumber(h.messages)} turns${ANSI.reset}`
        );
      }
    } else if (tabId === 'monthly') {
      const maxVal = Math.max(1, ...report.monthly.map((m) => (sortByCost ? m.cost : m.totalTokens)));
      body.push(
        `  ${ANSI.bold}${pad('Month', 10)} ${pad('Bar', 22)} ${pad('Days', 6, 'right')} ${pad('Input', 9, 'right')} ${pad('Output', 9, 'right')} ${pad('CacheR', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 10, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(92)}${ANSI.reset}`);
      for (const m of report.monthly) {
        const ratio = (sortByCost ? m.cost : m.totalTokens) / maxVal;
        body.push(
          `  ${pad(m.month, 10)} ${renderBar(ratio, 20)}  ${pad(m.activeDays + 'd', 6, 'right')} ${pad(formatTokens(m.tokens.input), 9, 'right')} ${pad(formatTokens(m.tokens.output + m.tokens.reasoning), 9, 'right')} ${pad(formatTokens(m.tokens.cacheRead), 9, 'right')} ${ANSI.bold}${pad(formatTokens(m.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(m.cost), 10, 'right')}${ANSI.reset}`
        );
      }
    } else if (tabId === 'projects') {
      const sorted = [...report.projects].sort((a, b) =>
        sortByCost ? b.cost - a.cost : b.totalTokens - a.totalTokens
      );
      body.push(
        `  ${ANSI.bold}${pad('Project', 28)} ${pad('Platforms', 22)} ${pad('Sessions', 9, 'right')} ${pad('Turns', 8, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(92)}${ANSI.reset}`);
      for (const [i, p] of sorted.entries()) {
        const label = privacyMode ? `workspace-${i + 1}` : p.workspaceLabel;
        body.push(
          `  ${pad(label, 28)} ${pad(p.clients.map(clientDisplayName).join(', '), 22)} ${pad(formatNumber(p.sessions), 9, 'right')} ${pad(formatNumber(p.messages), 8, 'right')} ${ANSI.bold}${pad(formatTokens(p.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(p.cost), 9, 'right')}${ANSI.reset}`
        );
      }
    } else if (tabId === 'sessions') {
      const sorted = [...report.sessions].sort((a, b) =>
        sortByCost ? b.cost - a.cost : b.totalTokens - a.totalTokens
      );
      body.push(
        `  ${ANSI.bold}${pad('Last Active', 12)} ${pad('Platform', 16)} ${pad('Project', 22)} ${pad('Turns', 7, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
      );
      body.push(`  ${ANSI.dim}${'─'.repeat(82)}${ANSI.reset}`);
      for (const [i, sess] of sorted.slice(0, 120).entries()) {
        const proj = privacyMode ? `project-${i + 1}` : sess.workspaceLabel;
        body.push(
          `  ${pad(toLocalDateKey(sess.lastTimestampMs), 12)} ${pad(clientDisplayName(sess.client), 16)} ${pad(proj, 22)} ${pad(formatNumber(sess.messages), 7, 'right')} ${ANSI.bold}${pad(formatTokens(sess.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(sess.cost), 9, 'right')}${ANSI.reset}`
        );
      }
    } else if (tabId === 'stats') {
      body.push(`  ${ANSI.bold}${ANSI.yellow}Kardashev Scale Progression${ANSI.reset}`);
      body.push(
        `    Current Tier:  ${report.tier.badge} ${ANSI.bold}${report.tier.level} — ${report.tier.name}${ANSI.reset}`
      );
      if (report.tier.nextThreshold) {
        body.push(
          `    Next Tier:     ${renderBar(report.tier.progressPct / 100, 30, ANSI.yellow)} ${report.tier.progressPct.toFixed(1)}% toward ${formatTokens(report.tier.nextThreshold)}`
        );
      }
      body.push('');
      body.push(`  ${ANSI.bold}Efficiency & Habits${ANSI.reset}`);
      body.push(`    Avg Daily Tokens:   ${formatTokens(s.avgDailyTokens)} / active day`);
      body.push(`    Avg Daily Cost:     ${formatCost(s.avgDailyCost)} / active day`);
      body.push(`    Cache Hit Rate:     ${formatPct(s.cacheHitRatio)}`);
      body.push(`    Output Share:       ${formatPct(s.outputRatio)}`);
      body.push(`    Active Consistency: ${s.activeDays} / ${s.totalDaysSpan} days (${formatPct(s.totalDaysSpan > 0 ? s.activeDays / s.totalDaysSpan : 0)})`);
      if (s.peakDay) {
        body.push(`    Peak Day:           ${s.peakDay.date} (${formatTokens(s.peakDay.totalTokens)} · ${formatCost(s.peakDay.cost)})`);
      }
      if (s.peakHour) {
        body.push(`    Peak Hour:          ${String(s.peakHour.hour).padStart(2, '0')}:00 (${formatTokens(s.peakHour.totalTokens)})`);
      }
      body.push('');
      body.push(`  ${ANSI.bold}Detected Local Sources${ANSI.reset}`);
      body.push(`    Clients found:      ${report.scanStats.detectedClients.map(clientDisplayName).join(', ') || 'None'}`);
      body.push(`    Scan speed:         ${report.scanStats.durationMs}ms (${report.scanStats.filesScanned} parsed, ${report.scanStats.filesCached} cached)`);
    } else if (tabId === 'leaderboard') {
      if (!cfg.serverUrl || !cfg.apiToken) {
        body.push(`  ${ANSI.yellow}Not connected to a private TokRank server yet.${ANSI.reset}`);
        body.push('');
        body.push(`  1. Start your private server:  ${ANSI.cyan}tokrank serve${ANSI.reset}`);
        body.push(`  2. Connect & create a group:   ${ANSI.cyan}tokrank login${ANSI.reset}`);
        body.push(`  3. Sync your stats:            ${ANSI.cyan}tokrank submit${ANSI.reset}`);
      } else if (!leaderboardData) {
        body.push(`  ${ANSI.dim}Loading private leaderboard from ${cfg.serverUrl}... (press [r] to refresh)${ANSI.reset}`);
      } else {
        body.push(
          `  ${ANSI.bold}${ANSI.yellow}🏆 ${leaderboardData.groupName}${ANSI.reset} ${ANSI.dim}(${leaderboardData.period} · ${cfg.serverUrl})${ANSI.reset}`
        );
        body.push('');
        body.push(
          `  ${ANSI.bold}${pad('#', 4)} ${pad('Member', 20)} ${pad('Total', 10, 'right')} ${pad('Output', 9, 'right')} ${pad('Cost', 10, 'right')} ${pad('Streak', 7, 'right')} ${pad('Top Platform', 16)} ${pad('Tier', 12)}${ANSI.reset}`
        );
        body.push(`  ${ANSI.dim}${'─'.repeat(94)}${ANSI.reset}`);
        for (const e of leaderboardData.entries) {
          const medal = e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : `${e.rank}.`;
          const isMe = cfg.username && e.username === cfg.username;
          const who = isMe ? `${ANSI.cyan}${ANSI.bold}${e.displayName} ★${ANSI.reset}` : e.displayName;
          body.push(
            `  ${pad(medal, 4)} ${pad(who, 20)} ${ANSI.bold}${pad(formatTokens(e.totalTokens), 10, 'right')}${ANSI.reset} ${pad(formatTokens(e.outputTokens + e.reasoningTokens), 9, 'right')} ${ANSI.green}${pad(formatCost(e.cost), 10, 'right')}${ANSI.reset} ${pad(e.currentStreak + 'd', 7, 'right')} ${pad(clientDisplayName(e.topClient), 16)} ${e.tier.badge} ${e.tier.level}`
          );
        }
      }
    }

    const maxVisible = Math.max(8, rows - 6);
    const maxScroll = Math.max(0, body.length - maxVisible);
    if (scrollOffset > maxScroll) scrollOffset = maxScroll;
    if (scrollOffset < 0) scrollOffset = 0;

    const slice = body.slice(scrollOffset, scrollOffset + maxVisible);
    lines.push(...slice);
    while (lines.length < rows - 2) lines.push('');

    // Footer help bar
    lines.push(`${ANSI.dim}${'─'.repeat(Math.min(cols, 130))}${ANSI.reset}`);
    const footer = `${ANSI.dim}[←/→/Tab/1-0] View  [↑/↓] Scroll  [s] Sort:${sortByCost ? 'Cost' : 'Tokens'}  [t] Theme:${themeName}  [p] Privacy:${privacyMode ? 'ON' : 'OFF'}  [r] Refresh  [q] Quit${statusMsg ? '  │  ' + statusMsg : ''}${ANSI.reset}`;
    lines.push(footer);

    process.stdout.write('\x1b[H\x1b[2J' + lines.join('\n'));
  };

  return new Promise<void>((resolve) => {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdout.write('\x1b[?1049h\x1b[?25l'); // enter alt screen + hide cursor

    const cleanup = () => {
      process.stdout.write('\x1b[?25h\x1b[?1049l'); // show cursor + leave alt screen
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.removeListener('keypress', onKey);
      process.stdout.removeListener('resize', render);
      resolve();
    };

    const onKey = async (_str: string, key: readline.Key) => {
      if (!key) return;
      statusMsg = '';
      if (key.name === 'q' || (key.ctrl && key.name === 'c') || key.name === 'escape') {
        cleanup();
        return;
      }
      if (key.name === 'tab' || key.name === 'right' || key.name === 'l') {
        activeIdx = (activeIdx + 1) % TABS.length;
        scrollOffset = 0;
        if (TABS[activeIdx].id === 'leaderboard' && !leaderboardData) void loadLeaderboard();
      } else if (key.name === 'left' || key.name === 'h') {
        activeIdx = (activeIdx - 1 + TABS.length) % TABS.length;
        scrollOffset = 0;
        if (TABS[activeIdx].id === 'leaderboard' && !leaderboardData) void loadLeaderboard();
      } else if (key.name === 'down' || key.name === 'j') {
        scrollOffset += 1;
      } else if (key.name === 'up' || key.name === 'k') {
        scrollOffset = Math.max(0, scrollOffset - 1);
      } else if (key.name === 'pagedown') {
        scrollOffset += 12;
      } else if (key.name === 'pageup') {
        scrollOffset = Math.max(0, scrollOffset - 12);
      } else if (key.name === 's') {
        sortByCost = !sortByCost;
      } else if (key.name === 'p') {
        privacyMode = !privacyMode;
        saveConfig({ ...loadConfig(), privacyMode });
      } else if (key.name === 't') {
        themeIdx = (themeIdx + 1) % THEME_NAMES.length;
        saveConfig({ ...loadConfig(), theme: THEME_NAMES[themeIdx] });
      } else if (key.name === 'r') {
        statusMsg = 'Refreshing...';
        render();
        report = await rescan();
        if (cfg.serverUrl && cfg.apiToken) void loadLeaderboard();
        statusMsg = `Refreshed in ${report.scanStats.durationMs}ms`;
      } else if (key.sequence && /^[0-9]$/.test(key.sequence)) {
        const idx = key.sequence === '0' ? 9 : Number(key.sequence) - 1;
        if (idx >= 0 && idx < TABS.length) {
          activeIdx = idx;
          scrollOffset = 0;
          if (TABS[activeIdx].id === 'leaderboard' && !leaderboardData) void loadLeaderboard();
        }
      }
      render();
    };

    process.stdin.on('keypress', onKey);
    process.stdout.on('resize', render);
    render();
  });
}
