import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const CODEX_PARSER_VERSION = 1;

export function discoverCodexFiles(): string[] {
  const codexHome = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), '.codex');
  const sessionsDir = path.join(codexHome, 'sessions');
  if (!fs.existsSync(sessionsDir)) return [];

  const files: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) files.push(full);
    }
  };
  walk(sessionsDir);
  return files;
}

interface CodexSnapshot {
  input: number;
  output: number;
  cached: number;
  reasoning: number;
}

function readUsage(u: Record<string, any> | undefined): CodexSnapshot | null {
  if (!u || typeof u !== 'object') return null;
  const input = Math.max(0, Number(u.input_tokens ?? 0) || 0);
  const output = Math.max(0, Number(u.output_tokens ?? 0) || 0);
  const cached = Math.max(
    0,
    Number(u.cached_input_tokens ?? u.cache_read_input_tokens ?? 0) || 0
  );
  const reasoning = Math.max(0, Number(u.reasoning_output_tokens ?? 0) || 0);
  if (input === 0 && output === 0 && cached === 0 && reasoning === 0) return null;
  return { input, output, cached, reasoning };
}

export function parseCodexFile(filePath: string): UnifiedMessage[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const stat = fs.statSync(filePath);
  const fallbackTs = Math.floor(stat.mtimeMs);
  let sessionId = path.basename(filePath, '.jsonl');
  let currentModel = 'o3';
  let currentProvider = 'openai';
  let cwd: string | undefined;
  let prevTotal: CodexSnapshot | null = null;

  const messages: UnifiedMessage[] = [];
  let idx = 0;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: Record<string, any>;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const payload = entry.payload ?? entry;
    if (entry.type === 'session_meta') {
      if (typeof payload.id === 'string') sessionId = payload.id;
      if (typeof payload.cwd === 'string') cwd = payload.cwd;
      if (typeof payload.model_provider === 'string') currentProvider = payload.model_provider;
      if (typeof payload.model === 'string') currentModel = payload.model;
      continue;
    }

    if (entry.type === 'turn_context' && typeof payload.model === 'string') {
      currentModel = payload.model;
      continue;
    }

    if (payload?.model && typeof payload.model === 'string') {
      currentModel = payload.model;
    }

    if (entry.type === 'event_msg' && payload?.type === 'token_count') {
      const info = payload.info;
      if (!info) continue;

      const totalSnap = readUsage(info.total_token_usage);
      const lastSnap = readUsage(info.last_token_usage);

      let delta: CodexSnapshot | null = null;
      if (totalSnap) {
        if (prevTotal) {
          if (
            totalSnap.input >= prevTotal.input &&
            totalSnap.output >= prevTotal.output &&
            totalSnap.cached >= prevTotal.cached &&
            totalSnap.reasoning >= prevTotal.reasoning
          ) {
            delta = {
              input: totalSnap.input - prevTotal.input,
              output: totalSnap.output - prevTotal.output,
              cached: totalSnap.cached - prevTotal.cached,
              reasoning: totalSnap.reasoning - prevTotal.reasoning,
            };
          } else {
            // Regression or reset — skip stale snapshot unless genuine reset
            delta = null;
          }
        } else {
          delta = lastSnap ?? totalSnap;
        }
        prevTotal = totalSnap;
      } else if (lastSnap) {
        delta = lastSnap;
      }

      if (!delta) continue;
      if (delta.input === 0 && delta.output === 0 && delta.cached === 0 && delta.reasoning === 0) {
        continue;
      }

      const clampedCached = Math.min(delta.cached, delta.input);
      const clampedReasoning = Math.min(delta.reasoning, delta.output);

      const tsMs =
        typeof entry.timestamp === 'string'
          ? Date.parse(entry.timestamp) || fallbackTs
          : fallbackTs;

      const model = currentModel;
      const inferred = inferProviderFromModel(model);

      messages.push({
        client: 'codex',
        provider: inferred === 'unknown' ? currentProvider : inferred,
        model,
        sessionId,
        timestampMs: tsMs,
        tokens: {
          input: Math.max(0, delta.input - clampedCached),
          output: Math.max(0, delta.output - clampedReasoning),
          cacheRead: clampedCached,
          cacheWrite: 0,
          reasoning: clampedReasoning,
        },
        cost: 0,
        workspaceKey: cwd,
        workspaceLabel: cwd ? path.basename(cwd) : undefined,
        dedupKey: `codex:${sessionId}:${idx++}`,
      });
    }
  }

  return messages;
}
