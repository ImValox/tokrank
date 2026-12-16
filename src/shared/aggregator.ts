import crypto from 'node:crypto';
import {
  addBreakdown,
  clientDisplayName,
  computeKardashevTier,
  emptyBreakdown,
  toLocalDateKey,
  toLocalMonthKey,
  totalTokensOf,
} from './format.js';
import type { PricingEngine } from './pricing.js';
import type {
  AggregatedReport,
  ClientSummary,
  DailySummary,
  HourlySummary,
  ModelSummary,
  MonthlySummary,
  ProjectSummary,
  ScanFilter,
  SessionSummary,
  StreakStats,
  SubmissionBucket,
  UnifiedMessage,
} from './types.js';
import type { ScanResult } from '../parsers/index.js';

function computeStreaks(daily: DailySummary[], hourly: HourlySummary[], totals: AggregatedReport['totals']): StreakStats {
  const activeDates = daily.filter((d) => d.totalTokens > 0).map((d) => d.date).sort();
  const activeSet = new Set(activeDates);

  let longestStreak = 0;
  let running = 0;
  let prevDayEpoch = -1;

  for (const dateStr of activeDates) {
    const epochDay = Math.floor(Date.parse(`${dateStr}T00:00:00Z`) / 86_400_000);
    if (prevDayEpoch >= 0 && epochDay === prevDayEpoch + 1) {
      running++;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevDayEpoch = epochDay;
  }

  // Current streak (counting back from today or yesterday)
  let currentStreak = 0;
  const now = new Date();
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!activeSet.has(toLocalDateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeSet.has(toLocalDateKey(cursor.getTime()))) {
    currentStreak++;
    cursor.setDate(cursor.getDate() - 1);
  }

  let peakDay: StreakStats['peakDay'] = null;
  for (const d of daily) {
    if (!peakDay || d.totalTokens > peakDay.totalTokens) {
      peakDay = { date: d.date, totalTokens: d.totalTokens, cost: d.cost };
    }
  }

  let peakHour: StreakStats['peakHour'] = null;
  for (const h of hourly) {
    if (h.totalTokens > 0 && (!peakHour || h.totalTokens > peakHour.totalTokens)) {
      peakHour = { hour: h.hour, totalTokens: h.totalTokens };
    }
  }

  const activeDays = activeDates.length;
  let totalDaysSpan = activeDays;
  if (activeDates.length >= 2) {
    const first = Date.parse(`${activeDates[0]}T00:00:00Z`);
    const last = Date.parse(`${activeDates[activeDates.length - 1]}T00:00:00Z`);
    totalDaysSpan = Math.max(1, Math.round((last - first) / 86_400_000) + 1);
  }

  const inputPlusCache = totals.input + totals.cacheRead;
  const cacheHitRatio = inputPlusCache > 0 ? totals.cacheRead / inputPlusCache : 0;
  const outputRatio = totals.totalTokens > 0 ? (totals.output + totals.reasoning) / totals.totalTokens : 0;

  return {
    currentStreak,
    longestStreak,
    activeDays,
    totalDaysSpan,
    peakDay,
    peakHour,
    avgDailyTokens: activeDays > 0 ? totals.totalTokens / activeDays : 0,
    avgDailyCost: activeDays > 0 ? totals.cost / activeDays : 0,
    cacheHitRatio,
    outputRatio,
  };
}

export function aggregateReport(
  scan: ScanResult,
  pricing: PricingEngine,
  filter: ScanFilter = {}
): AggregatedReport {
  const totals = {
    ...emptyBreakdown(),
    totalTokens: 0,
    cost: 0,
    messages: 0,
    sessions: 0,
  };

  const clientMap = new Map<
    string,
    {
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
      sessions: Set<string>;
      models: Set<string>;
    }
  >();

  const modelMap = new Map<
    string,
    {
      provider: string;
      clients: Set<string>;
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
    }
  >();

  const dailyMap = new Map<
    string,
    {
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
      clients: Record<string, number>;
      models: Record<string, number>;
    }
  >();

  const hourlyArr: HourlySummary[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    tokens: emptyBreakdown(),
    totalTokens: 0,
    cost: 0,
    messages: 0,
  }));

  const monthlyMap = new Map<
    string,
    {
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
      days: Set<string>;
    }
  >();

  const sessionMap = new Map<
    string,
    {
      sessionId: string;
      client: string;
      workspaceLabel: string;
      models: Set<string>;
      firstTs: number;
      lastTs: number;
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
    }
  >();

  const projectMap = new Map<
    string,
    {
      workspaceKey: string;
      workspaceLabel: string;
      clients: Set<string>;
      tokens: ReturnType<typeof emptyBreakdown>;
      cost: number;
      messages: number;
      sessions: Set<string>;
    }
  >();

  const bucketMap = new Map<string, SubmissionBucket>();
  const globalSessions = new Set<string>();
  const recentProofs: Array<{ ts: number; key: string }> = [];

  for (const msg of scan.messages) {
    const cost = pricing.computeCost(msg.model, msg.tokens, msg.cost);
    const msgTotal = totalTokensOf(msg.tokens);
    if (msgTotal <= 0) continue;

    const dateKey = toLocalDateKey(msg.timestampMs);
    const monthKey = toLocalMonthKey(msg.timestampMs);
    const hour = new Date(msg.timestampMs).getHours();
    const sessionKey = `${msg.client}:${msg.sessionId}`;
    globalSessions.add(sessionKey);
    if (msg.dedupKey) {
      recentProofs.push({ ts: msg.timestampMs, key: msg.dedupKey });
    }

    // Totals
    addBreakdown(totals, msg.tokens);
    totals.totalTokens += msgTotal;
    totals.cost += cost;
    totals.messages += 1;

    // Client
    let c = clientMap.get(msg.client);
    if (!c) {
      c = { tokens: emptyBreakdown(), cost: 0, messages: 0, sessions: new Set(), models: new Set() };
      clientMap.set(msg.client, c);
    }
    addBreakdown(c.tokens, msg.tokens);
    c.cost += cost;
    c.messages += 1;
    c.sessions.add(msg.sessionId);
    c.models.add(msg.model);

    // Model
    let m = modelMap.get(msg.model);
    if (!m) {
      m = { provider: msg.provider, clients: new Set(), tokens: emptyBreakdown(), cost: 0, messages: 0 };
      modelMap.set(msg.model, m);
    }
    addBreakdown(m.tokens, msg.tokens);
    m.cost += cost;
    m.messages += 1;
    m.clients.add(msg.client);

    // Daily
    let d = dailyMap.get(dateKey);
    if (!d) {
      d = { tokens: emptyBreakdown(), cost: 0, messages: 0, clients: {}, models: {} };
      dailyMap.set(dateKey, d);
    }
    addBreakdown(d.tokens, msg.tokens);
    d.cost += cost;
    d.messages += 1;
    d.clients[msg.client] = (d.clients[msg.client] ?? 0) + msgTotal;
    d.models[msg.model] = (d.models[msg.model] ?? 0) + msgTotal;

    // Hourly
    const h = hourlyArr[hour];
    addBreakdown(h.tokens, msg.tokens);
    h.totalTokens += msgTotal;
    h.cost += cost;
    h.messages += 1;

    // Monthly
    let mo = monthlyMap.get(monthKey);
    if (!mo) {
      mo = { tokens: emptyBreakdown(), cost: 0, messages: 0, days: new Set() };
      monthlyMap.set(monthKey, mo);
    }
    addBreakdown(mo.tokens, msg.tokens);
    mo.cost += cost;
    mo.messages += 1;
    mo.days.add(dateKey);

    // Sessions
    let s = sessionMap.get(sessionKey);
    if (!s) {
      s = {
        sessionId: msg.sessionId,
        client: msg.client,
        workspaceLabel: msg.workspaceLabel || 'Unassigned',
        models: new Set(),
        firstTs: msg.timestampMs,
        lastTs: msg.timestampMs,
        tokens: emptyBreakdown(),
        cost: 0,
        messages: 0,
      };
      sessionMap.set(sessionKey, s);
    }
    addBreakdown(s.tokens, msg.tokens);
    s.cost += cost;
    s.messages += 1;
    s.models.add(msg.model);
    if (msg.timestampMs < s.firstTs) s.firstTs = msg.timestampMs;
    if (msg.timestampMs > s.lastTs) s.lastTs = msg.timestampMs;

    // Projects
    const wsKey = msg.workspaceKey || 'unassigned';
    const wsLabel = msg.workspaceLabel || 'Unassigned';
    let p = projectMap.get(wsKey);
    if (!p) {
      p = {
        workspaceKey: wsKey,
        workspaceLabel: wsLabel,
        clients: new Set(),
        tokens: emptyBreakdown(),
        cost: 0,
        messages: 0,
        sessions: new Set(),
      };
      projectMap.set(wsKey, p);
    }
    addBreakdown(p.tokens, msg.tokens);
    p.cost += cost;
    p.messages += 1;
    p.clients.add(msg.client);
    p.sessions.add(sessionKey);

    // Submission bucket (date + client + model)
    const bKey = `${dateKey}\u0000${msg.client}\u0000${msg.model}`;
    let b = bucketMap.get(bKey);
    if (!b) {
      b = {
        date: dateKey,
        client: msg.client,
        provider: msg.provider,
        model: msg.model,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        cost: 0,
        messages: 0,
      };
      bucketMap.set(bKey, b);
    }
    b.input += msg.tokens.input;
    b.output += msg.tokens.output;
    b.cacheRead += msg.tokens.cacheRead;
    b.cacheWrite += msg.tokens.cacheWrite;
    b.reasoning += msg.tokens.reasoning;
    b.cost += cost;
    b.messages += 1;
  }

  totals.sessions = globalSessions.size;

  const clients: ClientSummary[] = [...clientMap.entries()]
    .map(([client, v]) => {
      const totalTokens = totalTokensOf(v.tokens);
      return {
        client,
        displayName: clientDisplayName(client),
        tokens: v.tokens,
        totalTokens,
        cost: v.cost,
        messages: v.messages,
        sessions: v.sessions.size,
        models: [...v.models].sort(),
        sharePct: totals.totalTokens > 0 ? (totalTokens / totals.totalTokens) * 100 : 0,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const models: ModelSummary[] = [...modelMap.entries()]
    .map(([model, v]) => {
      const totalTokens = totalTokensOf(v.tokens);
      return {
        model,
        provider: v.provider,
        clients: [...v.clients].sort(),
        tokens: v.tokens,
        totalTokens,
        cost: v.cost,
        messages: v.messages,
        sharePct: totals.totalTokens > 0 ? (totalTokens / totals.totalTokens) * 100 : 0,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  // Daily with quantile-based 0..4 contribution intensity
  const rawDaily = [...dailyMap.entries()]
    .map(([date, v]) => ({
      date,
      tokens: v.tokens,
      totalTokens: totalTokensOf(v.tokens),
      cost: v.cost,
      messages: v.messages,
      clients: v.clients,
      models: v.models,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const nonZeroTotals = rawDaily.map((d) => d.totalTokens).filter((n) => n > 0).sort((a, b) => a - b);
  const q = (pct: number) =>
    nonZeroTotals.length > 0
      ? nonZeroTotals[Math.min(nonZeroTotals.length - 1, Math.floor(nonZeroTotals.length * pct))]
      : 0;
  const q1 = q(0.25);
  const q2 = q(0.5);
  const q3 = q(0.75);

  const daily: DailySummary[] = rawDaily.map((d) => {
    let intensity: 0 | 1 | 2 | 3 | 4 = 0;
    if (d.totalTokens > 0) {
      if (d.totalTokens <= q1) intensity = 1;
      else if (d.totalTokens <= q2) intensity = 2;
      else if (d.totalTokens <= q3) intensity = 3;
      else intensity = 4;
    }
    return { ...d, intensity };
  });

  const monthly: MonthlySummary[] = [...monthlyMap.entries()]
    .map(([month, v]) => ({
      month,
      tokens: v.tokens,
      totalTokens: totalTokensOf(v.tokens),
      cost: v.cost,
      messages: v.messages,
      activeDays: v.days.size,
    }))
    .sort((a, b) => b.month.localeCompare(a.month));

  const sessions: SessionSummary[] = [...sessionMap.values()]
    .map((s) => ({
      sessionId: s.sessionId,
      client: s.client,
      workspaceLabel: s.workspaceLabel,
      models: [...s.models].sort(),
      firstTimestampMs: s.firstTs,
      lastTimestampMs: s.lastTs,
      tokens: s.tokens,
      totalTokens: totalTokensOf(s.tokens),
      cost: s.cost,
      messages: s.messages,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const projects: ProjectSummary[] = [...projectMap.values()]
    .map((p) => ({
      workspaceKey: p.workspaceKey,
      workspaceLabel: p.workspaceLabel,
      clients: [...p.clients].sort(),
      tokens: p.tokens,
      totalTokens: totalTokensOf(p.tokens),
      cost: p.cost,
      messages: p.messages,
      sessions: p.sessions.size,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const streaks = computeStreaks(daily, hourlyArr, totals);
  const tier = computeKardashevTier(totals.totalTokens);

  // Take up to 400 most recent responseId fingerprints (truncated SHA-256 — irreversible, zero PII)
  recentProofs.sort((a, b) => b.ts - a.ts);
  const proofSet = new Set<string>();
  for (const item of recentProofs) {
    if (proofSet.size >= 400) break;
    const h = crypto.createHash('sha256').update(`tokrank-proof:v1:${item.key}`).digest('hex').slice(0, 20);
    proofSet.add(h);
  }

  return {
    generatedAt: new Date().toISOString(),
    filter,
    totals,
    streaks,
    tier,
    clients,
    models,
    daily,
    hourly: hourlyArr,
    monthly,
    sessions,
    projects,
    buckets: [...bucketMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    proofHashes: [...proofSet],
    scanStats: {
      filesScanned: scan.filesScanned,
      filesCached: scan.filesCached,
      durationMs: scan.durationMs,
      detectedClients: scan.detectedClients,
    },
  };
}
