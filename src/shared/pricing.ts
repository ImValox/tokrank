import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TokenBreakdown } from './types.js';

export interface ModelPricing {
  /** USD per 1M input tokens */
  inputPerM: number;
  /** USD per 1M output tokens (also applies to reasoning tokens) */
  outputPerM: number;
  /** USD per 1M cache read tokens */
  cacheReadPerM: number;
  /** USD per 1M cache write tokens */
  cacheWritePerM: number;
}

const CACHE_DIR = path.join(os.homedir(), '.tokrank');
const PRICING_CACHE_PATH = path.join(CACHE_DIR, 'pricing-cache.json');
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

/** Built-in fallback pricing (USD per 1M tokens) covering latest frontier models */
const BUILTIN_PRICING: Record<string, ModelPricing> = {
  // Anthropic Claude
  'claude-opus-4-6': { inputPerM: 5, outputPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6.25 },
  'claude-opus-4-5': { inputPerM: 5, outputPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6.25 },
  'claude-opus-4': { inputPerM: 15, outputPerM: 75, cacheReadPerM: 1.5, cacheWritePerM: 18.75 },
  'claude-sonnet-4-6': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-sonnet-4-5': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-sonnet-4': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-3-7-sonnet': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-3-5-sonnet': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWritePerM: 3.75 },
  'claude-haiku-4-5': { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 },
  'claude-3-5-haiku': { inputPerM: 0.8, outputPerM: 4, cacheReadPerM: 0.08, cacheWritePerM: 1 },

  // Google Gemini (including Antigravity Gemini 4 & 3.x tiers)
  'gemini-4-neon': { inputPerM: 2.5, outputPerM: 15, cacheReadPerM: 0.25, cacheWritePerM: 2.5 },
  'gemini-4-carbon': { inputPerM: 1.5, outputPerM: 10, cacheReadPerM: 0.15, cacheWritePerM: 1.5 },
  'gemini-4-hydrogen': { inputPerM: 0.3, outputPerM: 2.5, cacheReadPerM: 0.03, cacheWritePerM: 0.3 },
  'gemini-3.5-pro': { inputPerM: 2, outputPerM: 12, cacheReadPerM: 0.2, cacheWritePerM: 2 },
  'gemini-3.5-flash': { inputPerM: 0.3, outputPerM: 2.5, cacheReadPerM: 0.03, cacheWritePerM: 0.3 },
  'gemini-3.1-pro': { inputPerM: 2, outputPerM: 12, cacheReadPerM: 0.2, cacheWritePerM: 2 },
  'gemini-3-pro': { inputPerM: 2, outputPerM: 12, cacheReadPerM: 0.2, cacheWritePerM: 2 },
  'gemini-3-flash': { inputPerM: 0.5, outputPerM: 3, cacheReadPerM: 0.05, cacheWritePerM: 0.5 },
  'gemini-2.5-pro': { inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125, cacheWritePerM: 1.25 },
  'gemini-2.5-flash': { inputPerM: 0.3, outputPerM: 2.5, cacheReadPerM: 0.03, cacheWritePerM: 0.3 },
  'gemini-2.0-flash': { inputPerM: 0.1, outputPerM: 0.4, cacheReadPerM: 0.025, cacheWritePerM: 0.1 },

  // OpenAI GPT / o-series / Codex
  'gpt-5.4': { inputPerM: 2.5, outputPerM: 15, cacheReadPerM: 0.25, cacheWritePerM: 2.5 },
  'gpt-5.3-codex': { inputPerM: 1.75, outputPerM: 14, cacheReadPerM: 0.175, cacheWritePerM: 1.75 },
  'gpt-5.2': { inputPerM: 1.75, outputPerM: 14, cacheReadPerM: 0.175, cacheWritePerM: 1.75 },
  'gpt-5': { inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125, cacheWritePerM: 1.25 },
  'gpt-5-mini': { inputPerM: 0.25, outputPerM: 2, cacheReadPerM: 0.025, cacheWritePerM: 0.25 },
  'gpt-4.1': { inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.5, cacheWritePerM: 2 },
  'gpt-4.1-mini': { inputPerM: 0.4, outputPerM: 1.6, cacheReadPerM: 0.1, cacheWritePerM: 0.4 },
  'gpt-4o': { inputPerM: 2.5, outputPerM: 10, cacheReadPerM: 1.25, cacheWritePerM: 2.5 },
  'o3': { inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.5, cacheWritePerM: 2 },
  'o4-mini': { inputPerM: 1.1, outputPerM: 4.4, cacheReadPerM: 0.275, cacheWritePerM: 1.1 },

  // DeepSeek / Qwen / Moonshot / xAI / Mistral
  'deepseek-r1': { inputPerM: 0.55, outputPerM: 2.19, cacheReadPerM: 0.14, cacheWritePerM: 0.55 },
  'deepseek-v3': { inputPerM: 0.27, outputPerM: 1.1, cacheReadPerM: 0.07, cacheWritePerM: 0.27 },
  'qwen3-coder': { inputPerM: 0.3, outputPerM: 1.2, cacheReadPerM: 0.08, cacheWritePerM: 0.3 },
  'kimi-k2': { inputPerM: 0.6, outputPerM: 2.5, cacheReadPerM: 0.15, cacheWritePerM: 0.6 },
  'grok-3': { inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.75, cacheWritePerM: 3 },
  'devstral': { inputPerM: 0.4, outputPerM: 2, cacheReadPerM: 0.1, cacheWritePerM: 0.4 },
};

export class PricingEngine {
  private map = new Map<string, ModelPricing>();

  constructor() {
    for (const [k, v] of Object.entries(BUILTIN_PRICING)) {
      this.map.set(k.toLowerCase(), v);
    }
  }

  async init(options: { offline?: boolean; forceRefresh?: boolean } = {}): Promise<{ source: string; modelCount: number }> {
    // Try loading disk cache first
    if (!options.forceRefresh && fs.existsSync(PRICING_CACHE_PATH)) {
      try {
        const raw = JSON.parse(fs.readFileSync(PRICING_CACHE_PATH, 'utf8'));
        const ageMs = Date.now() - Number(raw.fetchedAt ?? 0);
        if (raw.prices && typeof raw.prices === 'object') {
          for (const [k, v] of Object.entries<ModelPricing>(raw.prices)) {
            this.map.set(k.toLowerCase(), v);
          }
          if (options.offline || ageMs < CACHE_TTL_MS) {
            return { source: 'cache', modelCount: this.map.size };
          }
        }
      } catch {
        // corrupt cache, fall through
      }
    }

    if (options.offline) {
      return { source: 'builtin', modelCount: this.map.size };
    }

    // Fetch live LiteLLM pricing with short timeout so CLI never hangs
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(LITELLM_URL, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as Record<string, any>;
        const extracted: Record<string, ModelPricing> = {};
        for (const [name, entry] of Object.entries(json)) {
          if (!entry || typeof entry !== 'object') continue;
          const inTok = Number(entry.input_cost_per_token ?? 0);
          const outTok = Number(entry.output_cost_per_token ?? 0);
          if (!Number.isFinite(inTok) || !Number.isFinite(outTok) || (inTok === 0 && outTok === 0)) {
            continue;
          }
          const cacheReadTok = Number(
            entry.cache_read_input_token_cost ?? inTok * 0.1
          );
          const cacheWriteTok = Number(
            entry.cache_creation_input_token_cost ?? inTok * 1.25
          );
          const p: ModelPricing = {
            inputPerM: inTok * 1_000_000,
            outputPerM: outTok * 1_000_000,
            cacheReadPerM: (Number.isFinite(cacheReadTok) ? cacheReadTok : inTok * 0.1) * 1_000_000,
            cacheWritePerM: (Number.isFinite(cacheWriteTok) ? cacheWriteTok : inTok * 1.25) * 1_000_000,
          };
          const key = name.toLowerCase();
          extracted[key] = p;
          this.map.set(key, p);
          // Also index stripped provider prefix (e.g. "anthropic/claude-..." -> "claude-...")
          if (key.includes('/')) {
            const bare = key.split('/').pop()!;
            if (!this.map.has(bare)) this.map.set(bare, p);
          }
        }
        try {
          fs.mkdirSync(CACHE_DIR, { recursive: true });
          fs.writeFileSync(
            PRICING_CACHE_PATH,
            JSON.stringify({ fetchedAt: Date.now(), prices: extracted }),
            'utf8'
          );
        } catch {
          // ignore disk write error
        }
        return { source: 'litellm', modelCount: this.map.size };
      }
    } catch {
      // network unavailable; use builtin + whatever cache loaded
    }

    return { source: 'builtin', modelCount: this.map.size };
  }

  lookup(model: string): ModelPricing | null {
    if (!model) return null;
    const raw = model.toLowerCase().trim();
    const cleaned = raw
      .replace(/^(anthropic|openai|google|vertex_ai|bedrock|openrouter)\//, '')
      .replace(/-\d{8}$/, '') // strip YYYYMMDD date suffix
      .replace(/@.*$/, '');

    // Direct match
    const direct = this.map.get(raw) ?? this.map.get(cleaned);
    if (direct) return direct;

    // Fuzzy prefix/substring match against normalized model families
    const normalized = cleaned.replace(/[._]/g, '-');
    for (const [k, v] of this.map.entries()) {
      const kn = k.replace(/[._]/g, '-');
      if (normalized === kn || normalized.startsWith(kn + '-') || kn.startsWith(normalized + '-')) {
        return v;
      }
    }

    // Family fallbacks for Antigravity / newest models
    if (normalized.includes('neon')) return BUILTIN_PRICING['gemini-4-neon'];
    if (normalized.includes('carbon')) return BUILTIN_PRICING['gemini-4-carbon'];
    if (normalized.includes('hydrogen')) return BUILTIN_PRICING['gemini-4-hydrogen'];
    if (normalized.includes('opus')) return BUILTIN_PRICING['claude-opus-4-6'];
    if (normalized.includes('sonnet')) return BUILTIN_PRICING['claude-sonnet-4-6'];
    if (normalized.includes('haiku')) return BUILTIN_PRICING['claude-haiku-4-5'];
    if (normalized.includes('gemini') && normalized.includes('flash')) return BUILTIN_PRICING['gemini-3-flash'];
    if (normalized.includes('gemini') && normalized.includes('pro')) return BUILTIN_PRICING['gemini-3.1-pro'];
    if (normalized.includes('gpt-5')) return BUILTIN_PRICING['gpt-5'];
    if (normalized.includes('gpt-4')) return BUILTIN_PRICING['gpt-4.1'];
    if (normalized.includes('deepseek')) return BUILTIN_PRICING['deepseek-v3'];
    if (normalized.includes('qwen')) return BUILTIN_PRICING['qwen3-coder'];
    if (normalized.includes('kimi')) return BUILTIN_PRICING['kimi-k2'];

    return null;
  }

  computeCost(model: string, tokens: TokenBreakdown, existingCost = 0): number {
    if (existingCost > 0 && Number.isFinite(existingCost)) return existingCost;
    const p = this.lookup(model);
    if (!p) return 0;
    return (
      (tokens.input * p.inputPerM +
        (tokens.output + tokens.reasoning) * p.outputPerM +
        tokens.cacheRead * p.cacheReadPerM +
        tokens.cacheWrite * p.cacheWritePerM) /
      1_000_000
    );
  }
}
