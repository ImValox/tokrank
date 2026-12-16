import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ScanFilter, UnifiedMessage } from '../shared/types.js';
import {
  ANTIGRAVITY_PARSER_VERSION,
  discoverAntigravityFiles,
  parseAntigravityDb,
} from './antigravity.js';
import { CLAUDE_PARSER_VERSION, discoverClaudeFiles, parseClaudeFile } from './claude.js';
import { CODEX_PARSER_VERSION, discoverCodexFiles, parseCodexFile } from './codex.js';
import { COPILOT_PARSER_VERSION, discoverCopilotFiles, parseCopilotFile } from './copilot.js';
import {
  EXTRAS_PARSER_VERSION,
  discoverExtraFiles,
  parseClineOrRooFile,
  parseCursorCsvFile,
  parseCustomJsonFile,
} from './cursor.js';
import { GEMINI_PARSER_VERSION, discoverGeminiFiles, parseGeminiFile } from './gemini.js';
import {
  OPENCODE_PARSER_VERSION,
  discoverOpenCodeSources,
  parseOpenCodeDb,
  parseOpenCodeLegacyJson,
} from './opencode.js';

const CACHE_DIR = path.join(os.homedir(), '.tokrank');
const CACHE_DB_PATH = path.join(CACHE_DIR, 'scan-cache.db');

export interface ScanResult {
  messages: UnifiedMessage[];
  filesScanned: number;
  filesCached: number;
  durationMs: number;
  detectedClients: string[];
}

class LocalScanCache {
  private db: DatabaseSync | null = null;

  constructor(disabled: boolean) {
    if (disabled) return;
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      this.db = new DatabaseSync(CACHE_DB_PATH);
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS file_cache (
          file_path TEXT PRIMARY KEY,
          mtime_ms INTEGER NOT NULL,
          size_bytes INTEGER NOT NULL,
          parser_ver INTEGER NOT NULL,
          payload TEXT NOT NULL
        );
      `);
    } catch {
      this.db = null;
    }
  }

  get(filePath: string, mtimeMs: number, sizeBytes: number, parserVer: number): UnifiedMessage[] | null {
    if (!this.db) return null;
    try {
      const row = this.db
        .prepare(
          'SELECT payload FROM file_cache WHERE file_path = ? AND mtime_ms = ? AND size_bytes = ? AND parser_ver = ?'
        )
        .get(filePath, mtimeMs, sizeBytes, parserVer) as { payload?: string } | undefined;
      if (!row?.payload) return null;
      return JSON.parse(row.payload) as UnifiedMessage[];
    } catch {
      return null;
    }
  }

  set(
    filePath: string,
    mtimeMs: number,
    sizeBytes: number,
    parserVer: number,
    messages: UnifiedMessage[]
  ): void {
    if (!this.db) return;
    try {
      this.db
        .prepare(
          'INSERT OR REPLACE INTO file_cache (file_path, mtime_ms, size_bytes, parser_ver, payload) VALUES (?, ?, ?, ?, ?)'
        )
        .run(filePath, mtimeMs, sizeBytes, parserVer, JSON.stringify(messages));
    } catch {
      // ignore cache write errors
    }
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // ignore
    }
  }
}

interface ScanTask {
  filePath: string;
  client: string;
  parserVer: number;
  parse: () => UnifiedMessage[];
}

function clientMatchesFilter(client: string, filter?: ScanFilter): boolean {
  if (!filter?.clients || filter.clients.length === 0) return true;
  const set = new Set(filter.clients.map((c) => c.toLowerCase()));
  if (set.has(client.toLowerCase())) return true;
  if (client === 'antigravity-cli' && set.has('antigravity')) return true;
  return false;
}

export function scanAllLocalUsage(filter: ScanFilter = {}): ScanResult {
  const start = performance.now();
  const tasks: ScanTask[] = [];
  const detectedClients = new Set<string>();

  // 1. Antigravity (App/IDE & CLI)
  for (const item of discoverAntigravityFiles()) {
    detectedClients.add(item.client);
    if (!clientMatchesFilter(item.client, filter)) continue;
    tasks.push({
      filePath: item.path,
      client: item.client,
      parserVer: ANTIGRAVITY_PARSER_VERSION,
      parse: () => parseAntigravityDb(item.path, item.client),
    });
  }

  // 2. Claude Code
  for (const filePath of discoverClaudeFiles()) {
    detectedClients.add('claude');
    if (!clientMatchesFilter('claude', filter)) continue;
    tasks.push({
      filePath,
      client: 'claude',
      parserVer: CLAUDE_PARSER_VERSION,
      parse: () => parseClaudeFile(filePath),
    });
  }

  // 3. OpenCode
  const oc = discoverOpenCodeSources();
  for (const dbPath of oc.dbPaths) {
    detectedClients.add('opencode');
    if (!clientMatchesFilter('opencode', filter)) continue;
    tasks.push({
      filePath: dbPath,
      client: 'opencode',
      parserVer: OPENCODE_PARSER_VERSION,
      parse: () => parseOpenCodeDb(dbPath),
    });
  }
  for (const jsonPath of oc.legacyJsonFiles) {
    detectedClients.add('opencode');
    if (!clientMatchesFilter('opencode', filter)) continue;
    tasks.push({
      filePath: jsonPath,
      client: 'opencode',
      parserVer: OPENCODE_PARSER_VERSION,
      parse: () => parseOpenCodeLegacyJson(jsonPath),
    });
  }

  // 4. Gemini CLI
  for (const filePath of discoverGeminiFiles()) {
    detectedClients.add('gemini');
    if (!clientMatchesFilter('gemini', filter)) continue;
    tasks.push({
      filePath,
      client: 'gemini',
      parserVer: GEMINI_PARSER_VERSION,
      parse: () => parseGeminiFile(filePath),
    });
  }

  // 5. Codex CLI
  for (const filePath of discoverCodexFiles()) {
    detectedClients.add('codex');
    if (!clientMatchesFilter('codex', filter)) continue;
    tasks.push({
      filePath,
      client: 'codex',
      parserVer: CODEX_PARSER_VERSION,
      parse: () => parseCodexFile(filePath),
    });
  }

  // 6. GitHub Copilot CLI
  for (const filePath of discoverCopilotFiles()) {
    detectedClients.add('copilot');
    if (!clientMatchesFilter('copilot', filter)) continue;
    tasks.push({
      filePath,
      client: 'copilot',
      parserVer: COPILOT_PARSER_VERSION,
      parse: () => parseCopilotFile(filePath),
    });
  }

  // 7. Cline, Roo Code, Cursor CSV, Custom JSON imports
  for (const extra of discoverExtraFiles()) {
    const client =
      extra.kind === 'cursor-csv'
        ? 'cursor'
        : extra.kind === 'custom-json'
          ? 'custom'
          : extra.kind;
    detectedClients.add(client);
    if (!clientMatchesFilter(client, filter)) continue;
    tasks.push({
      filePath: extra.path,
      client,
      parserVer: EXTRAS_PARSER_VERSION,
      parse: () => {
        if (extra.kind === 'cline' || extra.kind === 'roocode') {
          return parseClineOrRooFile(extra.path, extra.kind);
        }
        if (extra.kind === 'cursor-csv') return parseCursorCsvFile(extra.path);
        return parseCustomJsonFile(extra.path);
      },
    });
  }

  const cache = new LocalScanCache(Boolean(filter.noCache));
  const rawMessages: UnifiedMessage[] = [];
  let filesScanned = 0;
  let filesCached = 0;

  try {
    for (const task of tasks) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(task.filePath);
      } catch {
        continue;
      }
      // Include WAL mtime for SQLite DBs so live writes invalidate cache immediately
      let effectiveMtime = Math.floor(stat.mtimeMs);
      let effectiveSize = stat.size;
      if (task.filePath.endsWith('.db')) {
        const walPath = `${task.filePath}-wal`;
        try {
          const walStat = fs.statSync(walPath);
          effectiveMtime = Math.max(effectiveMtime, Math.floor(walStat.mtimeMs));
          effectiveSize += walStat.size;
        } catch {
          // no WAL file
        }
      }

      const cached = cache.get(task.filePath, effectiveMtime, effectiveSize, task.parserVer);
      if (cached) {
        filesCached++;
        for (const m of cached) rawMessages.push(m);
      } else {
        filesScanned++;
        const parsed = task.parse();
        cache.set(task.filePath, effectiveMtime, effectiveSize, task.parserVer, parsed);
        for (const m of parsed) rawMessages.push(m);
      }
    }
  } finally {
    cache.close();
  }

  // Global deduplication across files & filter by date/year/model
  const seenDedup = new Set<string>();
  const messages: UnifiedMessage[] = [];
  const modelFilter = filter.models?.length
    ? new Set(filter.models.map((m) => m.toLowerCase()))
    : null;

  for (const m of rawMessages) {
    if (m.dedupKey) {
      if (seenDedup.has(m.dedupKey)) continue;
      seenDedup.add(m.dedupKey);
    }
    if (filter.sinceMs && m.timestampMs < filter.sinceMs) continue;
    if (filter.untilMs && m.timestampMs > filter.untilMs) continue;
    if (filter.year) {
      const y = new Date(m.timestampMs).getFullYear();
      if (y !== filter.year) continue;
    }
    if (modelFilter) {
      const ml = m.model.toLowerCase();
      let matched = false;
      for (const q of modelFilter) {
        if (ml.includes(q)) {
          matched = true;
          break;
        }
      }
      if (!matched) continue;
    }
    messages.push(m);
  }

  return {
    messages,
    filesScanned,
    filesCached,
    durationMs: Math.round(performance.now() - start),
    detectedClients: [...detectedClients].sort(),
  };
}
