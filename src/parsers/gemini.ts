import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const GEMINI_PARSER_VERSION = 1;

export function discoverGeminiFiles(): string[] {
  const base = path.join(os.homedir(), '.gemini', 'tmp');
  if (!fs.existsSync(base)) return [];
  const files: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (
        e.isFile() &&
        (e.name.endsWith('.json') || e.name.endsWith('.jsonl')) &&
        (dir.endsWith(`${path.sep}chats`) || e.name.startsWith('session-'))
      ) {
        files.push(full);
      }
    }
  };
  walk(base, 0);
  return files;
}

function readProjectRootLabel(filePath: string): { key?: string; label?: string } {
  const chatsDir = path.dirname(filePath);
  const projectDir = path.basename(chatsDir) === 'chats' ? path.dirname(chatsDir) : chatsDir;
  const rootMarker = path.join(projectDir, '.project_root');
  try {
    if (fs.existsSync(rootMarker)) {
      const p = fs.readFileSync(rootMarker, 'utf8').trim();
      if (p) return { key: p, label: path.basename(p) };
    }
  } catch {
    // ignore
  }
  return { key: path.basename(projectDir), label: path.basename(projectDir) };
}

function extractGeminiTokens(tok: Record<string, any>) {
  const input =
    Number(tok.input ?? tok.prompt ?? tok.input_tokens ?? tok.prompt_tokens ?? tok.promptTokenCount ?? 0) || 0;
  const output =
    Number(tok.output ?? tok.candidates ?? tok.output_tokens ?? tok.completion_tokens ?? tok.candidatesTokenCount ?? 0) ||
    0;
  const cacheRead =
    Number(tok.cached ?? tok.cached_tokens ?? tok.cachedContentTokenCount ?? 0) || 0;
  const reasoning =
    Number(tok.thoughts ?? tok.reasoning ?? tok.thoughts_tokens ?? tok.thoughtsTokenCount ?? 0) || 0;
  const tool = Number(tok.tool ?? tok.tool_tokens ?? 0) || 0;
  return {
    input: Math.max(0, input - cacheRead > 0 && tok.promptTokenCount ? input - cacheRead : input),
    output: output + tool,
    cacheRead,
    cacheWrite: 0,
    reasoning,
  };
}

export function parseGeminiFile(filePath: string): UnifiedMessage[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const stat = fs.statSync(filePath);
  const fallbackTs = Math.floor(stat.mtimeMs);
  const ws = readProjectRootLabel(filePath);
  const messages: UnifiedMessage[] = [];

  if (filePath.endsWith('.json')) {
    try {
      const session = JSON.parse(content);
      const sessionId = session.sessionId ?? path.basename(filePath, '.json');
      const list = Array.isArray(session.messages) ? session.messages : [];
      for (const m of list) {
        if (!m?.tokens || typeof m.tokens !== 'object') continue;
        const tokens = extractGeminiTokens(m.tokens);
        if (tokens.input + tokens.output + tokens.cacheRead + tokens.reasoning === 0) continue;
        const model = String(m.model || 'gemini-2.5-pro');
        const tsMs = typeof m.timestamp === 'string' ? Date.parse(m.timestamp) || fallbackTs : fallbackTs;
        messages.push({
          client: 'gemini',
          provider: inferProviderFromModel(model) || 'google',
          model,
          sessionId,
          timestampMs: tsMs,
          tokens,
          cost: 0,
          workspaceKey: ws.key,
          workspaceLabel: ws.label,
          dedupKey: m.id ? `gem:${sessionId}:${m.id}` : undefined,
        });
      }
    } catch {
      return [];
    }
    return messages;
  }

  // JSONL format
  let sessionId = path.basename(filePath, '.jsonl');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, any>;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (obj.sessionId || obj.session_id) {
      sessionId = String(obj.sessionId ?? obj.session_id);
    }
    const tok = obj.tokens ?? obj.usage ?? obj.usageMetadata;
    if (!tok || typeof tok !== 'object') continue;
    const tokens = extractGeminiTokens(tok);
    if (tokens.input + tokens.output + tokens.cacheRead + tokens.reasoning === 0) continue;
    const model = String(obj.model || obj.modelVersion || 'gemini-2.5-pro');
    const tsMs =
      typeof obj.timestamp === 'string'
        ? Date.parse(obj.timestamp) || fallbackTs
        : typeof obj.timestamp === 'number'
          ? obj.timestamp
          : fallbackTs;
    messages.push({
      client: 'gemini',
      provider: inferProviderFromModel(model) || 'google',
      model,
      sessionId,
      timestampMs: tsMs,
      tokens,
      cost: 0,
      workspaceKey: ws.key,
      workspaceLabel: ws.label,
      dedupKey: obj.id ? `gem:${sessionId}:${obj.id}` : undefined,
    });
  }

  return messages;
}
