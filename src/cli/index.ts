#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanAllLocalUsage } from '../parsers/index.js';
import { startServer } from '../server/index.js';
import { aggregateReport } from '../shared/aggregator.js';
import { PricingEngine } from '../shared/pricing.js';
import type { ScanFilter } from '../shared/types.js';
import { loadConfig } from './config.js';
import { ANSI, renderLightReport } from './light.js';
import {
  runAutosubmitCommand,
  runLeaderboardCommand,
  runLoginCommand,
  runSubmitCommand,
} from './sync.js';
import { runInteractiveTui } from './tui.js';
import { renderTerminalWrapped, writeWrappedHtml } from './wrapped.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
  multi: Record<string, string[]>;
}

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const multi: Record<string, string[]> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        const k = arg.slice(2, eq);
        const v = arg.slice(eq + 1);
        flags[k] = v;
        (multi[k] ??= []).push(v);
      } else {
        const k = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          flags[k] = next;
          (multi[k] ??= []).push(next);
          i++;
        } else {
          flags[k] = true;
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      const k = arg.slice(1);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        flags[k] = next;
        i++;
      } else {
        flags[k] = true;
      }
    } else {
      positionals.push(arg);
    }
  }

  return { positionals, flags, multi };
}

function printHelp(): void {
  console.log(`${ANSI.bold}${ANSI.cyan}⚡ TokRank${ANSI.reset} — Private Multi-Platform AI Token Tracker & Leaderboard

${ANSI.bold}USAGE${ANSI.reset}
  tokrank [command] [options]

${ANSI.bold}ANALYTICS COMMANDS${ANSI.reset}
  tokrank                      Launch interactive TUI (10 views + contribution heatmap)
  tokrank overview|models|clients|daily|hourly|monthly|projects|sessions|stats
                               Jump directly to a view (combine with --light or --json)
  tokrank wrapped [--year 2026] [--output wrapped.html]
                               Generate terminal + shareable HTML Wrapped summary
  tokrank graph [--output graph.json]
                               Export daily contribution graph JSON
  tokrank pricing refresh      Force refresh LiteLLM real-time model pricing cache
  tokrank import <file.csv|json>
                               Import Cursor CSV or custom API JSON logs into ~/.tokrank/imports/

${ANSI.bold}PRIVATE LEADERBOARD COMMANDS${ANSI.reset}
  tokrank serve [--port 4110] [--db ./tokrank.db] [--passphrase secret]
                               Start your self-hosted Private Leaderboard Server + Web Dashboard
  tokrank login [--server URL] [--username NAME] [--invite CODE | --create-group NAME]
                               Connect to a private TokRank server & join/create a private group
  tokrank join <INVITE_CODE>   Join another private group
  tokrank submit [--dry-run] [--quiet]
                               Sync ONLY privacy-safe token aggregates (zero prompts/code)
  tokrank leaderboard [--period today|7d|30d|year|all] [--client claude] [--sort tokens|output|cost|streak]
                               View your private group's live leaderboard in the terminal
  tokrank autosubmit install|uninstall|status [--interval 30]
                               Enable background auto-sync (macOS LaunchAgent / Linux cron)

${ANSI.bold}FILTERS & FLAGS${ANSI.reset}
  --light                      Fast ANSI table output (no full-screen TUI)
  --json                       Machine-readable JSON report
  --today | --week | --month   Preset date filters
  --since YYYY-MM-DD           Start date (inclusive)
  --until YYYY-MM-DD           End date (inclusive)
  --year YYYY                  Filter to a specific year
  --client NAME                Filter platform (antigravity, claude, opencode, codex, gemini, copilot, cursor...)
  --model QUERY                Filter models matching substring
  --theme NAME                 Heatmap theme (emerald, ocean, sunset, amethyst, fire, mono)
  --privacy                    Mask local project/workspace names
  --offline                    Skip network pricing fetch (use local cache / built-in table)
  --no-cache                   Bypass local SQLite scan cache and re-parse all logs
`);
}

function buildFilter(parsed: ParsedArgs): ScanFilter {
  const f = parsed.flags;
  const filter: ScanFilter = {
    offline: Boolean(f.offline),
    noCache: Boolean(f['no-cache']),
  };

  const clients: string[] = [];
  if (parsed.multi.client) {
    for (const c of parsed.multi.client) {
      clients.push(...c.split(',').map((s) => s.trim()).filter(Boolean));
    }
  }
  // Shorthand flags like --claude --antigravity --codex --opencode --gemini --copilot --cursor
  for (const shortcut of ['antigravity', 'claude', 'codex', 'opencode', 'gemini', 'copilot', 'cursor', 'cline', 'roocode']) {
    if (f[shortcut] === true) clients.push(shortcut);
  }
  if (clients.length > 0) filter.clients = clients;

  if (parsed.multi.model) {
    filter.models = parsed.multi.model.flatMap((m) => m.split(',').map((s) => s.trim()).filter(Boolean));
  }

  const now = new Date();
  if (f.today) {
    filter.sinceMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  } else if (f.week) {
    filter.sinceMs = Date.now() - 7 * 86_400_000;
  } else if (f.month) {
    filter.sinceMs = Date.now() - 30 * 86_400_000;
  }

  if (typeof f.since === 'string') {
    const ts = Date.parse(`${f.since}T00:00:00`);
    if (Number.isFinite(ts)) filter.sinceMs = ts;
  }
  if (typeof f.until === 'string') {
    const ts = Date.parse(`${f.until}T23:59:59.999`);
    if (Number.isFinite(ts)) filter.untilMs = ts;
  }
  if (typeof f.year === 'string') {
    const y = Number(f.year);
    if (Number.isFinite(y) && y > 2000) filter.year = y;
  }

  return filter;
}

async function runScanAndAggregate(filter: ScanFilter) {
  const pricing = new PricingEngine();
  await pricing.init({ offline: filter.offline });
  const scan = scanAllLocalUsage(filter);
  return aggregateReport(scan, pricing, filter);
}

async function main(): Promise<void> {
  const parsed = parseArgv(process.argv.slice(2));
  const cmd = parsed.positionals[0] || '';

  if (parsed.flags.help || parsed.flags.h || cmd === 'help') {
    printHelp();
    return;
  }

  // Server command
  if (cmd === 'serve') {
    const port = Number(parsed.flags.port || process.env.PORT || 4110);
    const dbPath =
      typeof parsed.flags.db === 'string'
        ? path.resolve(parsed.flags.db)
        : process.env.TOKRANK_DB_PATH || path.join(os.homedir(), '.tokrank', 'server.db');
    const passphrase =
      typeof parsed.flags.passphrase === 'string'
        ? parsed.flags.passphrase
        : process.env.TOKRANK_PASSPHRASE;
    startServer({ port, dbPath, passphrase });
    return;
  }

  // Auth / Group commands
  if (cmd === 'login') {
    await runLoginCommand({
      server: typeof parsed.flags.server === 'string' ? parsed.flags.server : parsed.positionals[1],
    });
    return;
  }

  if (cmd === 'leaderboard' || cmd === 'lb') {
    await runLeaderboardCommand({
      period: typeof parsed.flags.period === 'string' ? parsed.flags.period : 'all',
      client: typeof parsed.flags.client === 'string' ? parsed.flags.client : undefined,
      sort: typeof parsed.flags.sort === 'string' ? parsed.flags.sort : 'tokens',
      json: Boolean(parsed.flags.json),
    });
    return;
  }

  if (cmd === 'autosubmit') {
    const action = parsed.positionals[1] || 'status';
    const interval = Number(parsed.flags.interval || 30);
    runAutosubmitCommand(action, interval);
    return;
  }

  if (cmd === 'pricing') {
    const pricing = new PricingEngine();
    const res = await pricing.init({ forceRefresh: true });
    console.log(`${ANSI.green}✓ Pricing refreshed (${res.source} · ${res.modelCount} models cached)${ANSI.reset}`);
    return;
  }

  if (cmd === 'import') {
    const src = parsed.positionals[1];
    if (!src || !fs.existsSync(src)) {
      console.error(`Usage: ${ANSI.cyan}tokrank import <path/to/usage.csv|json>${ANSI.reset}`);
      process.exitCode = 1;
      return;
    }
    const importsDir = path.join(os.homedir(), '.tokrank', 'imports');
    fs.mkdirSync(importsDir, { recursive: true });
    const dest = path.join(importsDir, path.basename(src));
    fs.copyFileSync(src, dest);
    console.log(`${ANSI.green}✓ Imported ${path.basename(src)} into ${dest}${ANSI.reset}`);
    return;
  }

  const filter = buildFilter(parsed);
  const report = await runScanAndAggregate(filter);

  if (cmd === 'submit') {
    await runSubmitCommand(report, {
      dryRun: Boolean(parsed.flags['dry-run']),
      quiet: Boolean(parsed.flags.quiet),
    });
    return;
  }

  if (cmd === 'wrapped') {
    const cfg = loadConfig();
    console.log(renderTerminalWrapped(report, filter.year));
    if (typeof parsed.flags.output === 'string') {
      writeWrappedHtml(report, parsed.flags.output, cfg.username || os.userInfo().username, filter.year);
      console.log(`${ANSI.green}✓ Shareable HTML Wrapped saved to ${parsed.flags.output}${ANSI.reset}`);
    }
    return;
  }

  if (cmd === 'graph') {
    const payload = {
      generatedAt: report.generatedAt,
      totals: report.totals,
      streaks: report.streaks,
      tier: report.tier,
      daily: report.daily,
      hourly: report.hourly,
      clients: report.clients,
      models: report.models,
    };
    const json = JSON.stringify(payload, null, 2);
    if (typeof parsed.flags.output === 'string') {
      fs.writeFileSync(parsed.flags.output, json, 'utf8');
      console.log(`${ANSI.green}✓ Graph data exported to ${parsed.flags.output}${ANSI.reset}`);
    } else {
      console.log(json);
    }
    return;
  }

  if (parsed.flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const viewMap: Record<string, string> = {
    '': 'overview',
    tui: 'overview',
    overview: 'overview',
    models: 'models',
    clients: 'clients',
    agents: 'clients',
    daily: 'daily',
    hourly: 'hourly',
    monthly: 'monthly',
    projects: 'projects',
    sessions: 'sessions',
    stats: 'stats',
  };
  const view = viewMap[cmd] ?? 'overview';

  if (parsed.flags.light || !process.stdin.isTTY || !process.stdout.isTTY) {
    const cfg = loadConfig();
    console.log(
      renderLightReport(report, view, {
        theme: typeof parsed.flags.theme === 'string' ? parsed.flags.theme : cfg.theme || 'emerald',
        privacy: Boolean(parsed.flags.privacy || cfg.privacyMode),
      })
    );
    return;
  }

  await runInteractiveTui(report, view, () => runScanAndAggregate({ ...filter, noCache: true }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
