import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  clientDisplayName,
  computeKardashevTier,
  toLocalDateKey,
} from '../shared/format.js';
import { PricingEngine } from '../shared/pricing.js';
import type { LeaderboardEntry, SubmissionPayload } from '../shared/types.js';

const AVATAR_PALETTE = [
  '#0071E3', '#5E6AD2', '#059669', '#D97706', '#DC2626',
  '#7C3AED', '#0891B2', '#DB2777', '#4F46E5', '#2563EB',
];

const MAX_BUCKETS_PER_SUBMISSION = 5000;
const MIN_VALID_DATE = '2023-01-01';

export interface DbUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarColor: string;
  role: 'admin' | 'member';
  isHidden: boolean;
  isBanned: boolean;
  isDemo: boolean;
  createdAt: string;
  lastSyncedAt: string | null;
}

export interface SiteSettings {
  siteName: string;
  registrationOpen: boolean;
  webhookUrl: string | null;
}

export interface DbDevice {
  id: string;
  userId: string;
  deviceName: string;
  os: string;
  createdAt: string;
  lastSyncedAt: string | null;
  revokedAt: string | null;
}

export interface DeviceLinkRequest {
  id: string;
  userCode: string;
  deviceName: string;
  os: string;
  status: 'pending' | 'approved' | 'expired' | 'consumed';
  expiresAt: string;
  approvedUserId: string | null;
}

export interface AnticheatFlag {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  deviceKey: string;
  severity: 'high' | 'medium';
  code: string;
  reason: string;
  status: 'open' | 'dismissed';
  createdAt: string;
}

export interface AdminUserRow extends DbUser {
  totalTokens: number;
  cost: number;
  deviceCount: number;
  openFlags: number;
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hashHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function generateCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function periodStartDate(period: string): string | null {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'today') return toLocalDateKey(d.getTime());
  if (period === '7d' || period === 'week') {
    d.setDate(d.getDate() - 6);
    return toLocalDateKey(d.getTime());
  }
  if (period === '30d' || period === 'month') {
    d.setDate(d.getDate() - 29);
    return toLocalDateKey(d.getTime());
  }
  if (period === 'year') {
    return `${now.getFullYear()}-01-01`;
  }
  return null;
}

function maxAllowedDateUtc(): string {
  const d = new Date(Date.now() + 36 * 60 * 60 * 1000); // allow +1 day for UTC+14 timezones
  return d.toISOString().slice(0, 10);
}

function daysAgoDate(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function computeDateStreaks(dates: string[]): { currentStreak: number; longestStreak: number } {
  const sorted = [...new Set(dates)].sort();
  if (sorted.length === 0) return { currentStreak: 0, longestStreak: 0 };

  let longest = 0;
  let running = 0;
  let prev = -1;
  for (const s of sorted) {
    const day = Math.floor(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
    running = prev >= 0 && day === prev + 1 ? running + 1 : 1;
    if (running > longest) longest = running;
    prev = day;
  }

  const activeSet = new Set(sorted);
  let current = 0;
  const now = new Date();
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!activeSet.has(toLocalDateKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeSet.has(toLocalDateKey(cursor.getTime()))) {
    current++;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { currentStreak: current, longestStreak: longest };
}

export class TokRankDb {
  private db: DatabaseSync;
  public pricing: PricingEngine;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.pricing = new PricingEngine();
    // Load local pricing cache / built-in table immediately; background refresh can happen asynchronously
    void this.pricing.init({ offline: true });
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS site_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT UNIQUE,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        avatar_color TEXT NOT NULL,
        api_token_hash TEXT UNIQUE,
        role TEXT NOT NULL DEFAULT 'member',
        is_hidden INTEGER NOT NULL DEFAULT 0,
        is_banned INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_synced_at TEXT
      );

      CREATE TABLE IF NOT EXISTS web_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_name TEXT NOT NULL,
        os TEXT NOT NULL DEFAULT 'unknown',
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        last_synced_at TEXT,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS device_link_requests (
        id TEXT PRIMARY KEY,
        user_code TEXT NOT NULL UNIQUE,
        poll_token_hash TEXT NOT NULL UNIQUE,
        device_name TEXT NOT NULL,
        os TEXT NOT NULL DEFAULT 'unknown',
        status TEXT NOT NULL DEFAULT 'pending',
        approved_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        minted_device_token TEXT,
        minted_device_id TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_usage (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL DEFAULT 'default',
        date TEXT NOT NULL,
        client TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, device_key, date, client, model)
      );

      CREATE INDEX IF NOT EXISTS idx_daily_usage_date ON daily_usage(date);
      CREATE INDEX IF NOT EXISTS idx_daily_usage_user_date ON daily_usage(user_id, date);

      CREATE TABLE IF NOT EXISTS hourly_usage (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL DEFAULT 'default',
        hour INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        messages INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, device_key, hour)
      );

      CREATE TABLE IF NOT EXISTS submission_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL,
        buckets_count INTEGER NOT NULL,
        delta_tokens INTEGER NOT NULL,
        delta_output INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_submission_logs_user_dev ON submission_logs(user_id, device_key, created_at);

      CREATE TABLE IF NOT EXISTS response_fingerprints (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL,
        first_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS anticheat_flags (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_key TEXT NOT NULL,
        severity TEXT NOT NULL,
        code TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_anticheat_flags_status ON anticheat_flags(status, created_at);
    `);

    this.runMigrations();
  }

  private runMigrations(): void {
    // 1. User column migrations
    const userCols = new Set(
      (this.db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!userCols.has('email')) {
      this.db.exec('ALTER TABLE users ADD COLUMN email TEXT');
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');
    }
    if (!userCols.has('password_hash')) {
      this.db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
    }
    if (!userCols.has('role')) {
      this.db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
    }
    if (!userCols.has('is_hidden')) {
      this.db.exec('ALTER TABLE users ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0');
    }
    if (!userCols.has('is_banned')) {
      this.db.exec('ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0');
    }

    // 2. Migrate daily_usage to include `device_key` in PRIMARY KEY (multi-PC summing!)
    const duCols = new Set(
      (this.db.prepare('PRAGMA table_info(daily_usage)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!duCols.has('device_key')) {
      this.db.exec(`
        BEGIN;
        CREATE TABLE daily_usage_v2 (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_key TEXT NOT NULL DEFAULT 'default',
          date TEXT NOT NULL,
          client TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cache_read_tokens INTEGER NOT NULL DEFAULT 0,
          cache_write_tokens INTEGER NOT NULL DEFAULT 0,
          reasoning_tokens INTEGER NOT NULL DEFAULT 0,
          cost REAL NOT NULL DEFAULT 0,
          messages INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, device_key, date, client, model)
        );
        INSERT INTO daily_usage_v2 (
          user_id, device_key, date, client, provider, model,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
          cost, messages, updated_at
        )
        SELECT user_id, 'default', date, client, provider, model,
               input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
               cost, messages, updated_at
        FROM daily_usage;
        DROP TABLE daily_usage;
        ALTER TABLE daily_usage_v2 RENAME TO daily_usage;
        CREATE INDEX IF NOT EXISTS idx_daily_usage_date ON daily_usage(date);
        CREATE INDEX IF NOT EXISTS idx_daily_usage_user_date ON daily_usage(user_id, date);
        COMMIT;
      `);
    }

    // 3. Migrate hourly_usage to include `device_key` in PRIMARY KEY
    const huCols = new Set(
      (this.db.prepare('PRAGMA table_info(hourly_usage)').all() as Array<{ name: string }>).map((c) => c.name)
    );
    if (!huCols.has('device_key')) {
      this.db.exec(`
        BEGIN;
        CREATE TABLE hourly_usage_v2 (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          device_key TEXT NOT NULL DEFAULT 'default',
          hour INTEGER NOT NULL,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cost REAL NOT NULL DEFAULT 0,
          messages INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (user_id, device_key, hour)
        );
        INSERT INTO hourly_usage_v2 (user_id, device_key, hour, total_tokens, output_tokens, cost, messages)
        SELECT user_id, 'default', hour, total_tokens, output_tokens, cost, messages FROM hourly_usage;
        DROP TABLE hourly_usage;
        ALTER TABLE hourly_usage_v2 RENAME TO hourly_usage;
        COMMIT;
      `);
    }

    // Ensure at least one real admin exists
    const adminRow = this.db
      .prepare("SELECT id FROM users WHERE role = 'admin' AND is_demo = 0 LIMIT 1")
      .get() as { id?: string } | undefined;
    if (!adminRow) {
      const firstUser = this.db
        .prepare('SELECT id FROM users WHERE is_demo = 0 ORDER BY created_at ASC LIMIT 1')
        .get() as { id?: string } | undefined;
      if (firstUser?.id) {
        this.db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(firstUser.id);
      }
    }

    this.db.prepare("INSERT OR IGNORE INTO site_settings (key, value) VALUES ('site_name', 'TokRank')").run();
    this.db.prepare("INSERT OR IGNORE INTO site_settings (key, value) VALUES ('registration_open', '1')").run();
  }

  /** Periodic cleanup of expired sessions & unpicked device link tokens */
  cleanupExpiredAuth(): void {
    const now = new Date().toISOString();
    try {
      this.db.prepare('DELETE FROM web_sessions WHERE expires_at <= ?').run(now);
      this.db
        .prepare("DELETE FROM device_link_requests WHERE expires_at <= ? OR status = 'consumed'")
        .run(now);
    } catch {
      // ignore
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  private mapUser(row: Record<string, any>): DbUser {
    return {
      id: row.id,
      email: row.email ?? `${row.username}@local`,
      username: row.username,
      displayName: row.display_name,
      avatarColor: row.avatar_color,
      role: row.role === 'admin' ? 'admin' : 'member',
      isHidden: Boolean(row.is_hidden),
      isBanned: Boolean(row.is_banned),
      isDemo: Boolean(row.is_demo),
      createdAt: row.created_at,
      lastSyncedAt: row.last_synced_at ?? null,
    };
  }

  // ==================== SITE SETTINGS ====================

  getSiteSettings(): SiteSettings {
    const rows = this.db.prepare('SELECT key, value FROM site_settings').all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    return {
      siteName: map.get('site_name') || 'TokRank',
      registrationOpen: map.get('registration_open') !== '0',
      webhookUrl: map.get('webhook_url') || null,
    };
  }

  updateSiteSettings(patch: Partial<SiteSettings>): SiteSettings {
    const upsert = this.db.prepare('INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)');
    if (patch.siteName !== undefined) {
      upsert.run('site_name', patch.siteName.trim().slice(0, 60) || 'TokRank');
    }
    if (patch.registrationOpen !== undefined) {
      upsert.run('registration_open', patch.registrationOpen ? '1' : '0');
    }
    if (patch.webhookUrl !== undefined) {
      if (patch.webhookUrl) upsert.run('webhook_url', patch.webhookUrl.trim());
      else this.db.prepare("DELETE FROM site_settings WHERE key = 'webhook_url'").run();
    }
    return this.getSiteSettings();
  }

  // ==================== AUTH & USERS ====================

  authenticateToken(token: string): { user: DbUser; authType: 'session' | 'device' | 'legacy'; deviceId?: string } | null {
    if (!token) return null;
    const hash = hashToken(token);

    const sess = this.db
      .prepare(
        `SELECT u.*, s.expires_at
         FROM web_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(hash) as Record<string, any> | undefined;
    if (sess) {
      if (sess.is_banned) return null;
      if (Date.parse(sess.expires_at) > Date.now()) {
        return { user: this.mapUser(sess), authType: 'session' };
      }
      this.db.prepare('DELETE FROM web_sessions WHERE token_hash = ?').run(hash);
      return null;
    }

    const dev = this.db
      .prepare(
        `SELECT u.*, d.id AS device_id
         FROM devices d
         JOIN users u ON u.id = d.user_id
         WHERE d.token_hash = ? AND d.revoked_at IS NULL`
      )
      .get(hash) as Record<string, any> | undefined;
    if (dev) {
      if (dev.is_banned) return null;
      return { user: this.mapUser(dev), authType: 'device', deviceId: dev.device_id };
    }

    const legacy = this.db
      .prepare('SELECT * FROM users WHERE api_token_hash = ?')
      .get(hash) as Record<string, any> | undefined;
    if (legacy && !legacy.is_banned) {
      return { user: this.mapUser(legacy), authType: 'legacy' };
    }

    return null;
  }

  getUserById(id: string): DbUser | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, any> | undefined;
    return row ? this.mapUser(row) : null;
  }

  getUserByUsername(username: string): DbUser | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE username = ?')
      .get(username.toLowerCase()) as Record<string, any> | undefined;
    return row ? this.mapUser(row) : null;
  }

  getUserByEmail(email: string): DbUser | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ?')
      .get(email.trim().toLowerCase()) as Record<string, any> | undefined;
    return row ? this.mapUser(row) : null;
  }

  createWebSession(userId: string): { sessionToken: string; expiresAt: string } {
    const id = crypto.randomUUID();
    const sessionToken = `trs_${crypto.randomBytes(28).toString('hex')}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    this.db
      .prepare('INSERT INTO web_sessions (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, userId, hashToken(sessionToken), now.toISOString(), expiresAt);
    return { sessionToken, expiresAt };
  }

  deleteWebSession(token: string): void {
    this.db.prepare('DELETE FROM web_sessions WHERE token_hash = ?').run(hashToken(token));
  }

  signupUser(input: {
    email: string;
    username: string;
    password: string;
    displayName?: string;
  }): { user: DbUser; sessionToken: string } {
    const settings = this.getSiteSettings();
    const realUserCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_demo = 0').get() as { c: number }).c
    );
    if (!settings.registrationOpen && realUserCount > 0) {
      throw new Error('Les inscriptions sont actuellement fermées par un administrateur.');
    }

    const email = input.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Adresse email invalide.');
    }
    const username = input.username.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (username.length < 2 || username.length > 32) {
      throw new Error('Le pseudo doit contenir entre 2 et 32 caractères (lettres, chiffres, _, -).');
    }
    if (!input.password || input.password.length < 6) {
      throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
    }
    if (this.getUserByEmail(email)) {
      throw new Error('Un compte existe déjà avec cet email.');
    }
    if (this.getUserByUsername(username)) {
      throw new Error(`Le pseudo "@${username}" est déjà pris.`);
    }

    const id = crypto.randomUUID();
    const displayName = (input.displayName || username).trim().slice(0, 48);
    const avatarColor = AVATAR_PALETTE[Math.floor(Math.random() * AVATAR_PALETTE.length)];
    const now = new Date().toISOString();
    const role: 'admin' | 'member' = realUserCount === 0 ? 'admin' : 'member';
    const pwHash = hashPassword(input.password);
    const legacyTok = `tr_${crypto.randomBytes(24).toString('hex')}`;

    this.db
      .prepare(
        `INSERT INTO users (id, email, username, display_name, password_hash, avatar_color, api_token_hash, role, is_hidden, is_banned, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`
      )
      .run(id, email, username, displayName, pwHash, avatarColor, hashToken(legacyTok), role, now);

    const user: DbUser = {
      id,
      email,
      username,
      displayName,
      avatarColor,
      role,
      isHidden: false,
      isBanned: false,
      isDemo: false,
      createdAt: now,
      lastSyncedAt: null,
    };
    const { sessionToken } = this.createWebSession(id);
    return { user, sessionToken };
  }

  loginUser(identifier: string, password: string): { user: DbUser; sessionToken: string } {
    const clean = identifier.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT * FROM users WHERE LOWER(email) = ? OR username = ?')
      .get(clean, clean) as Record<string, any> | undefined;

    if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
      throw new Error('Email/pseudo ou mot de passe incorrect.');
    }
    if (row.is_banned) {
      throw new Error('Ce compte a été banni par un administrateur.');
    }
    const user = this.mapUser(row);
    const { sessionToken } = this.createWebSession(user.id);
    return { user, sessionToken };
  }

  setUserCredentials(userId: string, email: string, password: string, makeAdmin = false): void {
    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Adresse email invalide.');
    }
    if (password.length < 6) {
      throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
    }
    if (makeAdmin) {
      this.db
        .prepare("UPDATE users SET email = ?, password_hash = ?, role = 'admin' WHERE id = ?")
        .run(cleanEmail, hashPassword(password), userId);
    } else {
      this.db
        .prepare('UPDATE users SET email = ?, password_hash = ? WHERE id = ?')
        .run(cleanEmail, hashPassword(password), userId);
    }
  }

  createUser(usernameRaw: string, displayNameRaw?: string, isDemo = false): { user: DbUser; apiToken: string } {
    const username = usernameRaw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (username.length < 2 || username.length > 32) {
      throw new Error('Username must be 2–32 characters.');
    }
    if (this.getUserByUsername(username)) {
      throw new Error(`Username "@${username}" is already taken.`);
    }

    const id = crypto.randomUUID();
    const apiToken = `tr_${crypto.randomBytes(24).toString('hex')}`;
    const displayName = (displayNameRaw || username).trim().slice(0, 48);
    const avatarColor = AVATAR_PALETTE[Math.floor(Math.random() * AVATAR_PALETTE.length)];
    const now = new Date().toISOString();
    const realCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_demo = 0').get() as { c: number }).c
    );
    const role: 'admin' | 'member' = !isDemo && realCount === 0 ? 'admin' : 'member';

    this.db
      .prepare(
        'INSERT INTO users (id, email, username, display_name, avatar_color, api_token_hash, role, is_hidden, is_banned, is_demo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)'
      )
      .run(id, `${username}@tokrank.local`, username, displayName, avatarColor, hashToken(apiToken), role, isDemo ? 1 : 0, now);

    return {
      user: {
        id,
        email: `${username}@tokrank.local`,
        username,
        displayName,
        avatarColor,
        role,
        isHidden: false,
        isBanned: false,
        isDemo,
        createdAt: now,
        lastSyncedAt: null,
      },
      apiToken,
    };
  }

  // ==================== ADMIN MODERATION & ANTI-CHEAT ====================

  listAllUsersAdmin(): AdminUserRow[] {
    const rows = this.db
      .prepare(
        `SELECT u.*,
          COALESCE((SELECT SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens + reasoning_tokens) FROM daily_usage du WHERE du.user_id = u.id), 0) AS total_tokens,
          COALESCE((SELECT SUM(cost) FROM daily_usage du WHERE du.user_id = u.id), 0) AS total_cost,
          (SELECT COUNT(*) FROM devices d WHERE d.user_id = u.id AND d.revoked_at IS NULL) AS device_count,
          (SELECT COUNT(*) FROM anticheat_flags f WHERE f.user_id = u.id AND f.status = 'open') AS open_flags
         FROM users u
         ORDER BY open_flags DESC, u.is_demo ASC, total_tokens DESC, u.created_at ASC`
      )
      .all() as Array<Record<string, any>>;

    return rows.map((r) => ({
      ...this.mapUser(r),
      totalTokens: Number(r.total_tokens) || 0,
      cost: Number(r.total_cost) || 0,
      deviceCount: Number(r.device_count) || 0,
      openFlags: Number(r.open_flags) || 0,
    }));
  }

  listAnticheatFlags(includeDismissed = false): AnticheatFlag[] {
    const rows = this.db
      .prepare(
        `SELECT f.*, u.username, u.display_name
         FROM anticheat_flags f
         JOIN users u ON u.id = f.user_id
         ${includeDismissed ? '' : "WHERE f.status = 'open'"}
         ORDER BY CASE f.severity WHEN 'high' THEN 0 ELSE 1 END, f.created_at DESC
         LIMIT 100`
      )
      .all() as Array<Record<string, any>>;

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      deviceKey: r.device_key,
      severity: r.severity === 'high' ? 'high' : 'medium',
      code: r.code,
      reason: r.reason,
      status: r.status === 'dismissed' ? 'dismissed' : 'open',
      createdAt: r.created_at,
    }));
  }

  dismissAnticheatFlag(flagId: string): boolean {
    const res = this.db
      .prepare("UPDATE anticheat_flags SET status = 'dismissed' WHERE id = ?")
      .run(flagId);
    return Number(res.changes ?? 0) > 0;
  }

  adminResetUserUsage(targetUserId: string): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM daily_usage WHERE user_id = ?').run(targetUserId);
      this.db.prepare('DELETE FROM hourly_usage WHERE user_id = ?').run(targetUserId);
      this.db.prepare('DELETE FROM submission_logs WHERE user_id = ?').run(targetUserId);
      this.db.prepare('DELETE FROM response_fingerprints WHERE user_id = ?').run(targetUserId);
      this.db.prepare("UPDATE anticheat_flags SET status = 'dismissed' WHERE user_id = ?").run(targetUserId);
      this.db.prepare('UPDATE users SET last_synced_at = NULL WHERE id = ?').run(targetUserId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  adminUpdateUser(
    actorUserId: string,
    targetUserId: string,
    patch: { isHidden?: boolean; isBanned?: boolean; role?: 'admin' | 'member' }
  ): DbUser {
    const target = this.getUserById(targetUserId);
    if (!target) throw new Error('Utilisateur introuvable.');

    if (actorUserId === targetUserId && (patch.isBanned === true || patch.role === 'member')) {
      throw new Error('Vous ne pouvez pas vous bannir ni retirer vos propres droits admin.');
    }

    if (patch.isHidden !== undefined) {
      this.db.prepare('UPDATE users SET is_hidden = ? WHERE id = ?').run(patch.isHidden ? 1 : 0, targetUserId);
    }
    if (patch.isBanned !== undefined) {
      this.db.prepare('UPDATE users SET is_banned = ? WHERE id = ?').run(patch.isBanned ? 1 : 0, targetUserId);
      if (patch.isBanned) {
        this.db.prepare('DELETE FROM web_sessions WHERE user_id = ?').run(targetUserId);
        this.db
          .prepare('UPDATE devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
          .run(new Date().toISOString(), targetUserId);
      }
    }
    if (patch.role === 'admin' || patch.role === 'member') {
      this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(patch.role, targetUserId);
    }

    return this.getUserById(targetUserId)!;
  }

  adminDeleteUser(actorUserId: string, targetUserId: string): boolean {
    if (actorUserId === targetUserId) {
      throw new Error('Vous ne pouvez pas supprimer votre propre compte.');
    }
    const res = this.db.prepare('DELETE FROM users WHERE id = ?').run(targetUserId);
    return Number(res.changes ?? 0) > 0;
  }

  private raiseFlag(
    userId: string,
    deviceKey: string,
    severity: 'high' | 'medium',
    code: string,
    reason: string
  ): void {
    // Avoid duplicate open flags with the exact same code & reason within 24h
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const exists = this.db
      .prepare(
        "SELECT 1 FROM anticheat_flags WHERE user_id = ? AND code = ? AND status = 'open' AND created_at >= ? LIMIT 1"
      )
      .get(userId, code, since);
    if (exists) return;

    this.db
      .prepare(
        `INSERT INTO anticheat_flags (id, user_id, device_key, severity, code, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(crypto.randomUUID(), userId, deviceKey, severity, code, reason.slice(0, 300), new Date().toISOString());
  }

  // ==================== DEVICE LINKING ====================

  startDeviceLink(deviceName: string, osName: string): {
    linkId: string;
    userCode: string;
    pollToken: string;
    expiresAt: string;
  } {
    const linkId = crypto.randomUUID();
    const userCode = generateCode();
    const pollToken = `trp_${crypto.randomBytes(24).toString('hex')}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO device_link_requests (id, user_code, poll_token_hash, device_name, os, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
      )
      .run(
        linkId,
        userCode,
        hashToken(pollToken),
        deviceName.trim().slice(0, 64) || 'Mon ordinateur',
        osName.trim().slice(0, 32) || 'macOS',
        now.toISOString(),
        expiresAt
      );

    return { linkId, userCode, pollToken, expiresAt };
  }

  getDeviceLinkByCode(userCode: string): DeviceLinkRequest | null {
    const clean = userCode.trim().toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM device_link_requests WHERE user_code = ?')
      .get(clean) as Record<string, any> | undefined;
    if (!row) return null;
    const isExpired = Date.parse(row.expires_at) <= Date.now();
    return {
      id: row.id,
      userCode: row.user_code,
      deviceName: row.device_name,
      os: row.os,
      status: isExpired && row.status === 'pending' ? 'expired' : row.status,
      expiresAt: row.expires_at,
      approvedUserId: row.approved_user_id ?? null,
    };
  }

  approveDeviceLink(userCode: string, userId: string): { device: DbDevice } {
    const clean = userCode.trim().toUpperCase();
    const row = this.db
      .prepare('SELECT * FROM device_link_requests WHERE user_code = ?')
      .get(clean) as Record<string, any> | undefined;
    if (!row) throw new Error('Code de liaison introuvable.');
    if (Date.parse(row.expires_at) <= Date.now()) throw new Error('Ce code a expiré. Relancez la connexion depuis l’app.');
    if (row.status !== 'pending') throw new Error('Ce code a déjà été utilisé.');

    const deviceId = crypto.randomUUID();
    const deviceToken = `trd_${crypto.randomBytes(28).toString('hex')}`;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'INSERT INTO devices (id, user_id, device_name, os, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(deviceId, userId, row.device_name, row.os, hashToken(deviceToken), now);

      this.db
        .prepare(
          `UPDATE device_link_requests
           SET status = 'approved', approved_user_id = ?, minted_device_token = ?, minted_device_id = ?
           WHERE id = ?`
        )
        .run(userId, deviceToken, deviceId, row.id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      device: {
        id: deviceId,
        userId,
        deviceName: row.device_name,
        os: row.os,
        createdAt: now,
        lastSyncedAt: null,
        revokedAt: null,
      },
    };
  }

  pollDeviceLink(linkId: string, pollToken: string): {
    status: 'pending' | 'approved' | 'expired';
    deviceToken?: string;
    deviceId?: string;
    user?: DbUser;
  } {
    const row = this.db
      .prepare('SELECT * FROM device_link_requests WHERE id = ? AND poll_token_hash = ?')
      .get(linkId, hashToken(pollToken)) as Record<string, any> | undefined;
    if (!row || row.status === 'consumed') return { status: 'expired' };
    if (Date.parse(row.expires_at) <= Date.now() && row.status === 'pending') return { status: 'expired' };
    if (row.status === 'pending') return { status: 'pending' };

    if (row.status === 'approved' && row.minted_device_token && row.approved_user_id) {
      const user = this.getUserById(row.approved_user_id);
      if (!user || user.isBanned) return { status: 'expired' };

      this.db
        .prepare("UPDATE device_link_requests SET status = 'consumed', minted_device_token = NULL WHERE id = ?")
        .run(row.id);

      return {
        status: 'approved',
        deviceToken: row.minted_device_token,
        deviceId: row.minted_device_id,
        user,
      };
    }

    return { status: 'expired' };
  }

  listUserDevices(userId: string): DbDevice[] {
    const rows = this.db
      .prepare(
        'SELECT id, user_id, device_name, os, created_at, last_synced_at, revoked_at FROM devices WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC'
      )
      .all(userId) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      deviceName: r.device_name,
      os: r.os,
      createdAt: r.created_at,
      lastSyncedAt: r.last_synced_at ?? null,
      revokedAt: r.revoked_at ?? null,
    }));
  }

  revokeDevice(userId: string, deviceId: string): boolean {
    const res = this.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), deviceId, userId);
    return Number(res.changes ?? 0) > 0;
  }

  // ==================== MULTI-PC USAGE INGESTION + ANTI-CHEAT ====================

  upsertSubmission(
    userId: string,
    payload: SubmissionPayload,
    deviceId?: string
  ): { bucketsSaved: number; flagsRaised: number } {
    const buckets = Array.isArray(payload.buckets) ? payload.buckets : [];
    if (buckets.length > MAX_BUCKETS_PER_SUBMISSION) {
      throw new Error(`Trop de buckets dans une soumission (max ${MAX_BUCKETS_PER_SUBMISSION}).`);
    }

    const now = new Date().toISOString();
    const maxDate = maxAllowedDateUtc();
    const backdateCutoff = daysAgoDate(7);
    const deviceKey = (deviceId || payload.hostnameHash || 'default').slice(0, 64);

    // Check previous sync on this device (distinguishes first historical backfill vs subsequent live syncs)
    const prevSync = this.db
      .prepare(
        'SELECT created_at FROM submission_logs WHERE user_id = ? AND device_key = ? ORDER BY created_at DESC LIMIT 1'
      )
      .get(userId, deviceKey) as { created_at?: string } | undefined;
    const isRepeatSync = Boolean(prevSync?.created_at);
    const msSincePrevSync = prevSync?.created_at ? Date.now() - Date.parse(prevSync.created_at) : Infinity;

    // Load existing totals for this device to compute real deltas
    const prevRows = this.db
      .prepare(
        'SELECT date, client, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens FROM daily_usage WHERE user_id = ? AND device_key = ?'
      )
      .all(userId, deviceKey) as Array<Record<string, any>>;
    const prevByKey = new Map<string, { total: number; output: number }>();
    for (const r of prevRows) {
      const k = `${r.date}\u0000${r.client}\u0000${r.model}`;
      const out = Number(r.output_tokens) + Number(r.reasoning_tokens);
      const tot = Number(r.input_tokens) + out + Number(r.cache_read_tokens) + Number(r.cache_write_tokens);
      prevByKey.set(k, { total: tot, output: out });
    }

    const upsertDaily = this.db.prepare(`
      INSERT INTO daily_usage (
        user_id, device_key, date, client, provider, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens,
        cost, messages, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, device_key, date, client, model) DO UPDATE SET
        provider = excluded.provider,
        input_tokens = MAX(daily_usage.input_tokens, excluded.input_tokens),
        output_tokens = MAX(daily_usage.output_tokens, excluded.output_tokens),
        cache_read_tokens = MAX(daily_usage.cache_read_tokens, excluded.cache_read_tokens),
        cache_write_tokens = MAX(daily_usage.cache_write_tokens, excluded.cache_write_tokens),
        reasoning_tokens = MAX(daily_usage.reasoning_tokens, excluded.reasoning_tokens),
        cost = MAX(daily_usage.cost, excluded.cost),
        messages = MAX(daily_usage.messages, excluded.messages),
        updated_at = excluded.updated_at
    `);

    const upsertHourly = this.db.prepare(`
      INSERT INTO hourly_usage (user_id, device_key, hour, total_tokens, output_tokens, cost, messages)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, device_key, hour) DO UPDATE SET
        total_tokens = excluded.total_tokens,
        output_tokens = excluded.output_tokens,
        cost = excluded.cost,
        messages = excluded.messages
    `);

    let count = 0;
    let totalDeltaTokens = 0;
    let totalDeltaOutput = 0;
    let retroactiveDelta = 0;
    const perDateOutput = new Map<string, { output: number; inputAndCache: number; messages: number }>();
    const flagsToRaise: Array<{ severity: 'high' | 'medium'; code: string; reason: string }> = [];

    this.db.exec('BEGIN');
    try {
      for (const b of buckets) {
        if (!b.date || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) continue;
        // Strict date bounds (anti-future & anti-1990)
        if (b.date < MIN_VALID_DATE || b.date > maxDate) continue;

        const clamp = (n: number) => Math.max(0, Math.min(2e10, Math.round(Number(n) || 0)));
        const input = clamp(b.input);
        const output = clamp(b.output);
        const cacheRead = clamp(b.cacheRead);
        const cacheWrite = clamp(b.cacheWrite);
        const reasoning = clamp(b.reasoning);
        const messages = Math.max(0, Math.min(1_000_000, Math.round(Number(b.messages) || 0)));

        const total = input + output + cacheRead + cacheWrite + reasoning;
        if (total === 0) continue;

        const client = String(b.client || 'custom').slice(0, 40);
        const provider = String(b.provider || 'unknown').slice(0, 40);
        const model = String(b.model || 'unknown').slice(0, 80);

        // AUTHORITATIVE SERVER-SIDE COST RECOMPUTATION (never trust client-supplied cost!)
        const serverCost = this.pricing.computeCost(model, {
          input,
          output,
          cacheRead,
          cacheWrite,
          reasoning,
        });

        const bucketOut = output + reasoning;
        const k = `${b.date}\u0000${client}\u0000${model}`;
        const prev = prevByKey.get(k);
        const dTok = Math.max(0, total - (prev?.total ?? 0));
        const dOut = Math.max(0, bucketOut - (prev?.output ?? 0));
        totalDeltaTokens += dTok;
        totalDeltaOutput += dOut;

        if (isRepeatSync && b.date < backdateCutoff && dTok > 0) {
          retroactiveDelta += dTok;
        }

        const agg = perDateOutput.get(b.date) ?? { output: 0, inputAndCache: 0, messages: 0 };
        agg.output += bucketOut;
        agg.inputAndCache += input + cacheRead + cacheWrite;
        agg.messages += messages;
        perDateOutput.set(b.date, agg);

        upsertDaily.run(
          userId,
          deviceKey,
          b.date,
          client,
          provider,
          model,
          input,
          output,
          cacheRead,
          cacheWrite,
          reasoning,
          serverCost,
          messages,
          now
        );
        count++;
      }

      if (Array.isArray(payload.hourly)) {
        for (const h of payload.hourly) {
          const hour = Number(h.hour);
          if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
          upsertHourly.run(
            userId,
            deviceKey,
            hour,
            Math.max(0, Math.min(1e12, Math.round(Number(h.totalTokens) || 0))),
            Math.max(0, Math.min(1e11, Math.round(Number(h.outputTokens) || 0))),
            0,
            Math.max(0, Math.min(1e7, Math.round(Number(h.messages) || 0)))
          );
        }
      }

      // Layer 1: Physical rate & ratio sanity checks
      for (const [date, agg] of perDateOutput.entries()) {
        if (agg.output > 40_000_000) {
          flagsToRaise.push({
            severity: 'high',
            code: 'IMPOSSIBLE_OUTPUT_RATE',
            reason: `${Math.round(agg.output / 1e6)}M tokens output en une seule journée (${date}) sur un seul appareil.`,
          });
        } else if (agg.output > 500_000 && agg.messages > 0 && agg.output / agg.messages > 250_000) {
          flagsToRaise.push({
            severity: 'high',
            code: 'IMPOSSIBLE_OUTPUT_RATE',
            reason: `Ratio anormal le ${date} : ${Math.round(agg.output / agg.messages).toLocaleString('fr-FR')} tokens output/échange.`,
          });
        }
        if ((agg.output > 2_000_000 && agg.inputAndCache === 0) || (agg.output > 100_000 && agg.messages === 0)) {
          flagsToRaise.push({
            severity: 'medium',
            code: 'SUSPICIOUS_RATIO',
            reason: `Statistiques incohérentes le ${date} (output élevé sans input/cache ou 0 échange).`,
          });
        }
      }

      // Layer 2: Spike & retroactive backdating anomaly detection
      if (isRepeatSync && msSincePrevSync < 2 * 60 * 60 * 1000) {
        if (totalDeltaTokens > 500_000_000 || totalDeltaOutput > 15_000_000) {
          flagsToRaise.push({
            severity: 'high',
            code: 'SPIKE_ANOMALY',
            reason: `Pic suspect : +${Math.round(totalDeltaTokens / 1e6)}M tokens (+${Math.round(totalDeltaOutput / 1e6)}M output) ajoutés en ${Math.max(1, Math.round(msSincePrevSync / 60000))} min.`,
          });
        }
      }
      if (retroactiveDelta > 5_000_000) {
        flagsToRaise.push({
          severity: 'medium',
          code: 'RETROACTIVE_BACKDATE',
          reason: `Modification rétroactive : +${Math.round(retroactiveDelta / 1e6)}M tokens ajoutés sur des dates antérieures à 7 jours.`,
        });
      }

      // Layer 3: Cross-account response fingerprint collision check (anti-log-sharing!)
      if (Array.isArray(payload.proofHashes) && payload.proofHashes.length > 0) {
        const checkFp = this.db.prepare('SELECT user_id FROM response_fingerprints WHERE hash = ?');
        const insertFp = this.db.prepare(
          'INSERT OR IGNORE INTO response_fingerprints (hash, user_id, device_key, first_seen_at) VALUES (?, ?, ?, ?)'
        );
        const collidedUsers = new Set<string>();
        let collisions = 0;

        for (const rawHash of payload.proofHashes.slice(0, 500)) {
          if (typeof rawHash !== 'string' || !/^[a-f0-9]{12,64}$/i.test(rawHash)) continue;
          const h = rawHash.toLowerCase();
          const existing = checkFp.get(h) as { user_id?: string } | undefined;
          if (existing?.user_id && existing.user_id !== userId) {
            collisions++;
            collidedUsers.add(existing.user_id);
          } else if (!existing) {
            insertFp.run(h, userId, deviceKey, now);
          }
        }

        if (collisions >= 2) {
          const otherHandles = [...collidedUsers]
            .map((uid) => this.getUserById(uid)?.username || uid)
            .map((u) => `@${u}`)
            .join(', ');
          flagsToRaise.push({
            severity: 'high',
            code: 'SHARED_LOG_COLLISION',
            reason: `${collisions} empreintes de logs identiques déjà soumises par ${otherHandles} (partage de fichiers de logs suspecté).`,
          });
        }
      }

      for (const fl of flagsToRaise) {
        this.raiseFlag(userId, deviceKey, fl.severity, fl.code, fl.reason);
      }

      this.db
        .prepare(
          'INSERT INTO submission_logs (id, user_id, device_key, buckets_count, delta_tokens, delta_output, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(crypto.randomUUID(), userId, deviceKey, count, totalDeltaTokens, totalDeltaOutput, now);

      this.db.prepare('UPDATE users SET last_synced_at = ? WHERE id = ?').run(now, userId);
      if (deviceId) {
        this.db.prepare('UPDATE devices SET last_synced_at = ? WHERE id = ?').run(now, deviceId);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { bucketsSaved: count, flagsRaised: flagsToRaise.length };
  }

  // ==================== SINGLE SITE LEADERBOARD (SUMS ACROSS ALL USER DEVICES) ====================

  getSiteLeaderboard(options: { period?: string; client?: string; model?: string; sort?: string } = {}) {
    const period = options.period || 'all';
    const sinceDate = periodStartDate(period);
    const sort = options.sort || 'tokens';

    const members = this.db
      .prepare(
        'SELECT id, username, display_name, avatar_color, is_demo, created_at, last_synced_at FROM users WHERE is_hidden = 0 AND is_banned = 0'
      )
      .all() as Array<Record<string, any>>;

    const whereClauses = ['du.user_id IN (SELECT id FROM users WHERE is_hidden = 0 AND is_banned = 0)'];
    const params: any[] = [];
    if (sinceDate) {
      whereClauses.push('du.date >= ?');
      params.push(sinceDate);
    }
    if (options.client && options.client !== 'all') {
      if (options.client === 'antigravity') {
        whereClauses.push("(du.client = 'antigravity' OR du.client = 'antigravity-cli')");
      } else {
        whereClauses.push('du.client = ?');
        params.push(options.client);
      }
    }
    if (options.model && options.model !== 'all') {
      whereClauses.push('LOWER(du.model) LIKE ?');
      params.push(`%${options.model.toLowerCase()}%`);
    }

    // Automatically sums all devices belonging to each user!
    const usageRows = this.db
      .prepare(`SELECT du.* FROM daily_usage du WHERE ${whereClauses.join(' AND ')}`)
      .all(...params) as Array<Record<string, any>>;

    const allDateRows = this.db
      .prepare('SELECT DISTINCT user_id, date FROM daily_usage WHERE user_id IN (SELECT id FROM users WHERE is_hidden = 0 AND is_banned = 0)')
      .all() as Array<{ user_id: string; date: string }>;
    const datesByUser = new Map<string, string[]>();
    for (const r of allDateRows) {
      let arr = datesByUser.get(r.user_id);
      if (!arr) {
        arr = [];
        datesByUser.set(r.user_id, arr);
      }
      arr.push(r.date);
    }

    const perUser = new Map<
      string,
      {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        reasoning: number;
        cost: number;
        messages: number;
        dates: Set<string>;
        clients: Record<string, number>;
        models: Record<string, number>;
      }
    >();

    const siteClients: Record<string, { totalTokens: number; outputTokens: number; cost: number; messages: number }> = {};
    const siteModels: Record<string, { totalTokens: number; outputTokens: number; cost: number; messages: number; provider: string }> = {};
    const siteDaily: Record<string, { date: string; totalTokens: number; cost: number; byUser: Record<string, number> }> = {};
    const userById = new Map(members.map((m) => [m.id, m]));

    for (const r of usageRows) {
      const total =
        Number(r.input_tokens) +
        Number(r.output_tokens) +
        Number(r.cache_read_tokens) +
        Number(r.cache_write_tokens) +
        Number(r.reasoning_tokens);
      const out = Number(r.output_tokens) + Number(r.reasoning_tokens);
      const cost = Number(r.cost) || 0;
      const msgs = Number(r.messages) || 0;

      let u = perUser.get(r.user_id);
      if (!u) {
        u = {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          cost: 0,
          messages: 0,
          dates: new Set(),
          clients: {},
          models: {},
        };
        perUser.set(r.user_id, u);
      }
      u.input += Number(r.input_tokens);
      u.output += Number(r.output_tokens);
      u.cacheRead += Number(r.cache_read_tokens);
      u.cacheWrite += Number(r.cache_write_tokens);
      u.reasoning += Number(r.reasoning_tokens);
      u.cost += cost;
      u.messages += msgs;
      u.dates.add(r.date);
      u.clients[r.client] = (u.clients[r.client] ?? 0) + total;
      u.models[r.model] = (u.models[r.model] ?? 0) + total;

      siteClients[r.client] ??= { totalTokens: 0, outputTokens: 0, cost: 0, messages: 0 };
      siteClients[r.client].totalTokens += total;
      siteClients[r.client].outputTokens += out;
      siteClients[r.client].cost += cost;
      siteClients[r.client].messages += msgs;

      siteModels[r.model] ??= { totalTokens: 0, outputTokens: 0, cost: 0, messages: 0, provider: r.provider };
      siteModels[r.model].totalTokens += total;
      siteModels[r.model].outputTokens += out;
      siteModels[r.model].cost += cost;
      siteModels[r.model].messages += msgs;

      siteDaily[r.date] ??= { date: r.date, totalTokens: 0, cost: 0, byUser: {} };
      siteDaily[r.date].totalTokens += total;
      siteDaily[r.date].cost += cost;
      const uname = userById.get(r.user_id)?.username ?? r.user_id;
      siteDaily[r.date].byUser[uname] = (siteDaily[r.date].byUser[uname] ?? 0) + total;
    }

    const entries: LeaderboardEntry[] = members.map((m) => {
      const u = perUser.get(m.id);
      const totalTokens = u ? u.input + u.output + u.cacheRead + u.cacheWrite + u.reasoning : 0;
      const streaks = computeDateStreaks(datesByUser.get(m.id) ?? []);
      const topClient = u
        ? Object.entries(u.clients).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none'
        : 'none';
      const topModel = u
        ? Object.entries(u.models).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none'
        : 'none';

      return {
        rank: 0,
        userId: m.id,
        username: m.username,
        displayName: m.display_name,
        avatarColor: m.avatar_color,
        totalTokens,
        inputTokens: u?.input ?? 0,
        outputTokens: u?.output ?? 0,
        cacheReadTokens: u?.cacheRead ?? 0,
        cacheWriteTokens: u?.cacheWrite ?? 0,
        reasoningTokens: u?.reasoning ?? 0,
        cost: u?.cost ?? 0,
        messages: u?.messages ?? 0,
        activeDays: u?.dates.size ?? 0,
        currentStreak: streaks.currentStreak,
        longestStreak: streaks.longestStreak,
        topClient,
        topModel,
        clients: u?.clients ?? {},
        lastSyncedAt: m.last_synced_at ?? null,
        tier: computeKardashevTier(totalTokens),
      };
    });

    entries.sort((a, b) => {
      if (sort === 'output') return (b.outputTokens + b.reasoningTokens) - (a.outputTokens + a.reasoningTokens);
      if (sort === 'cost') return b.cost - a.cost;
      if (sort === 'streak') return b.currentStreak - a.currentStreak || b.longestStreak - a.longestStreak;
      if (sort === 'days') return b.activeDays - a.activeDays || b.totalTokens - a.totalTokens;
      return b.totalTokens - a.totalTokens;
    });
    entries.forEach((e, i) => (e.rank = i + 1));

    const totals = entries.reduce(
      (acc, e) => {
        acc.totalTokens += e.totalTokens;
        acc.outputTokens += e.outputTokens + e.reasoningTokens;
        acc.cost += e.cost;
        acc.messages += e.messages;
        return acc;
      },
      { totalTokens: 0, outputTokens: 0, cost: 0, messages: 0 }
    );

    const clients = Object.entries(siteClients)
      .map(([client, v]) => ({
        client,
        displayName: clientDisplayName(client),
        ...v,
        sharePct: totals.totalTokens > 0 ? (v.totalTokens / totals.totalTokens) * 100 : 0,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens);

    const models = Object.entries(siteModels)
      .map(([model, v]) => ({
        model,
        ...v,
        sharePct: totals.totalTokens > 0 ? (v.totalTokens / totals.totalTokens) * 100 : 0,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, 20);

    const dailySeries = Object.values(siteDaily).sort((a, b) => a.date.localeCompare(b.date));
    const hasDemoMembers = members.some((m) => Boolean(m.is_demo));

    return {
      siteName: this.getSiteSettings().siteName,
      period,
      sort,
      totals,
      entries,
      clients,
      models,
      dailySeries,
      hasDemoMembers,
    };
  }

  getUserProfile(
    username: string,
    period = 'all',
    viewerIsAdmin = false,
    viewerUserId?: string,
    clientFilter?: string
  ) {
    const user = this.getUserByUsername(username);
    if (!user) return null;
    if ((user.isBanned || user.isHidden) && !viewerIsAdmin && viewerUserId !== user.id) {
      return null;
    }

    const sinceDate = periodStartDate(period);
    const where = ['user_id = ?'];
    const params: any[] = [user.id];
    if (sinceDate) {
      where.push('date >= ?');
      params.push(sinceDate);
    }
    if (clientFilter && clientFilter !== 'all') {
      if (clientFilter === 'antigravity') {
        where.push("(client = 'antigravity' OR client = 'antigravity-cli')");
      } else {
        where.push('client = ?');
        params.push(clientFilter);
      }
    }

    const rows = this.db
      .prepare(`SELECT * FROM daily_usage WHERE ${where.join(' AND ')} ORDER BY date ASC`)
      .all(...params) as Array<Record<string, any>>;

    // Sum hourly usage across all linked devices of the user
    const hourlyRows = this.db
      .prepare(
        `SELECT hour,
          SUM(total_tokens) AS total_tokens,
          SUM(output_tokens) AS output_tokens,
          SUM(cost) AS cost,
          SUM(messages) AS messages
         FROM hourly_usage WHERE user_id = ?
         GROUP BY hour ORDER BY hour ASC`
      )
      .all(user.id) as Array<Record<string, any>>;

    const totals = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      totalTokens: 0,
      cost: 0,
      messages: 0,
    };
    const dailyMap = new Map<string, { date: string; totalTokens: number; outputTokens: number; cost: number; messages: number; clients: Record<string, number> }>();
    const clientMap = new Map<string, { totalTokens: number; outputTokens: number; cost: number; messages: number }>();
    const modelMap = new Map<string, { provider: string; totalTokens: number; outputTokens: number; cost: number; messages: number }>();

    for (const r of rows) {
      const inp = Number(r.input_tokens);
      const out = Number(r.output_tokens);
      const cr = Number(r.cache_read_tokens);
      const cw = Number(r.cache_write_tokens);
      const reas = Number(r.reasoning_tokens);
      const total = inp + out + cr + cw + reas;
      const cost = Number(r.cost) || 0;
      const msgs = Number(r.messages) || 0;

      totals.input += inp;
      totals.output += out;
      totals.cacheRead += cr;
      totals.cacheWrite += cw;
      totals.reasoning += reas;
      totals.totalTokens += total;
      totals.cost += cost;
      totals.messages += msgs;

      let d = dailyMap.get(r.date);
      if (!d) {
        d = { date: r.date, totalTokens: 0, outputTokens: 0, cost: 0, messages: 0, clients: {} };
        dailyMap.set(r.date, d);
      }
      d.totalTokens += total;
      d.outputTokens += out + reas;
      d.cost += cost;
      d.messages += msgs;
      d.clients[r.client] = (d.clients[r.client] ?? 0) + total;

      let c = clientMap.get(r.client);
      if (!c) {
        c = { totalTokens: 0, outputTokens: 0, cost: 0, messages: 0 };
        clientMap.set(r.client, c);
      }
      c.totalTokens += total;
      c.outputTokens += out + reas;
      c.cost += cost;
      c.messages += msgs;

      let m = modelMap.get(r.model);
      if (!m) {
        m = { provider: r.provider, totalTokens: 0, outputTokens: 0, cost: 0, messages: 0 };
        modelMap.set(r.model, m);
      }
      m.totalTokens += total;
      m.outputTokens += out + reas;
      m.cost += cost;
      m.messages += msgs;
    }

    const dailyRaw = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    const nonZero = dailyRaw.map((d) => d.totalTokens).filter((n) => n > 0).sort((a, b) => a - b);
    const q = (p: number) =>
      nonZero.length > 0 ? nonZero[Math.min(nonZero.length - 1, Math.floor(nonZero.length * p))] : 0;
    const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];

    const daily = dailyRaw.map((d) => ({
      ...d,
      intensity: (d.totalTokens === 0 ? 0 : d.totalTokens <= q1 ? 1 : d.totalTokens <= q2 ? 2 : d.totalTokens <= q3 ? 3 : 4) as 0 | 1 | 2 | 3 | 4,
    }));

    const streaks = computeDateStreaks(daily.map((d) => d.date));
    const peakDay = daily.reduce<null | { date: string; totalTokens: number; cost: number }>(
      (best, d) => (!best || d.totalTokens > best.totalTokens ? { date: d.date, totalTokens: d.totalTokens, cost: d.cost } : best),
      null
    );

    const hourly = Array.from({ length: 24 }, (_, hour) => {
      const found = hourlyRows.find((r) => Number(r.hour) === hour);
      return {
        hour,
        totalTokens: found ? Number(found.total_tokens) : 0,
        outputTokens: found ? Number(found.output_tokens) : 0,
        cost: found ? Number(found.cost) : 0,
        messages: found ? Number(found.messages) : 0,
      };
    });

    const inputPlusCache = totals.input + totals.cacheRead;
    return {
      user,
      period,
      totals,
      tier: computeKardashevTier(totals.totalTokens),
      streaks: {
        ...streaks,
        activeDays: daily.length,
        peakDay,
        cacheHitRatio: inputPlusCache > 0 ? totals.cacheRead / inputPlusCache : 0,
      },
      clients: [...clientMap.entries()]
        .map(([client, v]) => ({
          client,
          displayName: clientDisplayName(client),
          ...v,
          sharePct: totals.totalTokens > 0 ? (v.totalTokens / totals.totalTokens) * 100 : 0,
        }))
        .sort((a, b) => b.totalTokens - a.totalTokens),
      models: [...modelMap.entries()]
        .map(([model, v]) => ({
          model,
          ...v,
          sharePct: totals.totalTokens > 0 ? (v.totalTokens / totals.totalTokens) * 100 : 0,
        }))
        .sort((a, b) => b.totalTokens - a.totalTokens),
      daily,
      hourly,
    };
  }

  seedDemoUsers(): number {
    const bots = [
      { username: 'demo_alex', displayName: 'Alex', color: '#5E6AD2', clients: ['claude', 'cursor', 'antigravity'], models: ['claude-opus-4-6', 'claude-sonnet-4-6', 'gemini-4-neon'], mult: 1.35 },
      { username: 'demo_maya', displayName: 'Maya', color: '#059669', clients: ['antigravity', 'codex', 'gemini'], models: ['gemini-4-neon', 'gpt-5.3-codex', 'gemini-4-carbon'], mult: 1.1 },
      { username: 'demo_theo', displayName: 'Théo', color: '#D97706', clients: ['opencode', 'claude', 'copilot'], models: ['claude-sonnet-4-6', 'deepseek-r1', 'gpt-5'], mult: 0.75 },
      { username: 'demo_lina', displayName: 'Lina', color: '#DB2777', clients: ['antigravity', 'claude'], models: ['gemini-4-hydrogen', 'claude-haiku-4-5'], mult: 0.55 },
    ];

    let added = 0;
    const now = new Date();
    for (const bot of bots) {
      let user = this.getUserByUsername(bot.username);
      if (!user) {
        user = this.createUser(bot.username, bot.displayName, true).user;
        this.db.prepare('UPDATE users SET avatar_color = ? WHERE id = ?').run(bot.color, user.id);
      } else {
        this.db.prepare('UPDATE users SET is_hidden = 0, is_banned = 0 WHERE id = ?').run(user.id);
      }

      const buckets = [];
      for (let offset = 0; offset < 45; offset++) {
        if ((offset + bot.username.length) % 5 === 0) continue;
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
        const dateKey = toLocalDateKey(d.getTime());
        const client = bot.clients[offset % bot.clients.length];
        const model = bot.models[offset % bot.models.length];
        const wave = 0.5 + Math.abs(Math.sin(offset * 0.7 + bot.mult * 3));
        const input = Math.round(140_000 * bot.mult * wave);
        const output = Math.round(52_000 * bot.mult * wave);
        const reasoning = Math.round(28_000 * bot.mult * wave);
        const cacheRead = Math.round(1_850_000 * bot.mult * wave);
        const cacheWrite = Math.round(220_000 * bot.mult * wave);
        buckets.push({
          date: dateKey,
          client,
          provider: model.includes('claude') ? 'anthropic' : model.includes('gemini') ? 'google' : 'openai',
          model,
          input,
          output,
          cacheRead,
          cacheWrite,
          reasoning,
          cost: 0,
          messages: Math.max(4, Math.round(18 * bot.mult * wave)),
        });
      }
      const hourly = Array.from({ length: 24 }, (_, hour) => {
        const active = hour >= 9 && hour <= 23 ? Math.sin(((hour - 8) / 16) * Math.PI) : 0.1;
        return {
          hour,
          totalTokens: Math.round(3_200_000 * bot.mult * active),
          outputTokens: Math.round(140_000 * bot.mult * active),
          cost: 0,
          messages: Math.round(45 * bot.mult * active),
        };
      });
      this.upsertSubmission(
        user.id,
        {
          version: 2,
          submittedAt: now.toISOString(),
          hostnameHash: `demo-${bot.username}`,
          timezone: 'UTC',
          buckets,
          hourly,
        },
        `demo-${bot.username}`
      );
      added++;
    }
    return added;
  }

  clearDemoUsers(): number {
    const res = this.db.prepare('DELETE FROM users WHERE is_demo = 1').run();
    return Number(res.changes ?? 0);
  }
}
