import fs from 'node:fs';
import {
  clientDisplayName,
  formatCost,
  formatNumber,
  formatPct,
  formatTokens,
} from '../shared/format.js';
import type { AggregatedReport } from '../shared/types.js';
import { ANSI, renderBar, renderContributionHeatmap } from './light.js';

export function renderTerminalWrapped(report: AggregatedReport, year?: number): string {
  const label = year ? `${year}` : 'All-Time';
  const t = report.totals;
  const s = report.streaks;
  const topClient = report.clients[0];
  const topModel = report.models[0];

  const lines: string[] = [];
  lines.push(`${ANSI.magenta}${ANSI.bold}╔══════════════════════════════════════════════════════════════════════╗${ANSI.reset}`);
  lines.push(`${ANSI.magenta}${ANSI.bold}║${ANSI.reset}  ${ANSI.bold}${ANSI.white}✨ TOKRANK WRAPPED · ${label.padEnd(46)}${ANSI.reset} ${ANSI.magenta}${ANSI.bold}║${ANSI.reset}`);
  lines.push(`${ANSI.magenta}${ANSI.bold}╚══════════════════════════════════════════════════════════════════════╝${ANSI.reset}`);
  lines.push('');
  lines.push(`  ${ANSI.bold}Total Tokens:${ANSI.reset}      ${ANSI.cyan}${ANSI.bold}${formatTokens(t.totalTokens)}${ANSI.reset}  (${formatNumber(t.totalTokens)})`);
  lines.push(`  ${ANSI.bold}Estimated Value:${ANSI.reset}   ${ANSI.green}${ANSI.bold}${formatCost(t.cost)}${ANSI.reset}`);
  lines.push(`  ${ANSI.bold}Kardashev Tier:${ANSI.reset}    ${ANSI.yellow}${ANSI.bold}${report.tier.badge} ${report.tier.level} — ${report.tier.name}${ANSI.reset}`);
  lines.push(`  ${ANSI.bold}Activity:${ANSI.reset}          ${formatNumber(t.messages)} turns across ${formatNumber(t.sessions)} sessions · ${s.activeDays} active days`);
  lines.push(`  ${ANSI.bold}Streaks:${ANSI.reset}           🔥 ${s.currentStreak}d current  ·  🏆 ${s.longestStreak}d longest`);
  lines.push(`  ${ANSI.bold}Cache Efficiency:${ANSI.reset}  ${formatPct(s.cacheHitRatio)} cache hit rate`);
  if (s.peakDay) {
    lines.push(`  ${ANSI.bold}Peak Day:${ANSI.reset}          ${s.peakDay.date} — ${formatTokens(s.peakDay.totalTokens)} (${formatCost(s.peakDay.cost)})`);
  }
  if (s.peakHour) {
    lines.push(`  ${ANSI.bold}Peak Hour:${ANSI.reset}         ${String(s.peakHour.hour).padStart(2, '0')}:00 — ${formatTokens(s.peakHour.totalTokens)}`);
  }
  if (topClient) {
    lines.push(`  ${ANSI.bold}Top Platform:${ANSI.reset}      ${topClient.displayName} (${topClient.sharePct.toFixed(1)}% · ${formatTokens(topClient.totalTokens)})`);
  }
  if (topModel) {
    lines.push(`  ${ANSI.bold}Top Model:${ANSI.reset}         ${topModel.model} (${topModel.sharePct.toFixed(1)}% · ${formatTokens(topModel.totalTokens)})`);
  }
  lines.push('');
  lines.push(`  ${ANSI.bold}Platform Breakdown${ANSI.reset}`);
  for (const c of report.clients.slice(0, 6)) {
    lines.push(
      `    ${c.displayName.padEnd(18)} ${renderBar(c.sharePct / 100, 22, ANSI.cyan)} ${formatTokens(c.totalTokens).padStart(8)} (${c.sharePct.toFixed(1)}%)`
    );
  }
  lines.push('');
  lines.push(...renderContributionHeatmap(report, 'amethyst', 26).map((l) => `  ${l}`));
  lines.push('');
  return lines.join('\n');
}

export function writeWrappedHtml(report: AggregatedReport, outPath: string, username = 'You', year?: number): void {
  const title = `TokRank Wrapped ${year ?? 'All-Time'}`;
  const t = report.totals;
  const s = report.streaks;
  const topClients = report.clients.slice(0, 6);
  const topModels = report.models.slice(0, 6);

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title} — ${username}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    background: radial-gradient(circle at 20% 0%, #1e1b4b, #09090b 65%);
    color: #f4f4f5; min-height: 100vh; display: flex; flex-direction: column;
    align-items: center; justify-content: center; padding: 32px 16px;
  }
  .card {
    width: 100%; max-width: 780px; border-radius: 24px; padding: 36px;
    background: linear-gradient(155deg, rgba(24,24,27,0.96), rgba(15,23,42,0.96));
    border: 1px solid rgba(148,163,184,0.2); box-shadow: 0 25px 70px rgba(0,0,0,0.6);
  }
  .header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 28px; }
  .brand { font-size: 14px; font-weight: 700; letter-spacing: 0.14em; color: #38bdf8; text-transform: uppercase; }
  .tier { padding: 6px 14px; border-radius: 999px; background: rgba(250,204,21,0.14); border: 1px solid rgba(250,204,21,0.35); color: #fde047; font-weight: 700; font-size: 13px; }
  .hero { font-size: 56px; font-weight: 900; letter-spacing: -0.03em; background: linear-gradient(90deg, #38bdf8, #a78bfa, #f472b6); -webkit-background-clip: text; color: transparent; line-height: 1.05; }
  .sub { color: #a1a1aa; margin-top: 8px; font-size: 15px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 28px 0; }
  .stat { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 14px; padding: 14px; }
  .stat .k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; }
  .stat .v { font-size: 22px; font-weight: 800; margin-top: 6px; color: #f8fafc; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 12px; }
  .panel { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.07); border-radius: 16px; padding: 18px; }
  .panel h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.1em; color: #94a3b8; margin-bottom: 12px; }
  .row { margin-bottom: 10px; }
  .row-top { display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px; }
  .bar-bg { height: 7px; border-radius: 99px; background: rgba(255,255,255,0.07); overflow: hidden; }
  .bar-fg { height: 100%; border-radius: 99px; background: linear-gradient(90deg, #38bdf8, #a855f7); }
  .footer { margin-top: 24px; display: flex; justify-content: space-between; font-size: 12px; color: #71717a; }
  @media (max-width: 640px) { .grid { grid-template-columns: repeat(2,1fr); } .cols { grid-template-columns: 1fr; } .hero { font-size: 40px; } }
</style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="brand">⚡ ${title} · @${username}</div>
      <div class="tier">${report.tier.badge} ${report.tier.level} · ${report.tier.name}</div>
    </div>
    <div class="hero">${formatTokens(t.totalTokens)} tokens</div>
    <div class="sub">Est. API value ${formatCost(t.cost)} · ${formatNumber(t.messages)} turns across ${formatNumber(t.sessions)} sessions · ${s.activeDays} active days</div>

    <div class="grid">
      <div class="stat"><div class="k">Output + Think</div><div class="v">${formatTokens(t.output + t.reasoning)}</div></div>
      <div class="stat"><div class="k">Cache Hit</div><div class="v">${formatPct(s.cacheHitRatio)}</div></div>
      <div class="stat"><div class="k">Best Streak</div><div class="v">🔥 ${s.longestStreak}d</div></div>
      <div class="stat"><div class="k">Peak Day</div><div class="v">${s.peakDay ? formatTokens(s.peakDay.totalTokens) : '-'}</div></div>
    </div>

    <div class="cols">
      <div class="panel">
        <h3>Platforms</h3>
        ${topClients
          .map(
            (c) => `<div class="row">
          <div class="row-top"><span>${clientDisplayName(c.client)}</span><span>${formatTokens(c.totalTokens)} (${c.sharePct.toFixed(1)}%)</span></div>
          <div class="bar-bg"><div class="bar-fg" style="width:${Math.max(2, c.sharePct).toFixed(1)}%"></div></div>
        </div>`
          )
          .join('')}
      </div>
      <div class="panel">
        <h3>Top Models</h3>
        ${topModels
          .map(
            (m) => `<div class="row">
          <div class="row-top"><span>${m.model}</span><span>${formatTokens(m.totalTokens)} (${formatCost(m.cost)})</span></div>
          <div class="bar-bg"><div class="bar-fg" style="width:${Math.max(2, m.sharePct).toFixed(1)}%"></div></div>
        </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="footer">
      <span>Generated by TokRank (Private Self-Hosted Edition)</span>
      <span>${new Date().toISOString().slice(0, 10)}</span>
    </div>
  </div>
</body>
</html>`;

  fs.writeFileSync(outPath, html, 'utf8');
}
