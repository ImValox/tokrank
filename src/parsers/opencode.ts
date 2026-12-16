import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const OPENCODE_PARSER_VERSION = 1;

export function discoverOpenCodeSources(): { dbPaths: string[]; legacyJsonFiles: string[] } {
  const home = os.homedir();
  const dataDir = process.env.XDG_DATA_HOME
    ? path.join(process.env.XDG_DATA_HOME, 'opencode')
    : path.join(home, '.local', 'share', 'opencode');

  const dbPaths: string[] = [];
  if (fs.existsSync(dataDir)) {
    try {
      for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
        if (e.isFile() && e.name.startsWith('opencode') && e.name.endsWith('.db')) {
          dbPaths.push(path.join(dataDir, e.name));
        }
      }
    } catch {
      // ignore
    }
  }

  const legacyJsonFiles: string[] = [];
  const legacyDir = path.join(dataDir, 'storage', 'message');
  if (fs.existsSync(legacyDir)) {
    const walk = (dir: string) => {
      try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) walk(full);
          else if (e.isFile() && e.name.endsWith('.json')) legacyJsonFiles.push(full);
        }
      } catch {
        // ignore
      }
    };
    walk(legacyDir);
  }

  return { dbPaths, legacyJsonFiles };
}

function parseOpenCodePayload(
  raw: Record<string, any>,
  sessionId: string,
  fallbackTs: number,
  workspaceKey?: string,
  workspaceLabel?: string,
  rowId?: string
): UnifiedMessage | null {
  const tokens = raw.tokens;
  if (!tokens || typeof tokens !== 'object') return null;

  const input = Number(tokens.input ?? 0) || 0;
  const output = Number(tokens.output ?? 0) || 0;
  const reasoning = Number(tokens.reasoning ?? 0) || 0;
  const cacheRead = Number(tokens.cache?.read ?? tokens.cache_read ?? 0) || 0;
  const cacheWrite = Number(tokens.cache?.write ?? tokens.cache_write ?? 0) || 0;

  if (input === 0 && output === 0 && reasoning === 0 && cacheRead === 0 && cacheWrite === 0) {
    return null;
  }

  const model =
    raw.modelID ??
    raw.model?.modelID ??
    raw.model?.id ??
    (typeof raw.model === 'string' ? raw.model : undefined) ??
    'opencode-unknown';

  const provider =
    raw.providerID ??
    raw.model?.providerID ??
    raw.model?.provider ??
    inferProviderFromModel(model);

  const rawTs = raw.time?.completed ?? raw.time?.created ?? fallbackTs;
  const timestampMs = rawTs > 0 && rawTs < 1e11 ? rawTs * 1000 : rawTs;

  const cost = typeof raw.cost === 'number' && Number.isFinite(raw.cost) && raw.cost > 0 ? raw.cost : 0;

  return {
    client: 'opencode',
    provider: provider || 'unknown',
    model: String(model),
    sessionId,
    timestampMs,
    tokens: { input, output, cacheRead, cacheWrite, reasoning },
    cost,
    workspaceKey,
    workspaceLabel,
    agent: typeof raw.agent === 'string' ? raw.agent : undefined,
    dedupKey: rowId ? `oc:${rowId}` : raw.id ? `oc:${raw.id}` : undefined,
  };
}

export function parseOpenCodeDb(dbPath: string): UnifiedMessage[] {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const tables = new Set(
      (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name)
    );

    const messages: UnifiedMessage[] = [];
    const seen = new Set<string>();

    // OpenCode v2 schema (`session_message` + `session_v2`)
    if (tables.has('session_message')) {
      const sessionDirs = new Map<string, string>();
      if (tables.has('session_v2')) {
        try {
          const sRows = db
            .prepare('SELECT id, directory FROM session_v2')
            .all() as Array<{ id: string; directory?: string }>;
          for (const s of sRows) {
            if (s.directory) sessionDirs.set(s.id, s.directory);
          }
        } catch {
          // ignore
        }
      }

      const rows = db
        .prepare(
          "SELECT id, session_id, time_created, data FROM session_message WHERE type = 'assistant'"
        )
        .all() as Array<{ id: string; session_id: string; time_created: number; data: string }>;

      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        let data: Record<string, any>;
        try {
          data = JSON.parse(row.data);
        } catch {
          continue;
        }
        const dir = sessionDirs.get(row.session_id);
        const msg = parseOpenCodePayload(
          data,
          row.session_id,
          row.time_created,
          dir,
          dir ? path.basename(dir) : undefined,
          row.id
        );
        if (msg) messages.push(msg);
      }

      // Fallback: if session_v2 has aggregated token totals for sessions with no assistant rows
      if (messages.length === 0 && tables.has('session_v2')) {
        const sRows = db
          .prepare(
            'SELECT id, directory, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_updated FROM session_v2'
          )
          .all() as Array<Record<string, any>>;
        for (const s of sRows) {
          const input = Number(s.tokens_input ?? 0) || 0;
          const output = Number(s.tokens_output ?? 0) || 0;
          const reasoning = Number(s.tokens_reasoning ?? 0) || 0;
          const cacheRead = Number(s.tokens_cache_read ?? 0) || 0;
          const cacheWrite = Number(s.tokens_cache_write ?? 0) || 0;
          if (input + output + reasoning + cacheRead + cacheWrite === 0) continue;
          const model = String(s.model || 'opencode-unknown');
          messages.push({
            client: 'opencode',
            provider: inferProviderFromModel(model),
            model,
            sessionId: String(s.id),
            timestampMs: Number(s.time_updated) || Date.now(),
            tokens: { input, output, cacheRead, cacheWrite, reasoning },
            cost: Number(s.cost ?? 0) || 0,
            workspaceKey: s.directory || undefined,
            workspaceLabel: s.directory ? path.basename(String(s.directory)) : undefined,
            dedupKey: `oc-s2:${s.id}`,
          });
        }
      }
    }

    // OpenCode v1 schema (`message` + `session`)
    if (tables.has('message')) {
      const sessionDirs = new Map<string, string>();
      if (tables.has('session')) {
        try {
          const sRows = db
            .prepare('SELECT id, directory FROM session')
            .all() as Array<{ id: string; directory?: string }>;
          for (const s of sRows) {
            if (s.directory) sessionDirs.set(s.id, s.directory);
          }
        } catch {
          // ignore
        }
      }

      const rows = db
        .prepare('SELECT id, session_id, time_created, data FROM message')
        .all() as Array<{ id: string; session_id: string; time_created: number; data: string }>;

      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        let data: Record<string, any>;
        try {
          data = JSON.parse(row.data);
        } catch {
          continue;
        }
        if (data.role && data.role !== 'assistant') continue;
        const dir = sessionDirs.get(row.session_id);
        const msg = parseOpenCodePayload(
          data,
          row.session_id,
          row.time_created,
          dir,
          dir ? path.basename(dir) : undefined,
          row.id
        );
        if (msg) messages.push(msg);
      }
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

export function parseOpenCodeLegacyJson(filePath: string): UnifiedMessage[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw.role && raw.role !== 'assistant') return [];
    const stat = fs.statSync(filePath);
    const sessionId = raw.sessionID ?? raw.session_id ?? path.basename(path.dirname(filePath));
    const dir = raw.path?.cwd ?? raw.path?.root;
    const msg = parseOpenCodePayload(
      raw,
      sessionId,
      Math.floor(stat.mtimeMs),
      dir,
      dir ? path.basename(dir) : undefined,
      raw.id ?? path.basename(filePath, '.json')
    );
    return msg ? [msg] : [];
  } catch {
    return [];
  }
}
