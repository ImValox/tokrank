import fs from 'node:fs';
import { clientDisplayName, formatCost, formatTokens } from '../shared/format.js';
import type { LeaderboardEntry } from '../shared/types.js';

export interface PodiumRenderInput {
  siteName: string;
  hostLabel: string;
  period: string;
  totals: {
    totalTokens: number;
    outputTokens: number;
    cost: number;
    messages: number;
  };
  topClient?: { displayName: string; sharePct: number };
  entries: LeaderboardEntry[];
}

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function periodLabel(period: string): string {
  if (period === 'today') return 'DERNIERES 24H';
  if (period === '7d' || period === 'week') return '7 DERNIERS JOURS';
  if (period === '30d' || period === 'month') return '30 DERNIERS JOURS';
  if (period === 'year') return 'ANNEE EN COURS';
  return 'CLASSEMENT GENERAL';
}

export function buildPodiumSvg(input: PodiumRenderInput): string {
  const W = 1200;
  const H = 675;
  const font = 'DejaVu Sans, Helvetica Neue, Arial, sans-serif';
  const mono = 'DejaVu Sans Mono, Menlo, monospace';
  const dateStr = new Date().toISOString().slice(0, 10);

  const top3 = input.entries.slice(0, 3);
  const rest = input.entries.slice(3, 6);

  // Visual podium order: Left = #2, Center = #1, Right = #3
  const slots: Array<{
    rank: number;
    entry: LeaderboardEntry | undefined;
    x: number;
    cardY: number;
    pedestalH: number;
    accent: string;
    rankBg: string;
    rankFg: string;
  }> = [
    { rank: 2, entry: top3[1], x: 56, cardY: 226, pedestalH: 76, accent: '#64748B', rankBg: '#F1F5F9', rankFg: '#334155' },
    { rank: 1, entry: top3[0], x: 422, cardY: 184, pedestalH: 118, accent: '#0071E3', rankBg: '#0F172A', rankFg: '#FFFFFF' },
    { rank: 3, entry: top3[2], x: 788, cardY: 250, pedestalH: 52, accent: '#94A3B8', rankBg: '#F1F5F9', rankFg: '#475569' },
  ];

  const colW = 356;
  const baseLineY = 516;

  const podiumBlocks = slots
    .map((s) => {
      if (!s.entry) {
        return `
        <rect x="${s.x}" y="${s.cardY}" width="${colW}" height="${baseLineY - s.cardY}" rx="16" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1.5" stroke-dasharray="6 6"/>
        <text x="${s.x + colW / 2}" y="${(s.cardY + baseLineY) / 2 + 5}" text-anchor="middle" font-family="${font}" font-size="14" font-weight="600" fill="#94A3B8">Place #${s.rank} disponible</text>`;
      }
      const e = s.entry;
      const initials = esc(e.displayName.slice(0, 2).toUpperCase());
      const cardH = baseLineY - s.cardY - s.pedestalH + 14;
      const pedY = baseLineY - s.pedestalH;
      const isFirst = s.rank === 1;

      return `
      <!-- Pedestal -->
      <rect x="${s.x}" y="${pedY}" width="${colW}" height="${s.pedestalH}" rx="14" fill="${isFirst ? '#0F172A' : '#EEF2F6'}"/>
      <text x="${s.x + 22}" y="${baseLineY - 22}" font-family="${mono}" font-size="22" font-weight="700" fill="${isFirst ? '#FFFFFF' : '#64748B'}">#${s.rank}</text>
      <text x="${s.x + colW - 22}" y="${baseLineY - 24}" text-anchor="end" font-family="${font}" font-size="13" font-weight="600" fill="${isFirst ? '#94A3B8' : '#64748B'}">${esc(e.tier.level)} · ${e.currentStreak}j streak</text>

      <!-- Member Card -->
      <rect x="${s.x}" y="${s.cardY}" width="${colW}" height="${cardH}" rx="16" fill="#FFFFFF" stroke="${isFirst ? '#CBD5E1' : '#E6E8EC'}" stroke-width="${isFirst ? 2 : 1.5}"/>
      <circle cx="${s.x + 38}" cy="${s.cardY + 38}" r="18" fill="${esc(e.avatarColor || '#0071E3')}"/>
      <text x="${s.x + 38}" y="${s.cardY + 43}" text-anchor="middle" font-family="${font}" font-size="13" font-weight="700" fill="#FFFFFF">${initials}</text>

      <text x="${s.x + 68}" y="${s.cardY + 35}" font-family="${font}" font-size="17" font-weight="700" fill="#0F172A">${esc(e.displayName.slice(0, 18))}</text>
      <text x="${s.x + 68}" y="${s.cardY + 54}" font-family="${mono}" font-size="12" fill="#64748B">@${esc(e.username.slice(0, 20))}</text>

      <rect x="${s.x + colW - 62}" y="${s.cardY + 22}" width="42" height="24" rx="12" fill="${s.rankBg}"/>
      <text x="${s.x + colW - 41}" y="${s.cardY + 38}" text-anchor="middle" font-family="${mono}" font-size="12" font-weight="700" fill="${s.rankFg}">#${s.rank}</text>

      <text x="${s.x + 22}" y="${s.cardY + 110}" font-family="${mono}" font-size="34" font-weight="700" fill="#0F172A">${esc(formatTokens(e.totalTokens))}</text>
      <text x="${s.x + 22}" y="${s.cardY + 132}" font-family="${font}" font-size="13" font-weight="600" fill="#059669">${esc(formatCost(e.cost))} est.</text>
      <text x="${s.x + colW - 22}" y="${s.cardY + 132}" text-anchor="end" font-family="${font}" font-size="12" fill="#64748B">Out ${esc(formatTokens(e.outputTokens + e.reasoningTokens))} · ${esc(clientDisplayName(e.topClient))}</text>
      `;
    })
    .join('');

  const restStrip =
    rest.length > 0
      ? rest
          .map((e, idx) => {
            const rx = 56 + idx * 366;
            return `
            <rect x="${rx}" y="540" width="356" height="58" rx="12" fill="#FFFFFF" stroke="#E6E8EC" stroke-width="1.2"/>
            <text x="${rx + 18}" y="574" font-family="${mono}" font-size="14" font-weight="700" fill="#64748B">#${e.rank}</text>
            <text x="${rx + 52}" y="566" font-family="${font}" font-size="14" font-weight="700" fill="#0F172A">${esc(e.displayName.slice(0, 16))}</text>
            <text x="${rx + 52}" y="584" font-family="${mono}" font-size="11" fill="#64748B">@${esc(e.username.slice(0, 16))}</text>
            <text x="${rx + 338}" y="566" text-anchor="end" font-family="${mono}" font-size="15" font-weight="700" fill="#0F172A">${esc(formatTokens(e.totalTokens))}</text>
            <text x="${rx + 338}" y="584" text-anchor="end" font-family="${font}" font-size="11" font-weight="600" fill="#059669">${esc(formatCost(e.cost))}</text>`;
          })
          .join('')
      : `<rect x="56" y="540" width="1088" height="58" rx="12" fill="#FFFFFF" stroke="#E6E8EC" stroke-width="1.2"/>
         <text x="600" y="574" text-anchor="middle" font-family="${font}" font-size="14" fill="#64748B">Classement complet et graphe 3D disponibles sur ${esc(input.hostLabel)}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#F3F5F9"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>

  <!-- Header -->
  <rect x="56" y="42" width="34" height="34" rx="9" fill="#0F172A"/>
  <polygon points="75,49 65,61 72,61 70,70 81,58 74,58" fill="#FFFFFF"/>
  <text x="104" y="66" font-family="${font}" font-size="22" font-weight="700" fill="#0F172A">${esc(input.siteName)}</text>
  <text x="104" y="86" font-family="${font}" font-size="13" fill="#64748B">Recapitulatif du classement IA</text>

  <rect x="924" y="44" width="220" height="32" rx="16" fill="#0F172A"/>
  <text x="1034" y="65" text-anchor="middle" font-family="${mono}" font-size="12" font-weight="700" fill="#FFFFFF">${esc(periodLabel(input.period))}</text>

  <!-- Summary KPI Bar -->
  <rect x="56" y="106" width="1088" height="56" rx="12" fill="#FFFFFF" stroke="#E6E8EC" stroke-width="1.2"/>
  <text x="80" y="139" font-family="${font}" font-size="13" fill="#64748B">Total :</text>
  <text x="130" y="139" font-family="${mono}" font-size="16" font-weight="700" fill="#0F172A">${esc(formatTokens(input.totals.totalTokens))} tok</text>

  <text x="340" y="139" font-family="${font}" font-size="13" fill="#64748B">Valeur estimee :</text>
  <text x="456" y="139" font-family="${mono}" font-size="16" font-weight="700" fill="#059669">${esc(formatCost(input.totals.cost))}</text>

  <text x="640" y="139" font-family="${font}" font-size="13" fill="#64748B">Plateforme #1 :</text>
  <text x="752" y="139" font-family="${font}" font-size="15" font-weight="700" fill="#0F172A">${esc(input.topClient ? input.topClient.displayName : 'N/A')}</text>

  <text x="1120" y="139" text-anchor="end" font-family="${mono}" font-size="13" fill="#64748B">${input.entries.length} membre${input.entries.length > 1 ? 's' : ''}</text>

  <!-- Architectural Podium -->
  ${podiumBlocks}

  <!-- Ranks 4..6 -->
  ${restStrip}

  <!-- Footer -->
  <text x="56" y="642" font-family="${mono}" font-size="12" fill="#94A3B8">${esc(input.hostLabel)}</text>
  <text x="1144" y="642" text-anchor="end" font-family="${mono}" font-size="12" fill="#94A3B8">${esc(dateStr)}</text>
</svg>`;
}

function findSystemFontFiles(): string[] {
  const candidates = [
    // Debian / Ubuntu (fonts-dejavu-core)
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
    // Alpine fallback
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/dejavu/DejaVuSansMono.ttf',
    '/usr/share/fonts/dejavu/DejaVuSansMono-Bold.ttf',
    // macOS fallback
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/Supplemental/Courier New.ttf',
    '/System/Library/Fonts/Supplemental/Courier New Bold.ttf',
  ];
  return candidates.filter((p) => fs.existsSync(p));
}

export async function renderPodiumPng(input: PodiumRenderInput): Promise<Buffer | null> {
  try {
    const { Resvg } = await import('@resvg/resvg-js');
    const svg = buildPodiumSvg(input);
    const fontFiles = findSystemFontFiles();
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: 1200 },
      font: {
        fontFiles,
        loadSystemFonts: true,
        defaultFontFamily: fontFiles.some((f) => f.includes('DejaVu')) ? 'DejaVu Sans' : 'Arial',
      },
    });
    const rendered = resvg.render();
    return Buffer.from(rendered.asPng());
  } catch {
    return null;
  }
}

export function buildDiscordEmbedPayload(input: PodiumRenderInput, hasPngAttachment: boolean) {
  const topLines = input.entries.slice(0, 5).map(
    (e) =>
      `\`#${e.rank}\` **${e.displayName}** — \`${formatTokens(e.totalTokens)}\` tok · \`${formatCost(e.cost)}\` · ${e.currentStreak}j`
  );

  const embed: Record<string, any> = {
    title: `${input.siteName} — Podium (${periodLabel(input.period)})`,
    url: input.hostLabel.startsWith('http') ? input.hostLabel : `https://${input.hostLabel}`,
    color: 0x0071e3,
    description: topLines.length > 0 ? topLines.join('\n') : 'Aucune activite enregistree sur cette periode.',
    fields: [
      { name: 'Total tokens', value: `\`${formatTokens(input.totals.totalTokens)}\``, inline: true },
      { name: 'Valeur estimee', value: `\`${formatCost(input.totals.cost)}\``, inline: true },
      {
        name: 'Plateforme #1',
        value: input.topClient ? `${input.topClient.displayName} (${input.topClient.sharePct.toFixed(0)}%)` : '—',
        inline: true,
      },
    ],
    footer: { text: input.hostLabel },
    timestamp: new Date().toISOString(),
  };

  if (hasPngAttachment) {
    embed.image = { url: 'attachment://tokrank-podium.png' };
  }

  return {
    username: input.siteName,
    embeds: [embed],
  };
}
