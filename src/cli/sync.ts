import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { formatCost, formatNumber, formatTokens } from '../shared/format.js';
import type {
  AggregatedReport,
  LeaderboardEntry,
  SubmissionPayload,
} from '../shared/types.js';
import { getHostnameHash, loadConfig, saveConfig } from './config.js';
import { ANSI, renderLeaderboardTable } from './light.js';

export function buildSubmissionPayload(report: AggregatedReport): SubmissionPayload {
  return {
    version: 2,
    submittedAt: new Date().toISOString(),
    hostnameHash: getHostnameHash(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    buckets: report.buckets,
    hourly: report.hourly.map((h) => ({
      hour: h.hour,
      totalTokens: h.totalTokens,
      outputTokens: h.tokens.output + h.tokens.reasoning,
      cost: 0, // Recomputed authoritatively on the server
      messages: h.messages,
    })),
    proofHashes: report.proofHashes,
  };
}

function normalizeServerUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(clean)) return clean;
  const lower = clean.toLowerCase();
  if (lower.startsWith('localhost') || lower.startsWith('127.0.0.1') || lower.includes('.local')) {
    return `http://${clean}`;
  }
  return `https://${clean}`;
}

function openBrowserUrl(url: string): void {
  const platform = os.platform();
  try {
    if (platform === 'darwin') execSync(`open ${JSON.stringify(url)}`);
    else if (platform === 'win32') execSync(`start "" ${JSON.stringify(url)}`);
    else execSync(`xdg-open ${JSON.stringify(url)}`);
  } catch {
    // User can open URL manually
  }
}

export async function runLoginCommand(args: {
  server?: string;
}): Promise<void> {
  const existing = loadConfig();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let serverRaw = args.server || '';
  try {
    if (!serverRaw) {
      const def = existing.serverUrl?.replace(/^https?:\/\//, '') || 'tokrank.valox.me';
      serverRaw = (await rl.question(`Domaine du serveur TokRank [${def}]: `)).trim() || def;
    }
  } finally {
    rl.close();
  }

  const baseUrl = normalizeServerUrl(serverRaw);
  const discRes = await fetch(`${baseUrl}/.well-known/tokrank.json`);
  if (!discRes.ok) {
    console.error(`${ANSI.red}Aucun serveur TokRank détecté sur ${baseUrl}.${ANSI.reset}`);
    process.exitCode = 1;
    return;
  }
  const disc = (await discRes.json()) as any;

  const startRes = await fetch(disc.auth.deviceStartUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceName: os.hostname(),
      os: os.platform() === 'darwin' ? 'macOS' : os.platform(),
    }),
  });
  const started = (await startRes.json()) as any;
  if (!startRes.ok) {
    console.error(`${ANSI.red}Échec de la liaison:${ANSI.reset} ${started.error || startRes.statusText}`);
    process.exitCode = 1;
    return;
  }

  console.log('');
  console.log(`${ANSI.bold}Code de vérification :${ANSI.reset} ${ANSI.cyan}${ANSI.bold}${started.userCode}${ANSI.reset}`);
  console.log(`Ouverture du navigateur : ${ANSI.cyan}${started.authorizeUrl}${ANSI.reset}`);
  console.log(`${ANSI.dim}Connectez-vous sur le site et cliquez sur « Autoriser cet appareil »...${ANSI.reset}`);
  openBrowserUrl(started.authorizeUrl);

  for (let i = 0; i < 180; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const pollRes = await fetch(disc.auth.devicePollUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkId: started.linkId, pollToken: started.pollToken }),
    });
    const polled = (await pollRes.json()) as any;
    if (polled.status === 'approved' && polled.deviceToken) {
      saveConfig({
        ...existing,
        serverUrl: disc.origin || baseUrl,
        apiToken: polled.deviceToken,
        username: polled.user.username,
        displayName: polled.user.displayName,
      });
      console.log('');
      console.log(`${ANSI.green}${ANSI.bold}✓ Appareil lié au compte @${polled.user.username} sur ${disc.origin || baseUrl}${ANSI.reset}`);
      console.log(`  Lancez ${ANSI.cyan}tokrank submit${ANSI.reset} pour synchroniser vos tokens.`);
      return;
    }
    if (polled.status === 'expired') {
      console.error(`${ANSI.red}Demande expirée.${ANSI.reset} Réessayez.`);
      process.exitCode = 1;
      return;
    }
  }
  console.error(`${ANSI.red}Délai dépassé.${ANSI.reset}`);
  process.exitCode = 1;
}

export async function runJoinCommand(inviteCode: string): Promise<void> {
  const cfg = loadConfig();
  if (!cfg.serverUrl || !cfg.apiToken) {
    console.error(`${ANSI.red}Not logged in.${ANSI.reset} Run ${ANSI.cyan}tokrank login --invite ${inviteCode}${ANSI.reset} first.`);
    process.exitCode = 1;
    return;
  }
  const res = await fetch(`${cfg.serverUrl}/api/groups/join`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiToken}`,
    },
    body: JSON.stringify({ inviteCode }),
  });
  const data = (await res.json()) as Record<string, any>;
  if (!res.ok) {
    console.error(`${ANSI.red}Failed to join group:${ANSI.reset} ${data.error || res.statusText}`);
    process.exitCode = 1;
    return;
  }
  saveConfig({ ...cfg, defaultGroupSlug: data.group.slug });
  console.log(`${ANSI.green}✓ Joined private group "${data.group.name}" (${data.group.slug})${ANSI.reset}`);
}

export async function runSubmitCommand(
  report: AggregatedReport,
  options: { dryRun?: boolean; quiet?: boolean } = {}
): Promise<boolean> {
  const payload = buildSubmissionPayload(report);

  if (options.dryRun) {
    console.log(`${ANSI.cyan}${ANSI.bold}[DRY RUN] Privacy-safe payload preview:${ANSI.reset}`);
    console.log(`  Buckets:       ${formatNumber(payload.buckets.length)} (date × platform × model aggregates)`);
    console.log(`  Total Tokens:  ${formatTokens(report.totals.totalTokens)}`);
    console.log(`  Est. Cost:     ${formatCost(report.totals.cost)}`);
    console.log(`  Platforms:     ${report.clients.map((c) => c.client).join(', ') || 'none'}`);
    console.log(`  Privacy check: 0 prompts, 0 code snippets, 0 file/project paths included.`);
    return true;
  }

  const cfg = loadConfig();
  const serverUrl = process.env.TOKRANK_SERVER_URL || cfg.serverUrl;
  const apiToken = process.env.TOKRANK_API_TOKEN || cfg.apiToken;
  if (!serverUrl || !apiToken) {
    if (!options.quiet) {
      console.error(
        `${ANSI.red}Not connected to a private TokRank server.${ANSI.reset} Run ${ANSI.cyan}tokrank login${ANSI.reset} first (or use TokRank.app).`
      );
    }
    process.exitCode = 1;
    return false;
  }

  try {
    const res = await fetch(`${serverUrl}/api/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as Record<string, any>;
    if (!res.ok) {
      if (!options.quiet) {
        console.error(`${ANSI.red}Submit failed:${ANSI.reset} ${data.error || res.statusText}`);
      }
      process.exitCode = 1;
      return false;
    }

    if (!options.quiet) {
      console.log(
        `${ANSI.green}${ANSI.bold}✓ Synced ${formatTokens(report.totals.totalTokens)} tokens${ANSI.reset} across ${payload.buckets.length} buckets to ${serverUrl}`
      );
      console.log(`  Dashboard: ${ANSI.cyan}${serverUrl}${ANSI.reset}`);
    }
    return true;
  } catch (err: any) {
    if (!options.quiet) {
      console.error(`${ANSI.red}Could not reach ${serverUrl}:${ANSI.reset} ${err?.message || err}`);
    }
    process.exitCode = 1;
    return false;
  }
}

export async function fetchRemoteLeaderboard(options: {
  period?: string;
  client?: string;
  sort?: string;
} = {}): Promise<{ groupName: string; period: string; entries: LeaderboardEntry[] } | null> {
  const cfg = loadConfig();
  if (!cfg.serverUrl || !cfg.apiToken) return null;

  const params = new URLSearchParams();
  if (options.period) params.set('period', options.period);
  if (options.client) params.set('client', options.client);
  if (options.sort) params.set('sort', options.sort);

  try {
    const res = await fetch(
      `${cfg.serverUrl}/api/leaderboard?${params.toString()}`,
      { headers: { Authorization: `Bearer ${cfg.apiToken}` } }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as any;
    return {
      groupName: data.siteName ?? 'TokRank',
      period: data.period ?? options.period ?? 'all',
      entries: data.entries ?? [],
    };
  } catch {
    return null;
  }
}

export async function runLeaderboardCommand(options: {
  period?: string;
  client?: string;
  sort?: string;
  json?: boolean;
}): Promise<void> {
  const cfg = loadConfig();
  const data = await fetchRemoteLeaderboard(options);
  if (!data) {
    console.error(
      `${ANSI.red}Could not load private leaderboard.${ANSI.reset} Make sure you ran ${ANSI.cyan}tokrank login${ANSI.reset} and the server is reachable.`
    );
    process.exitCode = 1;
    return;
  }
  if (options.json) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  console.log(renderLeaderboardTable(data.groupName, data.period, data.entries, cfg.username));
}

const LAUNCH_AGENT_LABEL = 'com.tokrank.autosubmit';

export function runAutosubmitCommand(action: string, intervalMinutes = 30): void {
  const platform = os.platform();
  const nodeBin = process.execPath;
  const cliScript = path.resolve(process.argv[1]);

  if (platform === 'darwin') {
    const plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
    const plistPath = path.join(plistDir, `${LAUNCH_AGENT_LABEL}.plist`);
    const logPath = path.join(os.homedir(), '.tokrank', 'autosubmit.log');

    if (action === 'install') {
      fs.mkdirSync(plistDir, { recursive: true });
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${cliScript}</string>
    <string>submit</string>
    <string>--quiet</string>
  </array>
  <key>StartInterval</key><integer>${Math.max(5, intervalMinutes) * 60}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict>
</plist>`;
      fs.writeFileSync(plistPath, plist, 'utf8');
      try {
        execSync(`launchctl unload "${plistPath}" 2>/dev/null || true`);
        execSync(`launchctl load "${plistPath}"`);
      } catch {
        // ignore if headless
      }
      console.log(`${ANSI.green}✓ Installed macOS LaunchAgent (${LAUNCH_AGENT_LABEL})${ANSI.reset}`);
      console.log(`  Runs every ${Math.max(5, intervalMinutes)} minutes · Logs: ${logPath}`);
    } else if (action === 'uninstall') {
      if (fs.existsSync(plistPath)) {
        try {
          execSync(`launchctl unload "${plistPath}" 2>/dev/null || true`);
        } catch {
          // ignore
        }
        fs.unlinkSync(plistPath);
        console.log(`${ANSI.green}✓ Uninstalled autosubmit LaunchAgent.${ANSI.reset}`);
      } else {
        console.log('Autosubmit is not installed.');
      }
    } else {
      const installed = fs.existsSync(plistPath);
      console.log(`Autosubmit (macOS LaunchAgent): ${installed ? `${ANSI.green}INSTALLED${ANSI.reset}` : `${ANSI.yellow}NOT INSTALLED${ANSI.reset}`}`);
      if (installed) console.log(`  Plist: ${plistPath}`);
    }
    return;
  }

  // Linux cron fallback
  const marker = '# tokrank-autosubmit';
  const cronLine = `*/${Math.max(5, intervalMinutes)} * * * * "${nodeBin}" "${cliScript}" submit --quiet ${marker}`;
  if (action === 'install') {
    let existing = '';
    try {
      existing = execSync('crontab -l 2>/dev/null', { encoding: 'utf8' });
    } catch {
      existing = '';
    }
    const filtered = existing
      .split('\n')
      .filter((l) => !l.includes(marker) && l.trim().length > 0);
    filtered.push(cronLine);
    execSync(`printf "%s\n" ${JSON.stringify(filtered.join('\n'))} | crontab -`);
    console.log(`${ANSI.green}✓ Installed crontab autosubmit (every ${Math.max(5, intervalMinutes)}m).${ANSI.reset}`);
  } else if (action === 'uninstall') {
    try {
      const existing = execSync('crontab -l 2>/dev/null', { encoding: 'utf8' });
      const filtered = existing.split('\n').filter((l) => !l.includes(marker) && l.trim().length > 0);
      execSync(`printf "%s\n" ${JSON.stringify(filtered.join('\n'))} | crontab -`);
      console.log(`${ANSI.green}✓ Removed crontab autosubmit.${ANSI.reset}`);
    } catch {
      console.log('No crontab entries found.');
    }
  } else {
    try {
      const existing = execSync('crontab -l 2>/dev/null', { encoding: 'utf8' });
      console.log(
        `Autosubmit (cron): ${existing.includes(marker) ? `${ANSI.green}INSTALLED${ANSI.reset}` : `${ANSI.yellow}NOT INSTALLED${ANSI.reset}`}`
      );
    } catch {
      console.log(`Autosubmit (cron): ${ANSI.yellow}NOT INSTALLED${ANSI.reset}`);
    }
  }
}
