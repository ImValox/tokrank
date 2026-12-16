import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const CLAUDE_PARSER_VERSION = 1;

function walkJsonlFiles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walkJsonlFiles(full, out);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(full);
    }
  }
}

export function discoverClaudeFiles(): string[] {
  const baseDir = process.env.CLAUDE_CONFIG_DIR
    ? path.resolve(process.env.CLAUDE_CONFIG_DIR)
    : path.join(os.homedir(), '.claude');
  const projectsDir = path.join(baseDir, 'projects');
  const files: string[] = [];
  walkJsonlFiles(projectsDir, files);
  return files;
}

function projectLabelFromFolder(filePath: string): { key: string; label: string } {
  const parts = filePath.split(path.sep);
  const idx = parts.lastIndexOf('projects');
  const folder = idx >= 0 && idx + 1 < parts.length ? parts[idx + 1] : path.basename(path.dirname(filePath));
  // Claude encodes paths as `-Users-name-Developer-MyProject`
  const segments = folder.split('-').filter(Boolean);
  const label = segments.length > 0 ? segments.slice(-2).join('/') : folder;
  return { key: folder, label };
}

export function parseClaudeFile(filePath: string): UnifiedMessage[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const stat = fs.statSync(filePath);
  const fallbackTs = Math.floor(stat.mtimeMs);
  const fallbackSessionId = path.basename(filePath, '.jsonl');
  const fallbackWorkspace = projectLabelFromFolder(filePath);

  const messages: UnifiedMessage[] = [];
  const seenKeys = new Set<string>();
  let detectedCwd: string | undefined;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.includes('"usage"')) {
      // Grab cwd if present on earlier lines
      if (trimmed.includes('"cwd"')) {
        try {
          const obj = JSON.parse(trimmed);
          if (typeof obj.cwd === 'string' && obj.cwd.trim()) {
            detectedCwd = obj.cwd.trim();
          }
        } catch {
          // ignore
        }
      }
      continue;
    }

    let entry: Record<string, any>;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (typeof entry.cwd === 'string' && entry.cwd.trim()) {
      detectedCwd = entry.cwd.trim();
    }

    const msg = entry.message;
    const usage = msg?.usage;
    if (!usage || typeof usage !== 'object') continue;

    const input = Number(usage.input_tokens ?? 0) || 0;
    const output = Number(usage.output_tokens ?? 0) || 0;
    const cacheRead = Number(usage.cache_read_input_tokens ?? 0) || 0;
    const cacheWrite = Number(usage.cache_creation_input_tokens ?? 0) || 0;
    const reasoning = Number(usage.thinking_tokens ?? usage.reasoning_tokens ?? 0) || 0;

    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) {
      continue;
    }

    const msgId = typeof msg?.id === 'string' ? msg.id : undefined;
    const reqId = typeof entry.requestId === 'string' ? entry.requestId : undefined;
    const dedupKey = msgId && reqId ? `cc:${msgId}:${reqId}` : msgId ? `cc:${msgId}` : undefined;
    if (dedupKey) {
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
    }

    const rawModel = typeof msg?.model === 'string' && msg.model.trim() ? msg.model.trim() : 'claude-unknown';
    if (rawModel === '<synthetic>') continue;

    const tsMs =
      typeof entry.timestamp === 'string'
        ? Date.parse(entry.timestamp) || fallbackTs
        : typeof entry.timestamp === 'number'
          ? entry.timestamp
          : fallbackTs;

    const sessionId =
      typeof entry.sessionId === 'string' && entry.sessionId ? entry.sessionId : fallbackSessionId;

    const workspaceKey = detectedCwd ?? fallbackWorkspace.key;
    const workspaceLabel = detectedCwd ? path.basename(detectedCwd) : fallbackWorkspace.label;

    const explicitProvider =
      entry.providerId ?? entry.provider_id ?? msg?.providerId ?? msg?.provider_id;
    const provider =
      typeof explicitProvider === 'string' && explicitProvider
        ? explicitProvider
        : inferProviderFromModel(rawModel);

    messages.push({
      client: 'claude',
      provider: provider === 'unknown' ? 'anthropic' : provider,
      model: rawModel,
      sessionId,
      timestampMs: tsMs,
      tokens: { input, output, cacheRead, cacheWrite, reasoning },
      cost: 0,
      workspaceKey,
      workspaceLabel,
      agent: entry.isSidechain ? (entry.agentId ? `subagent:${entry.agentId}` : 'subagent') : 'main',
      dedupKey,
    });
  }

  return messages;
}
