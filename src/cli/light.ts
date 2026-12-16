import {
  clientDisplayName,
  formatCost,
  formatNumber,
  formatPct,
  formatTokens,
  toLocalDateKey,
} from '../shared/format.js';
import type { AggregatedReport, LeaderboardEntry } from '../shared/types.js';

export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  blue: '\x1b[34m',
  red: '\x1b[31m',
  white: '\x1b[97m',
  gray: '\x1b[90m',
  bgDark: '\x1b[48;5;235m',
  bgAccent: '\x1b[48;5;24m',
};

export interface HeatmapTheme {
  name: string;
  levels: [string, string, string, string, string];
}

export const HEATMAP_THEMES: Record<string, HeatmapTheme> = {
  emerald: {
    name: 'Emerald',
    levels: ['\x1b[38;5;238m', '\x1b[38;5;22m', '\x1b[38;5;28m', '\x1b[38;5;34m', '\x1b[38;5;46m'],
  },
  ocean: {
    name: 'Ocean',
    levels: ['\x1b[38;5;238m', '\x1b[38;5;17m', '\x1b[38;5;25m', '\x1b[38;5;39m', '\x1b[38;5;51m'],
  },
  sunset: {
    name: 'Sunset',
    levels: ['\x1b[38;5;238m', '\x1b[38;5;52m', '\x1b[38;5;130m', '\x1b[38;5;208m', '\x1b[38;5;220m'],
  },
  amethyst: {
    name: 'Amethyst',
    levels: ['\x1b[38;5;238m', '\x1b[38;5;53m', '\x1b[38;5;91m', '\x1b[38;5;135m', '\x1b[38;5;177m'],
  },
  fire: {
    name: 'Fire',
    levels: ['\x1b[38;5;238m', '\x1b[38;5;88m', '\x1b[38;5;160m', '\x1b[38;5;202m', '\x1b[38;5;226m'],
  },
  mono: {
    name: 'Monochrome',
    levels: ['\x1b[38;5;237m', '\x1b[38;5;242m', '\x1b[38;5;247m', '\x1b[38;5;252m', '\x1b[38;5;255m'],
  },
};

export const THEME_NAMES = Object.keys(HEATMAP_THEMES);

export function pad(str: string, width: number, align: 'left' | 'right' = 'left'): string {
  const plain = str.replace(/\x1b\[[0-9;]*m/g, '');
  if (plain.length >= width) {
    if (plain.length === str.length) return str.slice(0, Math.max(0, width - 1)) + (width > 1 ? '…' : '');
    return str;
  }
  const diff = width - plain.length;
  return align === 'right' ? ' '.repeat(diff) + str : str + ' '.repeat(diff);
}

export function renderBar(ratio: number, width = 20, color = ANSI.cyan): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  return `${color}${'█'.repeat(filled)}${ANSI.gray}${'░'.repeat(width - filled)}${ANSI.reset}`;
}

export function renderContributionHeatmap(
  report: AggregatedReport,
  themeName = 'emerald',
  weeks = 26
): string[] {
  const theme = HEATMAP_THEMES[themeName] ?? HEATMAP_THEMES.emerald;
  const map = new Map(report.daily.map((d) => [d.date, d.intensity]));

  const today = new Date();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  // Align start to Sunday `weeks` ago
  const start = new Date(end);
  start.setDate(start.getDate() - (weeks * 7 - 1) - start.getDay());

  const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const grid: number[][] = Array.from({ length: 7 }, () => []);
  const monthHeader: string[] = [];

  const cursor = new Date(start);
  let lastMonth = -1;
  let col = 0;
  while (cursor <= end) {
    const dow = cursor.getDay();
    if (dow === 0) {
      const m = cursor.getMonth();
      if (m !== lastMonth) {
        const label = cursor.toLocaleString('en-US', { month: 'short' });
        monthHeader.push(label.slice(0, 2));
        lastMonth = m;
      } else {
        monthHeader.push('  ');
      }
      col++;
    }
    const key = toLocalDateKey(cursor.getTime());
    grid[dow].push(map.get(key) ?? 0);
    cursor.setDate(cursor.getDate() + 1);
  }

  const lines: string[] = [];
  lines.push(`    ${ANSI.dim}${monthHeader.join('')}${ANSI.reset}`);
  for (let r = 0; r < 7; r++) {
    const label = r === 1 || r === 3 || r === 5 ? dayLabels[r] : '   ';
    const cells = grid[r].map((lvl) => `${theme.levels[lvl]}■ ${ANSI.reset}`).join('');
    lines.push(`${ANSI.dim}${label}${ANSI.reset} ${cells}`);
  }
  lines.push(
    `    ${ANSI.dim}Less ${theme.levels.map((c) => `${c}■`).join(' ')}${ANSI.dim} More  (${theme.name} · ${col}w)${ANSI.reset}`
  );
  return lines;
}

export function renderLightReport(
  report: AggregatedReport,
  view: string,
  options: { theme?: string; privacy?: boolean } = {}
): string {
  const out: string[] = [];
  const t = report.totals;
  const s = report.streaks;

  out.push(
    `${ANSI.bold}${ANSI.cyan}⚡ TokRank${ANSI.reset} ${ANSI.dim}· Local Multi-Platform Token Analytics (${report.scanStats.durationMs}ms · ${report.scanStats.filesScanned} parsed / ${report.scanStats.filesCached} cached)${ANSI.reset}`
  );
  out.push(
    `${ANSI.bold}${formatTokens(t.totalTokens)}${ANSI.reset} tokens  │  ${ANSI.green}${formatCost(t.cost)}${ANSI.reset} est.  │  ${ANSI.yellow}${report.tier.badge} ${report.tier.level} (${report.tier.name})${ANSI.reset}  │  🔥 ${s.currentStreak}d streak (best ${s.longestStreak}d)`
  );
  out.push(
    `${ANSI.dim}In: ${formatTokens(t.input)}  Out: ${formatTokens(t.output)}  Reasoning: ${formatTokens(t.reasoning)}  Cache Read: ${formatTokens(t.cacheRead)} (${formatPct(s.cacheHitRatio)})  Cache Write: ${formatTokens(t.cacheWrite)}${ANSI.reset}`
  );
  out.push('');

  if (view === 'overview' || view === 'stats') {
    out.push(`${ANSI.bold}Contribution Activity${ANSI.reset}`);
    out.push(...renderContributionHeatmap(report, options.theme ?? 'emerald', 26));
    out.push('');
    out.push(`${ANSI.bold}Platforms${ANSI.reset}`);
    for (const c of report.clients) {
      out.push(
        `  ${pad(c.displayName, 18)} ${renderBar(c.sharePct / 100, 18)} ${pad(formatTokens(c.totalTokens), 9, 'right')}  ${pad(formatCost(c.cost), 9, 'right')}  ${ANSI.dim}${c.sharePct.toFixed(1)}% · ${c.sessions} sess${ANSI.reset}`
      );
    }
    out.push('');
    out.push(`${ANSI.bold}Top Models${ANSI.reset}`);
    for (const m of report.models.slice(0, 10)) {
      out.push(
        `  ${pad(m.model, 32)} ${pad(formatTokens(m.totalTokens), 9, 'right')}  ${pad(formatCost(m.cost), 9, 'right')}  ${ANSI.dim}In ${formatTokens(m.tokens.input)} · Out ${formatTokens(m.tokens.output + m.tokens.reasoning)} · Cache ${formatTokens(m.tokens.cacheRead)}${ANSI.reset}`
      );
    }
  } else if (view === 'models') {
    out.push(
      `${ANSI.bold}${pad('Model', 34)} ${pad('Input', 9, 'right')} ${pad('Output', 9, 'right')} ${pad('Reason', 9, 'right')} ${pad('CacheR', 9, 'right')} ${pad('Total', 9, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(96) + ANSI.reset);
    for (const m of report.models) {
      out.push(
        `${pad(m.model, 34)} ${pad(formatTokens(m.tokens.input), 9, 'right')} ${pad(formatTokens(m.tokens.output), 9, 'right')} ${pad(formatTokens(m.tokens.reasoning), 9, 'right')} ${pad(formatTokens(m.tokens.cacheRead), 9, 'right')} ${ANSI.bold}${pad(formatTokens(m.totalTokens), 9, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(m.cost), 9, 'right')}${ANSI.reset}`
      );
    }
  } else if (view === 'clients' || view === 'agents') {
    out.push(
      `${ANSI.bold}${pad('Platform', 20)} ${pad('Sessions', 9, 'right')} ${pad('Turns', 8, 'right')} ${pad('Output', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')} ${pad('Share', 7, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(80) + ANSI.reset);
    for (const c of report.clients) {
      out.push(
        `${pad(c.displayName, 20)} ${pad(formatNumber(c.sessions), 9, 'right')} ${pad(formatNumber(c.messages), 8, 'right')} ${pad(formatTokens(c.tokens.output + c.tokens.reasoning), 9, 'right')} ${ANSI.bold}${pad(formatTokens(c.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(c.cost), 9, 'right')}${ANSI.reset} ${pad(c.sharePct.toFixed(1) + '%', 7, 'right')}`
      );
    }
  } else if (view === 'daily') {
    const recent = [...report.daily].reverse().slice(0, 30);
    const maxTok = Math.max(1, ...recent.map((d) => d.totalTokens));
    out.push(
      `${ANSI.bold}${pad('Date', 12)} ${pad('Activity', 22)} ${pad('Total', 9, 'right')} ${pad('Output', 9, 'right')} ${pad('Cost', 9, 'right')} ${pad('Turns', 7, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(74) + ANSI.reset);
    for (const d of recent) {
      out.push(
        `${pad(d.date, 12)} ${renderBar(d.totalTokens / maxTok, 20)}  ${pad(formatTokens(d.totalTokens), 9, 'right')} ${pad(formatTokens(d.tokens.output + d.tokens.reasoning), 9, 'right')} ${ANSI.green}${pad(formatCost(d.cost), 9, 'right')}${ANSI.reset} ${pad(formatNumber(d.messages), 7, 'right')}`
      );
    }
  } else if (view === 'hourly') {
    const maxTok = Math.max(1, ...report.hourly.map((h) => h.totalTokens));
    out.push(`${ANSI.bold}Hourly Token Distribution (Local Time)${ANSI.reset}`);
    for (const h of report.hourly) {
      const hh = `${String(h.hour).padStart(2, '0')}:00`;
      out.push(
        `  ${hh}  ${renderBar(h.totalTokens / maxTok, 28, ANSI.magenta)}  ${pad(formatTokens(h.totalTokens), 9, 'right')}  ${ANSI.green}${pad(formatCost(h.cost), 8, 'right')}${ANSI.reset}  ${ANSI.dim}${h.messages} turns${ANSI.reset}`
      );
    }
  } else if (view === 'monthly') {
    out.push(
      `${ANSI.bold}${pad('Month', 10)} ${pad('Active', 8, 'right')} ${pad('Input', 9, 'right')} ${pad('Output', 9, 'right')} ${pad('CacheR', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 10, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(74) + ANSI.reset);
    for (const m of report.monthly) {
      out.push(
        `${pad(m.month, 10)} ${pad(m.activeDays + 'd', 8, 'right')} ${pad(formatTokens(m.tokens.input), 9, 'right')} ${pad(formatTokens(m.tokens.output + m.tokens.reasoning), 9, 'right')} ${pad(formatTokens(m.tokens.cacheRead), 9, 'right')} ${ANSI.bold}${pad(formatTokens(m.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(m.cost), 10, 'right')}${ANSI.reset}`
      );
    }
  } else if (view === 'projects') {
    out.push(
      `${ANSI.bold}${pad('Project', 28)} ${pad('Platforms', 20)} ${pad('Sessions', 9, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(82) + ANSI.reset);
    for (const [i, p] of report.projects.slice(0, 25).entries()) {
      const name = options.privacy ? `project-${i + 1}` : p.workspaceLabel;
      out.push(
        `${pad(name, 28)} ${pad(p.clients.map(clientDisplayName).join(', '), 20)} ${pad(formatNumber(p.sessions), 9, 'right')} ${ANSI.bold}${pad(formatTokens(p.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(p.cost), 9, 'right')}${ANSI.reset}`
      );
    }
  } else if (view === 'sessions') {
    out.push(
      `${ANSI.bold}${pad('Date', 12)} ${pad('Client', 15)} ${pad('Project', 20)} ${pad('Turns', 7, 'right')} ${pad('Total', 10, 'right')} ${pad('Cost', 9, 'right')}${ANSI.reset}`
    );
    out.push(ANSI.dim + '─'.repeat(80) + ANSI.reset);
    for (const [i, sess] of report.sessions.slice(0, 25).entries()) {
      const proj = options.privacy ? `project-${i + 1}` : sess.workspaceLabel;
      out.push(
        `${pad(toLocalDateKey(sess.lastTimestampMs), 12)} ${pad(clientDisplayName(sess.client), 15)} ${pad(proj, 20)} ${pad(formatNumber(sess.messages), 7, 'right')} ${ANSI.bold}${pad(formatTokens(sess.totalTokens), 10, 'right')}${ANSI.reset} ${ANSI.green}${pad(formatCost(sess.cost), 9, 'right')}${ANSI.reset}`
      );
    }
  }

  return out.join('\n');
}

export function renderLeaderboardTable(
  groupName: string,
  period: string,
  entries: LeaderboardEntry[],
  currentUsername?: string
): string {
  const out: string[] = [];
  out.push(
    `${ANSI.bold}${ANSI.yellow}🏆 Private Leaderboard — ${groupName}${ANSI.reset} ${ANSI.dim}(${period} · ${entries.length} members)${ANSI.reset}`
  );
  out.push('');
  out.push(
    `${ANSI.bold}${pad('#', 4)} ${pad('Member', 20)} ${pad('Total', 10, 'right')} ${pad('Output', 9, 'right')} ${pad('Est. Cost', 10, 'right')} ${pad('Streak', 7, 'right')} ${pad('Top Platform', 16)} ${pad('Tier', 12)}${ANSI.reset}`
  );
  out.push(ANSI.dim + '─'.repeat(94) + ANSI.reset);

  for (const e of entries) {
    const medal = e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : `${e.rank}.`;
    const isMe = currentUsername && e.username === currentUsername;
    const nameStr = isMe ? `${ANSI.cyan}${ANSI.bold}${e.displayName} (you)${ANSI.reset}` : e.displayName;
    out.push(
      `${pad(medal, 4)} ${pad(nameStr, 20)} ${ANSI.bold}${pad(formatTokens(e.totalTokens), 10, 'right')}${ANSI.reset} ${pad(formatTokens(e.outputTokens + e.reasoningTokens), 9, 'right')} ${ANSI.green}${pad(formatCost(e.cost), 10, 'right')}${ANSI.reset} ${pad(e.currentStreak + 'd', 7, 'right')} ${pad(clientDisplayName(e.topClient), 16)} ${e.tier.badge} ${e.tier.level}`
    );
  }
  return out.join('\n');
}
