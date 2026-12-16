import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';
import {
  decodeProtoTimestampMs,
  getProtoMessage,
  getProtoString,
  getProtoVarint,
} from './protobuf.js';

export const ANTIGRAVITY_PARSER_VERSION = 1;

const DISPLAY_LABEL_FALLBACK: Record<string, string> = {
  'Gemini 3.5 Flash (Low)': 'gemini-3.5-flash-low',
  'Gemini 3.5 Flash (Medium)': 'gemini-3.5-flash-medium',
  'Gemini 3.5 Flash (High)': 'gemini-3.5-flash-high',
  'Gemini 4 Neon (Low)': 'gemini-4-neon',
  'Gemini 4 Neon (Medium)': 'gemini-4-neon',
  'Gemini 4 Neon (High)': 'gemini-4-neon',
  'Gemini 4 Neon (Extra)': 'gemini-4-neon',
  'Gemini 4 Carbon (Low)': 'gemini-4-carbon',
  'Gemini 4 Carbon (Medium)': 'gemini-4-carbon',
  'Gemini 4 Carbon (High)': 'gemini-4-carbon',
  'Gemini 4 Hydrogen': 'gemini-4-hydrogen',
};

function isRoutingLabel(model: string): boolean {
  const m = model.toLowerCase();
  return m.includes('router') || m.includes('orchestrator-route') || m === 'default';
}

function fileUriToLabel(uri: string): { key: string; label: string } | undefined {
  let clean = uri.trim();
  if (clean.startsWith('file://')) {
    try {
      clean = decodeURIComponent(clean.replace(/^file:\/\//, ''));
    } catch {
      clean = clean.replace(/^file:\/\//, '');
    }
  }
  clean = clean.replace(/\/+$/, '');
  if (!clean) return undefined;
  const label = path.basename(clean) || clean;
  return { key: clean, label };
}

export function discoverAntigravityFiles(): Array<{ path: string; client: 'antigravity' | 'antigravity-cli' }> {
  const home = os.homedir();
  const candidates: Array<{ dir: string; client: 'antigravity' | 'antigravity-cli' }> = [
    { dir: path.join(home, '.gemini', 'antigravity', 'conversations'), client: 'antigravity' },
    { dir: path.join(home, '.gemini', 'antigravity-cli', 'conversations'), client: 'antigravity-cli' },
  ];

  const found: Array<{ path: string; client: 'antigravity' | 'antigravity-cli' }> = [];
  for (const { dir, client } of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.db')) {
          found.push({ path: path.join(dir, entry.name), client });
        }
      }
    } catch {
      // ignore unreadable directories
    }
  }
  return found;
}

export function parseAntigravityDb(
  filePath: string,
  client: 'antigravity' | 'antigravity-cli'
): UnifiedMessage[] {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
    // Quick check that gen_metadata exists
    const tableRow = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='gen_metadata'")
      .get() as { name?: string } | undefined;
    if (!tableRow?.name) return [];

    const sessionId = path.basename(filePath, '.db');
    const stat = fs.statSync(filePath);
    const fileMtimeMs = Math.floor(stat.mtimeMs);

    // 1. Read trajectory metadata (created_at & workspace)
    let sessionCreatedMs: number | undefined;
    let workspaceKey: string | undefined;
    let workspaceLabel: string | undefined;
    try {
      const metaRow = db
        .prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1')
        .get() as { data?: Uint8Array } | undefined;
      if (metaRow?.data) {
        const tsBlob = getProtoMessage(metaRow.data, 2);
        if (tsBlob) sessionCreatedMs = decodeProtoTimestampMs(tsBlob);
        const wsFolder = getProtoMessage(metaRow.data, 1);
        const wsUri = wsFolder ? getProtoString(wsFolder, 1) : undefined;
        if (wsUri) {
          const parsed = fileUriToLabel(wsUri);
          if (parsed) {
            workspaceKey = parsed.key;
            workspaceLabel = parsed.label;
          }
        }
      }
    } catch {
      // optional table
    }

    const fallbackTsMs = sessionCreatedMs ?? fileMtimeMs;

    // 2. Read per-step timestamps from `steps` table (modern agy 1.1.18+)
    const tsByResponseId = new Map<string, number>();
    const tsByGenIdx = new Map<number, number>();
    try {
      const stepRows = db
        .prepare('SELECT metadata FROM steps WHERE step_type = 15 AND metadata IS NOT NULL')
        .all() as Array<{ metadata?: Uint8Array }>;
      for (const row of stepRows) {
        if (!row.metadata) continue;
        const tsBlob = getProtoMessage(row.metadata, 1);
        const tsMs = tsBlob ? decodeProtoTimestampMs(tsBlob) : undefined;
        if (!tsMs) continue;

        const f9 = getProtoMessage(row.metadata, 9);
        const respId = f9 ? getProtoString(f9, 11) : undefined;
        if (respId) tsByResponseId.set(respId, tsMs);

        const f20 = getProtoMessage(row.metadata, 20);
        const genIdx = f20 ? getProtoVarint(f20, 3) : undefined;
        if (genIdx !== undefined) tsByGenIdx.set(genIdx, tsMs);
      }
    } catch {
      // optional table
    }

    // 3. Read all gen_metadata rows
    const genRows = db
      .prepare('SELECT idx, data FROM gen_metadata ORDER BY idx')
      .all() as Array<{ idx: number | null; data: Uint8Array }>;

    // Build session-wide model recovery map (#21 display label -> #19 machine model id)
    const displayToModel = new Map<string, string>();
    const distinctModels = new Set<string>();
    for (const row of genRows) {
      if (!row.data) continue;
      const chatModel = getProtoMessage(row.data, 1);
      if (!chatModel) continue;
      const modelId = getProtoString(chatModel, 19);
      const displayLabel = getProtoString(chatModel, 21);
      if (modelId && !isRoutingLabel(modelId)) {
        distinctModels.add(modelId);
        if (displayLabel && !displayToModel.has(displayLabel)) {
          displayToModel.set(displayLabel, modelId);
        }
      }
    }
    const soleModel = distinctModels.size === 1 ? [...distinctModels][0] : undefined;

    const messages: UnifiedMessage[] = [];
    const seenResponseIds = new Set<string>();

    for (const row of genRows) {
      if (!row.data) continue;
      const chatModel = getProtoMessage(row.data, 1);
      if (!chatModel) continue;
      const usage = getProtoMessage(chatModel, 4);
      if (!usage) continue;

      const input = getProtoVarint(usage, 2) ?? 0;
      const totalOutput = getProtoVarint(usage, 3) ?? 0;
      const cacheWrite = getProtoVarint(usage, 4) ?? 0;
      const cacheRead = getProtoVarint(usage, 5) ?? 0;
      const reasoning = getProtoVarint(usage, 9) ?? 0;
      const respOut = getProtoVarint(usage, 10) ?? 0;
      const output = respOut > 0 ? respOut : Math.max(0, totalOutput - reasoning);

      if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) {
        continue;
      }

      const responseId = getProtoString(usage, 11);
      if (responseId) {
        if (seenResponseIds.has(responseId)) continue;
        seenResponseIds.add(responseId);
      }

      // Timestamp resolution
      let tsMs: number | undefined;
      const f9 = getProtoMessage(chatModel, 9);
      if (f9) {
        const f9f4 = getProtoMessage(f9, 4);
        if (f9f4) tsMs = decodeProtoTimestampMs(f9f4);
      }
      if (!tsMs && responseId) tsMs = tsByResponseId.get(responseId);
      if (!tsMs && row.idx !== null) tsMs = tsByGenIdx.get(row.idx);
      const finalTs = tsMs ?? fallbackTsMs;

      // Model resolution
      const rawModel = getProtoString(chatModel, 19);
      const displayLabel = getProtoString(chatModel, 21);
      let model =
        (rawModel && !isRoutingLabel(rawModel) ? rawModel : undefined) ??
        (displayLabel ? displayToModel.get(displayLabel) : undefined) ??
        (displayLabel ? DISPLAY_LABEL_FALLBACK[displayLabel] : undefined) ??
        soleModel ??
        displayLabel ??
        rawModel ??
        'antigravity-unknown';

      // Clean up placeholder / display model labels
      model = normalizeAntigravityModel(model, displayLabel);
      const provider = inferProviderFromModel(model);

      messages.push({
        client,
        provider: provider === 'unknown' ? 'google' : provider,
        model,
        sessionId,
        timestampMs: finalTs,
        tokens: { input, output, cacheRead, cacheWrite, reasoning },
        cost: 0,
        workspaceKey,
        workspaceLabel,
        dedupKey: responseId ? `ag:${responseId}` : undefined,
      });
    }

    return messages;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function normalizeAntigravityModel(model: string, displayLabel?: string): string {
  const m = model.trim();
  const dl = displayLabel?.toLowerCase() ?? '';
  if (m.startsWith('MODEL_PLACEHOLDER') || m === 'antigravity-unknown') {
    if (dl.includes('neon')) return 'gemini-4-neon';
    if (dl.includes('carbon')) return 'gemini-4-carbon';
    if (dl.includes('hydrogen')) return 'gemini-4-hydrogen';
    if (dl.includes('claude')) return displayLabel!.toLowerCase().replace(/\s+/g, '-');
    if (displayLabel) return displayLabel;
  }
  if (m.toLowerCase().includes('gemini-pro-default') || m.toLowerCase().includes('gemini-pro-agent')) {
    return 'gemini-3.1-pro';
  }
  return m;
}
