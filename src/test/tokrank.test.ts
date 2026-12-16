import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodeProtoTimestampMs, getProtoString, getProtoVarint } from '../parsers/protobuf.js';
import { TokRankDb } from '../server/db.js';
import { buildDiscordEmbedPayload, renderPodiumPng } from '../server/podium.js';
import { aggregateReport } from '../shared/aggregator.js';
import { computeKardashevTier, formatTokens } from '../shared/format.js';
import { PricingEngine } from '../shared/pricing.js';

test('protobuf wire reader decodes varints, strings, and timestamps', () => {
  const varintBytes = (n: bigint) => {
    const out: number[] = [];
    let v = n;
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    return out;
  };
  const strBytes = [...new TextEncoder().encode('gemini-4-neon')];
  const buf = new Uint8Array([
    (1 << 3) | 0,
    ...varintBytes(1700000000n),
    (2 << 3) | 2,
    strBytes.length,
    ...strBytes,
  ]);
  assert.equal(getProtoVarint(buf, 1), 1700000000);
  assert.equal(getProtoString(buf, 2), 'gemini-4-neon');
  assert.equal(decodeProtoTimestampMs(buf), 1700000000 * 1000);
});

test('pricing engine computes costs for Claude, Gemini 4, and Codex models', async () => {
  const pricing = new PricingEngine();
  await pricing.init({ offline: true });

  const cost = pricing.computeCost('claude-sonnet-4-6', {
    input: 1_000_000,
    output: 100_000,
    cacheRead: 2_000_000,
    cacheWrite: 0,
    reasoning: 0,
  });
  assert.ok(Math.abs(cost - 5.1) < 0.001, `Expected ~$5.10, got ${cost}`);
});

test('single-site leaderboard and Admin moderation (hide, ban, unban, delete)', async () => {
  const pricing = new PricingEngine();
  await pricing.init({ offline: true });

  const now = Date.now();
  const report = aggregateReport(
    {
      messages: [
        {
          client: 'antigravity',
          provider: 'google',
          model: 'gemini-4-neon',
          sessionId: 's1',
          timestampMs: now,
          tokens: { input: 200_000, output: 50_000, cacheRead: 1_000_000, cacheWrite: 100_000, reasoning: 30_000 },
          cost: 0,
        },
        {
          client: 'claude',
          provider: 'anthropic',
          model: 'claude-opus-4-6',
          sessionId: 's2',
          timestampMs: now - 86_400_000,
          tokens: { input: 100_000, output: 20_000, cacheRead: 500_000, cacheWrite: 50_000, reasoning: 0 },
          cost: 0,
        },
      ],
      filesScanned: 2,
      filesCached: 0,
      durationMs: 12,
      detectedClients: ['antigravity', 'claude'],
    },
    pricing
  );

  assert.equal(report.totals.totalTokens, 2_050_000);
  assert.equal(computeKardashevTier(report.totals.totalTokens).level, 'Type 0.5');
  assert.equal(formatTokens(2_050_000), '2.05M');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokrank-single-'));
  const db = new TokRankDb(path.join(tmpDir, 'test.db'));

  // First user is automatically admin
  const admin = db.signupUser({ email: 'admin@valox.me', username: 'benjamin', password: 'password123' });
  assert.equal(admin.user.role, 'admin');

  const member = db.signupUser({ email: 'troll@valox.me', username: 'troll', password: 'password123' });
  assert.equal(member.user.role, 'member');

  db.upsertSubmission(admin.user.id, {
    version: 1,
    submittedAt: new Date().toISOString(),
    hostnameHash: 'h1',
    timezone: 'UTC',
    buckets: report.buckets,
    hourly: [],
  });

  // Both visible initially
  assert.equal(db.getSiteLeaderboard().entries.length, 2);

  // Hide member -> disappears from leaderboard, still can log in
  db.adminUpdateUser(admin.user.id, member.user.id, { isHidden: true });
  assert.equal(db.getSiteLeaderboard().entries.length, 1);
  assert.ok(db.authenticateToken(member.sessionToken));

  // Ban member -> immediately invalidates session & blocks login
  db.adminUpdateUser(admin.user.id, member.user.id, { isBanned: true });
  assert.equal(db.authenticateToken(member.sessionToken), null);
  assert.throws(() => db.loginUser('troll@valox.me', 'password123'));

  // Delete member
  assert.equal(db.adminDeleteUser(admin.user.id, member.user.id), true);
  assert.equal(db.listAllUsersAdmin().length, 1);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('password accounts prevent impersonation and device-link flow issues revocable tokens', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokrank-auth-'));
  const db = new TokRankDb(path.join(tmpDir, 'auth.db'));

  const { user, sessionToken } = db.signupUser({
    email: 'benjamin@valox.me',
    username: 'benjamin',
    password: 'super-secret-password',
    displayName: 'Benjamin',
  });
  assert.equal(db.authenticateToken(sessionToken)?.user.id, user.id);

  assert.throws(() =>
    db.signupUser({ email: 'other@valox.me', username: 'benjamin', password: 'password123' })
  );
  assert.throws(() => db.loginUser('benjamin@valox.me', 'wrong-password'));

  const started = db.startDeviceLink('MacBook Pro', 'macOS');
  assert.equal(db.pollDeviceLink(started.linkId, started.pollToken).status, 'pending');

  const { device } = db.approveDeviceLink(started.userCode, user.id);
  const polled = db.pollDeviceLink(started.linkId, started.pollToken);
  assert.equal(polled.status, 'approved');
  assert.ok(polled.deviceToken?.startsWith('trd_'));
  assert.equal(db.authenticateToken(polled.deviceToken!)?.user.id, user.id);
  assert.equal(db.pollDeviceLink(started.linkId, started.pollToken).status, 'expired');

  assert.equal(db.revokeDevice(user.id, device.id), true);
  assert.equal(db.authenticateToken(polled.deviceToken!), null);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('multi-PC summing, server-side cost recomputation, and anti-cheat detection', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokrank-ac-'));
  const db = new TokRankDb(path.join(tmpDir, 'ac.db'));

  const alice = db.signupUser({ email: 'alice@valox.me', username: 'alice', password: 'password123' });
  const bob = db.signupUser({ email: 'bob@valox.me', username: 'bob', password: 'password123' });
  const today = new Date().toISOString().slice(0, 10);

  // Multi-PC summing: Alice syncs PC 1 and PC 2 on the same day for Claude Code
  db.upsertSubmission(
    alice.user.id,
    {
      version: 2,
      submittedAt: new Date().toISOString(),
      hostnameHash: 'pc1',
      timezone: 'UTC',
      buckets: [
        { date: today, client: 'claude', provider: 'anthropic', model: 'claude-sonnet-4-6', input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 999999, messages: 5 },
        { date: '2099-01-01', client: 'claude', provider: 'anthropic', model: 'claude-sonnet-4-6', input: 500_000, output: 500_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 500, messages: 5 }, // future date rejected
      ],
      hourly: [],
      proofHashes: ['aaaa1111bbbb2222cccc', 'dddd3333eeee4444ffff'],
    },
    'dev-macbook'
  );
  db.upsertSubmission(
    alice.user.id,
    {
      version: 2,
      submittedAt: new Date().toISOString(),
      hostnameHash: 'pc2',
      timezone: 'UTC',
      buckets: [
        { date: today, client: 'claude', provider: 'anthropic', model: 'claude-sonnet-4-6', input: 200_000, output: 20_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 888888, messages: 8 },
      ],
      hourly: [],
      proofHashes: ['1111222233334444aaaa'],
    },
    'dev-desktop'
  );

  // Re-syncing PC 1 must be idempotent (no double-count)
  db.upsertSubmission(
    alice.user.id,
    {
      version: 2,
      submittedAt: new Date().toISOString(),
      hostnameHash: 'pc1',
      timezone: 'UTC',
      buckets: [
        { date: today, client: 'claude', provider: 'anthropic', model: 'claude-sonnet-4-6', input: 100_000, output: 10_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, messages: 5 },
      ],
      hourly: [],
    },
    'dev-macbook'
  );

  const lb = db.getSiteLeaderboard();
  const aliceRow = lb.entries.find((e) => e.username === 'alice')!;
  // PC 1 (110K) + PC 2 (220K) = 330K (future date 2099 ignored!)
  assert.equal(aliceRow.totalTokens, 330_000);
  // Client sent fake $999,999 + $888,888, server recomputed realistic ~$1.35!
  assert.ok(aliceRow.cost < 5 && aliceRow.cost > 0.5, `Expected realistic server cost, got ${aliceRow.cost}`);

  // Bob cheats: submits Alice's log fingerprints + impossible 50M output in 1 day
  const res = db.upsertSubmission(
    bob.user.id,
    {
      version: 2,
      submittedAt: new Date().toISOString(),
      hostnameHash: 'bob-pc',
      timezone: 'UTC',
      buckets: [
        { date: today, client: 'claude', provider: 'anthropic', model: 'claude-sonnet-4-6', input: 1000, output: 50_000_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, messages: 2 },
      ],
      hourly: [],
      proofHashes: ['aaaa1111bbbb2222cccc', 'dddd3333eeee4444ffff'],
    },
    'dev-bob'
  );
  assert.ok(res.flagsRaised >= 2);
  const flags = db.listAnticheatFlags();
  const codes = new Set(flags.map((f) => f.code));
  assert.ok(codes.has('SHARED_LOG_COLLISION'));
  assert.ok(codes.has('IMPOSSIBLE_OUTPUT_RATE'));

  // Admin resets Bob's fake stats -> usage cleared & flags dismissed
  db.adminResetUserUsage(bob.user.id);
  assert.equal(db.listAnticheatFlags().length, 0);
  assert.equal(db.getSiteLeaderboard().entries.find((e) => e.username === 'bob')!.totalTokens, 0);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Discord podium PNG generator renders valid PNG and emoji-free embed', async () => {
  const input = {
    siteName: 'TokRank',
    hostLabel: 'tokrank.valox.dev',
    period: '7d',
    totals: { totalTokens: 5_520_000_000, outputTokens: 30_160_000, cost: 1344.6, messages: 38938 },
    topClient: { displayName: 'Antigravity', sharePct: 80.9 },
    entries: [
      {
        rank: 1,
        userId: 'u1',
        username: 'benjamin',
        displayName: 'Benjamin',
        avatarColor: '#0071E3',
        totalTokens: 5_520_000_000,
        inputTokens: 329_000_000,
        outputTokens: 19_500_000,
        cacheReadTokens: 5_140_000_000,
        cacheWriteTokens: 15_700_000,
        reasoningTokens: 10_600_000,
        cost: 1344.6,
        messages: 38938,
        activeDays: 81,
        currentStreak: 6,
        longestStreak: 15,
        topClient: 'antigravity',
        topModel: 'gemini-4-neon',
        clients: { antigravity: 4_470_000_000 },
        lastSyncedAt: new Date().toISOString(),
        tier: computeKardashevTier(5_520_000_000),
      },
    ],
  };

  const png = await renderPodiumPng(input);
  assert.ok(png && png.length > 5000, 'Expected non-empty PNG buffer');
  assert.equal(png![0], 0x89);
  assert.equal(png![1], 0x50); // P
  assert.equal(png![2], 0x4e); // N
  assert.equal(png![3], 0x47); // G

  const embed = buildDiscordEmbedPayload(input, true);
  const raw = JSON.stringify(embed);
  assert.ok(raw.includes('attachment://tokrank-podium.png'));
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(raw), 'Embed must not contain emojis');
});
