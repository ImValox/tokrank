import type { KardashevTier, TokenBreakdown } from './types.js';

export const CLIENT_DISPLAY_NAMES: Record<string, string> = {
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

export const CLIENT_COLORS: Record<string, string> = {
  antigravity: '#38bdf8',
  'antigravity-cli': '#0ea5e9',
  claude: '#f97316',
  codex: '#10b981',
  opencode: '#a855f7',
  gemini: '#3b82f6',
  copilot: '#6366f1',
  cursor: '#ec4899',
  cline: '#14b8a6',
  roocode: '#eab308',
  custom: '#94a3b8',
};

export function clientDisplayName(client: string): string {
  return CLIENT_DISPLAY_NAMES[client] ?? client;
}

export function totalTokensOf(t: TokenBreakdown): number {
  return (
    Math.max(0, t.input) +
    Math.max(0, t.output) +
    Math.max(0, t.cacheRead) +
    Math.max(0, t.cacheWrite) +
    Math.max(0, t.reasoning)
  );
}

export function emptyBreakdown(): TokenBreakdown {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}

export function addBreakdown(target: TokenBreakdown, src: TokenBreakdown): void {
  target.input += src.input;
  target.output += src.output;
  target.cacheRead += src.cacheRead;
  target.cacheWrite += src.cacheWrite;
  target.reasoning += src.reasoning;
}

export function formatTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

export function formatNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd >= 1000) return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `$${usd.toFixed(2)}`;
}

export function formatPct(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0.0%';
  return `${(ratio * 100).toFixed(1)}%`;
}

export function toLocalDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalMonthKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function computeKardashevTier(totalTokens: number): KardashevTier {
  const tiers: Array<{ min: number; level: string; name: string; badge: string }> = [
    { min: 0, level: 'Type 0', name: 'Spark', badge: '⚡' },
    { min: 1_000_000, level: 'Type 0.5', name: 'Prompter', badge: '🔥' },
    { min: 10_000_000, level: 'Type I', name: 'Planetary Builder', badge: '🌍' },
    { min: 100_000_000, level: 'Type II', name: 'Stellar Engineer', badge: '☀️' },
    { min: 1_000_000_000, level: 'Type III', name: 'Galactic Architect', badge: '🌌' },
    { min: 10_000_000_000, level: 'Type IV', name: 'Universal Singularity', badge: '🪐' },
  ];

  let idx = 0;
  for (let i = tiers.length - 1; i >= 0; i--) {
    if (totalTokens >= tiers[i].min) {
      idx = i;
      break;
    }
  }
  const current = tiers[idx];
  const next = tiers[idx + 1] ?? null;
  const progressPct = next
    ? Math.min(100, Math.max(0, ((totalTokens - current.min) / (next.min - current.min)) * 100))
    : 100;

  return {
    level: current.level,
    name: current.name,
    badge: current.badge,
    nextThreshold: next ? next.min : null,
    progressPct,
  };
}

export function inferProviderFromModel(model: string): string {
  const m = model.toLowerCase();
  if (m.includes('claude') || m.includes('sonnet') || m.includes('opus') || m.includes('haiku')) return 'anthropic';
  if (m.includes('gemini') || m.includes('gemma') || m.includes('neon') || m.includes('carbon') || m.includes('hydrogen')) return 'google';
  if (m.includes('gpt') || /^o[134](-|$)/.test(m) || m.includes('codex')) return 'openai';
  if (m.includes('deepseek')) return 'deepseek';
  if (m.includes('qwen')) return 'qwen';
  if (m.includes('kimi') || m.includes('moonshot')) return 'moonshot';
  if (m.includes('grok')) return 'xai';
  if (m.includes('mistral') || m.includes('devstral') || m.includes('codestral')) return 'mistral';
  if (m.includes('llama')) return 'meta';
  if (m.includes('minimax')) return 'minimax';
  return 'unknown';
}
