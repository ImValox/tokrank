import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LocalConfig } from '../shared/types.js';

export const TOKRANK_DIR = path.join(os.homedir(), '.tokrank');
export const CONFIG_PATH = path.join(TOKRANK_DIR, 'config.json');

export function loadConfig(): LocalConfig {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return {};
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as LocalConfig;
  } catch {
    return {};
  }
}

export function saveConfig(cfg: LocalConfig): void {
  fs.mkdirSync(TOKRANK_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

export function getHostnameHash(): string {
  return crypto
    .createHash('sha256')
    .update(`${os.hostname()}:${os.userInfo().username}`)
    .digest('hex')
    .slice(0, 16);
}
