import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferProviderFromModel } from '../shared/format.js';
import type { UnifiedMessage } from '../shared/types.js';

export const COPILOT_PARSER_VERSION = 1;

export function discoverCopilotFiles(): string[] {
  const stateDir = path.join(os.homedir(), '.copilot', 'session-state');
  if (!fs.existsSync(stateDir)) return [];

  const files: string[] = [];
  try {
    for (const e of fs.readdirSync(stateDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const eventsFile = path.join(stateDir, e.name, 'events.jsonl');
      if (fs.existsSync(eventsFile)) files.push(eventsFile);
    }
  } catch {
    // ignore
  }
  return files;
}

export function parseCopilotFile(filePath: string): UnifiedMessage[] {
  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const stat = fs.statSync(filePath);
  const fallbackTs = Math.floor(stat.mtimeMs);
  const sessionId = path.basename(path.dirname(filePath));

  // Optional workspace.yaml sidecar
  let cwd: string | undefined;
  const wsYaml = path.join(path.dirname(filePath), 'workspace.yaml');
  if (fs.existsSync(wsYaml)) {
    try {
      const yaml = fs.readFileSync(wsYaml, 'utf8');
      const m = yaml.match(/^\s*cwd:\s*(.+)$/m);
      if (m) cwd = m[1].trim().replace(/^["']|["']$/g, '');
    } catch {
      // ignore
    }
  }

  const usageRecords: UnifiedMessage[] = [];
  const shutdownRecords: UnifiedMessage[] = [];
  let currentModel = 'gpt-4.1';
  let idx = 0;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const type = String(ev.type ?? '');
    const data = ev.data ?? ev;
    const tsMs =
      typeof ev.timestamp === 'string'
        ? Date.parse(ev.timestamp) || fallbackTs
        : fallbackTs;

    if (typeof data?.model === 'string' && data.model.trim()) {
      currentModel = data.model.trim();
    }

    if (type === 'session.usage_record' || type === 'assistant.usage') {
      const input = Number(data.inputTokens ?? data.input_tokens ?? data.promptTokens ?? 0) || 0;
      const output = Number(data.outputTokens ?? data.output_tokens ?? data.completionTokens ?? 0) || 0;
      const cacheRead = Number(data.cacheReadTokens ?? data.cache_read_tokens ?? data.cachedTokens ?? 0) || 0;
      const cacheWrite = Number(data.cacheWriteTokens ?? data.cache_write_tokens ?? 0) || 0;
      const reasoning = Number(data.reasoningTokens ?? data.reasoning_tokens ?? 0) || 0;

      if (input + output + cacheRead + cacheWrite + reasoning === 0) continue;
      const model = String(data.model || currentModel);
      usageRecords.push({
        client: 'copilot',
        provider: inferProviderFromModel(model),
        model,
        sessionId,
        timestampMs: tsMs,
        tokens: { input, output, cacheRead, cacheWrite, reasoning },
        cost: Number(data.cost ?? 0) || 0,
        workspaceKey: cwd,
        workspaceLabel: cwd ? path.basename(cwd) : undefined,
        dedupKey: `copilot:${sessionId}:${idx++}`,
      });
    } else if (type === 'session.shutdown' && data?.modelMetrics && typeof data.modelMetrics === 'object') {
      for (const [modelName, metrics] of Object.entries<any>(data.modelMetrics)) {
        const usage = metrics?.usage;
        if (!usage) continue;
        const input = Number(usage.inputTokens ?? 0) || 0;
        const output = Number(usage.outputTokens ?? 0) || 0;
        const cacheRead = Number(usage.cacheReadTokens ?? 0) || 0;
        const cacheWrite = Number(usage.cacheWriteTokens ?? 0) || 0;
        const reasoning = Number(usage.reasoningTokens ?? 0) || 0;
        if (input + output + cacheRead + cacheWrite + reasoning === 0) continue;
        shutdownRecords.push({
          client: 'copilot',
          provider: inferProviderFromModel(modelName),
          model: modelName,
          sessionId,
          timestampMs: tsMs,
          tokens: { input, output, cacheRead, cacheWrite, reasoning },
          cost: 0,
          workspaceKey: cwd,
          workspaceLabel: cwd ? path.basename(cwd) : undefined,
          dedupKey: `copilot-sd:${sessionId}:${modelName}:${idx++}`,
        });
      }
    }
  }

  return usageRecords.length > 0 ? usageRecords : shutdownRecords;
}
