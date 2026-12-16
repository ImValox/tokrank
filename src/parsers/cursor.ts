import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const EXTRAS_PARSER_VERSION = 1;

/**
 * Discovers Cline, Roo Code, Cursor CSV exports, and custom JSON imports
 * stored in `~/.tokrank/imports/`.
 */
export function discoverExtraFiles(): Array<{ path: string; kind: 'cline' | 'roocode' | 'cursor-csv' | 'custom-json' }> {
  const home = os.homedir();
  const found: Array<{ path: string; kind: 'cline' | 'roocode' | 'cursor-csv' | 'custom-json' }> = [];

  // 1. VS Code globalStorage for Cline & Roo Code
  const vscodeBases = [
    path.join(home, 'Library', 'Application Support', 'Code', 'User', 'globalStorage'),
    path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage'),
    path.join(home, '.config', 'Code', 'User', 'globalStorage'),
    path.join(home, '.config', 'Cursor', 'User', 'globalStorage'),
  ];

  const extensionDirs: Array<{ id: string; kind: 'cline' | 'roocode' }> = [
    { id: 'saoudrizwan.claude-dev', kind: 'cline' },
    { id: 'rooveterinaryinc.roo-cline', kind: 'roocode' },
  ];

  for (const base of vscodeBases) {
    for (const ext of extensionDirs) {
      const tasksDir = path.join(base, ext.id, 'tasks');
      if (!fs.existsSync(tasksDir)) continue;
      try {
        for (const task of fs.readdirSync(tasksDir, { withFileTypes: true })) {
          if (!task.isDirectory()) continue;
          const uiMsgs = path.join(tasksDir, task.name, 'ui_messages.json');
          if (fs.existsSync(uiMsgs)) {
            found.push({ path: uiMsgs, kind: ext.kind });
          }
        }
      } catch {
        // ignore
      }
    }
  }

  // 2. Cursor usage CSV / custom JSON imports under ~/.tokrank/imports
  const importsDir = path.join(home, '.tokrank', 'imports');
  if (fs.existsSync(importsDir)) {
    try {
      for (const e of fs.readdirSync(importsDir, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const full = path.join(importsDir, e.name);
        if (e.name.endsWith('.csv')) found.push({ path: full, kind: 'cursor-csv' });
        else if (e.name.endsWith('.json')) found.push({ path: full, kind: 'custom-json' });
      }
    } catch {
      // ignore
    }
  }

  return found;
}

export function parseClineOrRooFile(filePath: string, client: 'cline' | 'roocode'): UnifiedMessage[] {
  try {
    const arr = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(arr)) return [];
    const sessionId = path.basename(path.dirname(filePath));
    const messages: UnifiedMessage[] = [];
    let idx = 0;

    for (const item of arr) {
      if (item?.say !== 'api_req_started' || typeof item.text !== 'string') continue;
      let meta: Record<string, any>;
      try {
        meta = JSON.parse(item.text);
      } catch {
        continue;
      }
      const input = Number(meta.tokensIn ?? 0) || 0;
      const output = Number(meta.tokensOut ?? 0) || 0;
      const cacheRead = Number(meta.cacheReads ?? 0) || 0;
      const cacheWrite = Number(meta.cacheWrites ?? 0) || 0;
      if (input + output + cacheRead + cacheWrite === 0) continue;

      const model = String(meta.model || meta.apiProtocol || `${client}-model`);
      messages.push({
        client,
        provider: inferProviderFromModel(model),
        model,
        sessionId,
        timestampMs: Number(item.ts) || Math.floor(fs.statSync(filePath).mtimeMs),
        tokens: { input, output, cacheRead, cacheWrite, reasoning: 0 },
        cost: Number(meta.cost ?? 0) || 0,
        dedupKey: `${client}:${sessionId}:${idx++}`,
      });
    }
    return messages;
  } catch {
    return [];
  }
}

/** Parses Cursor dashboard usage CSV exports (`Date,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost`) */
export function parseCursorCsvFile(filePath: string): UnifiedMessage[] {
  try {
    const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, '').toLowerCase());
    const idxOf = (...names: string[]) => headers.findIndex((h) => names.some((n) => h.includes(n)));

    const iDate = idxOf('date', 'time');
    const iModel = idxOf('model');
    const iInputWCache = idxOf('w/ cache write');
    const iInputNoCache = idxOf('w/o cache write', 'input');
    const iCacheRead = idxOf('cache read');
    const iOutput = idxOf('output');
    const iCost = idxOf('cost');

    const messages: UnifiedMessage[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const tsMs = iDate >= 0 ? Date.parse(cols[iDate]) || Date.now() : Date.now();
      const model = (iModel >= 0 && cols[iModel]) || 'cursor-auto';
      const input = Math.max(0, Number(cols[iInputNoCache] ?? 0) || 0);
      const cacheWrite = Math.max(0, iInputWCache >= 0 ? (Number(cols[iInputWCache] ?? 0) || 0) : 0);
      const cacheRead = Math.max(0, iCacheRead >= 0 ? (Number(cols[iCacheRead] ?? 0) || 0) : 0);
      const output = Math.max(0, iOutput >= 0 ? (Number(cols[iOutput] ?? 0) || 0) : 0);
      const cost = iCost >= 0 ? Number((cols[iCost] || '0').replace(/[^0-9.]/g, '')) || 0 : 0;

      if (input + output + cacheRead + cacheWrite === 0) continue;
      messages.push({
        client: 'cursor',
        provider: inferProviderFromModel(model),
        model,
        sessionId: `cursor-csv:${path.basename(filePath)}`,
        timestampMs: tsMs,
        tokens: { input, output, cacheRead, cacheWrite, reasoning: 0 },
        cost,
        dedupKey: `cursor:${path.basename(filePath)}:${i}`,
      });
    }
    return messages;
  } catch {
    return [];
  }
}

/** Parses custom JSON imports (array of UnifiedMessage-like records or API usage exports) */
export function parseCustomJsonFile(filePath: string): UnifiedMessage[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.messages) ? raw.messages : [];
    const messages: UnifiedMessage[] = [];
    let idx = 0;

    for (const item of list) {
      const input = Number(item.input ?? item.tokens?.input ?? 0) || 0;
      const output = Number(item.output ?? item.tokens?.output ?? 0) || 0;
      const cacheRead = Number(item.cacheRead ?? item.tokens?.cacheRead ?? 0) || 0;
      const cacheWrite = Number(item.cacheWrite ?? item.tokens?.cacheWrite ?? 0) || 0;
      const reasoning = Number(item.reasoning ?? item.tokens?.reasoning ?? 0) || 0;
      if (input + output + cacheRead + cacheWrite + reasoning === 0) continue;

      const model = String(item.model || 'custom-model');
      const client = String(item.client || 'custom');
      const tsMs =
        typeof item.timestampMs === 'number'
          ? item.timestampMs
          : typeof item.timestamp === 'string'
            ? Date.parse(item.timestamp) || Date.now()
            : typeof item.date === 'string'
              ? Date.parse(item.date) || Date.now()
              : Date.now();

      messages.push({
        client,
        provider: String(item.provider || inferProviderFromModel(model)),
        model,
        sessionId: String(item.sessionId || `import:${path.basename(filePath)}`),
        timestampMs: tsMs,
        tokens: { input, output, cacheRead, cacheWrite, reasoning },
        cost: Number(item.cost ?? 0) || 0,
        workspaceLabel: item.workspaceLabel ? String(item.workspaceLabel) : undefined,
        dedupKey: item.dedupKey ? String(item.dedupKey) : `import:${path.basename(filePath)}:${idx++}`,
      });
    }
    return messages;
  } catch {
    return [];
  }
}
