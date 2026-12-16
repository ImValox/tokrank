import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCost, formatTokens } from '../shared/format.js';
import type { SubmissionPayload } from '../shared/types.js';
import { TokRankDb } from './db.js';
import { buildDiscordEmbedPayload, renderPodiumPng } from './podium.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface ServerOptions {
  port: number;
  dbPath: string;
  passphrase?: string;
  publicUrl?: string;
  trustProxy?: boolean;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

/** Lightweight in-memory sliding-window rate limiter */
class RateLimiter {
  private buckets = new Map<string, number[]>();

  allow(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (arr.length >= maxRequests) {
      this.buckets.set(key, arr);
      return false;
    }
    arr.push(now);
    this.buckets.set(key, arr);
    return true;
  }

  prune(): void {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [k, arr] of this.buckets.entries()) {
      const kept = arr.filter((t) => t > cutoff);
      if (kept.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, kept);
    }
  }
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Payload trop volumineux.');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function extractAuthToken(req: http.IncomingMessage): { token: string; viaCookie: boolean } | null {
  const auth = req.headers.authorization;
  if (auth) {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) return { token: m[1].trim(), viaCookie: false };
  }
  const cookies = parseCookies(req);
  if (cookies.tokrank_session) return { token: cookies.tokrank_session, viaCookie: true };
  return null;
}

function getClientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

function getPublicOrigin(req: http.IncomingMessage, options: ServerOptions): string {
  if (options.publicUrl) {
    return options.publicUrl.replace(/\/+$/, '');
  }
  const trustProxy = Boolean(options.trustProxy || process.env.TOKRANK_TRUST_PROXY === '1');
  if (trustProxy) {
    const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || 'https';
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.headers.host || `localhost:${options.port}`;
    return `${proto}://${host}`;
  }
  const host = req.headers.host || `localhost:${options.port}`;
  return `http://${host}`;
}

/** SSRF protection: allow ONLY official HTTPS Discord or Slack webhook endpoints */
function validateWebhookUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('URL de webhook invalide.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Le webhook doit utiliser HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  const isDiscord =
    (host === 'discord.com' || host === 'discordapp.com' || host === 'ptb.discord.com' || host === 'canary.discord.com') &&
    parsed.pathname.startsWith('/api/webhooks/');
  const isSlack = host === 'hooks.slack.com' && parsed.pathname.startsWith('/services/');
  if (!isDiscord && !isSlack) {
    throw new Error('Seuls les webhooks HTTPS officiels Discord ou Slack sont autorisés (protection SSRF).');
  }
  return parsed.toString();
}

function renderSvgBadge(
  username: string,
  totalTokens: number,
  cost: number,
  tierLevel: string,
  streak: number
): string {
  const left = `@${username}`;
  const right = `${formatTokens(totalTokens)} tok · ${formatCost(cost)} · ${tierLevel} · ${streak}d`;
  const leftW = Math.max(76, left.length * 7.2 + 20);
  const rightW = Math.max(175, right.length * 6.7 + 22);
  const totalW = Math.round(leftW + rightW);

  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="28" role="img" aria-label="${esc(left)}: ${esc(right)}">
  <rect width="${totalW}" height="28" rx="7" fill="#ffffff" stroke="#e2e8f0" stroke-width="1"/>
  <rect x="1" y="1" width="${Math.round(leftW) - 1}" height="26" rx="6" fill="#0f172a"/>
  <g font-family="-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif" font-size="12" font-weight="600" text-anchor="middle">
    <text x="${Math.round(leftW / 2)}" y="18" fill="#ffffff">${esc(left)}</text>
    <text x="${Math.round(leftW + rightW / 2)}" y="18" fill="#0f172a">${esc(right)}</text>
  </g>
</svg>`;
}

export function startServer(options: ServerOptions): http.Server {
  const resolvedOpts: ServerOptions = {
    ...options,
    publicUrl: options.publicUrl || process.env.TOKRANK_PUBLIC_URL || undefined,
    trustProxy: options.trustProxy ?? process.env.TOKRANK_TRUST_PROXY === '1',
  };

  const db = new TokRankDb(resolvedOpts.dbPath);
  // Warm live pricing cache asynchronously in background
  void db.pricing.init({ offline: false });

  const limiter = new RateLimiter();
  const cleanupTimer = setInterval(() => {
    db.cleanupExpiredAuth();
    limiter.prune();
  }, 15 * 60 * 1000);
  cleanupTimer.unref();

  const webDirCandidates = [
    path.join(__dirname, 'web'),
    path.resolve(__dirname, '../../src/server/web'),
  ];
  const webDir = webDirCandidates.find((d) => fs.existsSync(d)) ?? webDirCandidates[0];

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const origin = getPublicOrigin(req, resolvedOpts);
      const clientIp = getClientIp(req, Boolean(resolvedOpts.trustProxy));
      const method = req.method || 'GET';

      // Discovery endpoint (DNS -> Auth URLs)
      if (pathname === '/.well-known/tokrank.json' && method === 'GET') {
        const settings = db.getSiteSettings();
        sendJson(res, 200, {
          service: 'tokrank',
          version: '3.1',
          siteName: settings.siteName,
          origin,
          auth: {
            deviceStartUrl: `${origin}/api/device/start`,
            devicePollUrl: `${origin}/api/device/poll`,
            authorizeBaseUrl: `${origin}/link`,
            submitUrl: `${origin}/api/submit`,
          },
          requiresPassphrase: Boolean(resolvedOpts.passphrase),
          registrationOpen: settings.registrationOpen,
        });
        return;
      }

      if (pathname === '/api/health' && method === 'GET') {
        const settings = db.getSiteSettings();
        sendJson(res, 200, {
          ok: true,
          service: 'tokrank',
          version: '3.1',
          siteName: settings.siteName,
          origin,
          requiresPassphrase: Boolean(resolvedOpts.passphrase),
          registrationOpen: settings.registrationOpen,
          time: new Date().toISOString(),
        });
        return;
      }

      // Dynamic SVG badge
      const badgeMatch = pathname.match(/^\/api\/badge\/([a-z0-9_-]+)\.svg$/i);
      if (badgeMatch && method === 'GET') {
        const profile = db.getUserProfile(badgeMatch[1], url.searchParams.get('period') || 'all');
        if (!profile) {
          res.writeHead(404, SECURITY_HEADERS);
          res.end('Not found');
          return;
        }
        const svg = renderSvgBadge(
          profile.user.username,
          profile.totals.totalTokens,
          profile.totals.cost,
          profile.tier.level,
          profile.streaks.currentStreak
        );
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=120',
        });
        res.end(svg);
        return;
      }

      // ==================== PUBLIC AUTH & DEVICE LINK (RATE-LIMITED) ====================

      if (pathname === '/api/auth/signup' && method === 'POST') {
        if (!limiter.allow(`signup:${clientIp}`, 10, 15 * 60 * 1000)) {
          sendJson(res, 429, { error: 'Trop de tentatives. Réessayez dans quelques minutes.' });
          return;
        }
        const body = await readJsonBody(req, 32 * 1024);
        if (resolvedOpts.passphrase && body.serverPassphrase !== resolvedOpts.passphrase) {
          sendJson(res, 403, { error: 'Mot de passe serveur invalide.' });
          return;
        }
        const { user, sessionToken } = db.signupUser({
          email: String(body.email || ''),
          username: String(body.username || ''),
          password: String(body.password || ''),
          displayName: body.displayName ? String(body.displayName) : undefined,
        });

        const isHttps = origin.startsWith('https://');
        sendJson(
          res,
          201,
          { user },
          {
            'Set-Cookie': `tokrank_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${isHttps ? '; Secure' : ''}`,
          }
        );
        return;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        if (!limiter.allow(`login:${clientIp}`, 12, 15 * 60 * 1000)) {
          sendJson(res, 429, { error: 'Trop de tentatives de connexion. Patientez 15 minutes.' });
          return;
        }
        const body = await readJsonBody(req, 32 * 1024);
        const { user, sessionToken } = db.loginUser(
          String(body.identifier || body.email || body.username || ''),
          String(body.password || '')
        );
        const isHttps = origin.startsWith('https://');
        sendJson(
          res,
          200,
          { user },
          {
            'Set-Cookie': `tokrank_session=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${isHttps ? '; Secure' : ''}`,
          }
        );
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        const extracted = extractAuthToken(req);
        if (extracted) db.deleteWebSession(extracted.token);
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': 'tokrank_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' }
        );
        return;
      }

      if (pathname === '/api/device/start' && method === 'POST') {
        if (!limiter.allow(`devstart:${clientIp}`, 15, 15 * 60 * 1000)) {
          sendJson(res, 429, { error: 'Trop de demandes de liaison. Réessayez plus tard.' });
          return;
        }
        const body = await readJsonBody(req, 16 * 1024);
        const link = db.startDeviceLink(
          String(body.deviceName || 'Mon ordinateur'),
          String(body.os || 'macOS')
        );
        sendJson(res, 201, {
          ...link,
          authorizeUrl: `${origin}/link?code=${encodeURIComponent(link.userCode)}`,
        });
        return;
      }

      if (pathname === '/api/device/poll' && method === 'POST') {
        if (!limiter.allow(`devpoll:${clientIp}`, 120, 5 * 60 * 1000)) {
          sendJson(res, 429, { error: 'Rate limit atteint.' });
          return;
        }
        const body = await readJsonBody(req, 16 * 1024);
        const result = db.pollDeviceLink(String(body.linkId || ''), String(body.pollToken || ''));
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/device/info' && method === 'GET') {
        const code = url.searchParams.get('code') || '';
        const info = db.getDeviceLinkByCode(code);
        if (!info) {
          sendJson(res, 404, { error: 'Code de liaison introuvable ou expiré.' });
          return;
        }
        sendJson(res, 200, { link: info });
        return;
      }

      // ==================== AUTHENTICATED /api/* ROUTES ====================

      if (pathname.startsWith('/api/')) {
        const extracted = extractAuthToken(req);
        const authCtx = extracted ? db.authenticateToken(extracted.token) : null;
        if (!authCtx) {
          sendJson(res, 401, { error: 'Authentification requise.' });
          return;
        }

        // CSRF Origin check for cookie-authenticated state-changing requests
        if (extracted?.viaCookie && method !== 'GET' && method !== 'HEAD') {
          const reqOrigin = req.headers.origin;
          if (reqOrigin) {
            const expectedHost = new URL(origin).host;
            let actualHost = '';
            try {
              actualHost = new URL(reqOrigin).host;
            } catch {
              actualHost = '';
            }
            if (actualHost !== expectedHost && actualHost !== req.headers.host) {
              sendJson(res, 403, { error: 'Origine non autorisée (protection CSRF).' });
              return;
            }
          }
        }

        const { user, deviceId } = authCtx;
        const isAdmin = user.role === 'admin';

        if (pathname === '/api/me' && method === 'GET') {
          const devices = db.listUserDevices(user.id);
          const site = db.getSiteSettings();
          sendJson(res, 200, {
            user,
            devices,
            site: { siteName: site.siteName, registrationOpen: site.registrationOpen },
          });
          return;
        }

        if (pathname === '/api/device/approve' && method === 'POST') {
          const body = await readJsonBody(req, 16 * 1024);
          const { device } = db.approveDeviceLink(String(body.code || ''), user.id);
          sendJson(res, 200, { ok: true, device });
          return;
        }

        if (pathname === '/api/devices' && method === 'GET') {
          sendJson(res, 200, { devices: db.listUserDevices(user.id) });
          return;
        }

        const revokeMatch = pathname.match(/^\/api\/devices\/([a-z0-9-]+)$/i);
        if (revokeMatch && method === 'DELETE') {
          const revoked = db.revokeDevice(user.id, revokeMatch[1]);
          sendJson(res, revoked ? 200 : 404, { ok: revoked });
          return;
        }

        // Submit local usage aggregates (rate-limited + server-side cost + anti-cheat)
        if (pathname === '/api/submit' && method === 'POST') {
          if (!limiter.allow(`submit:${user.id}`, 40, 60 * 60 * 1000)) {
            sendJson(res, 429, { error: 'Trop de synchronisations cette heure-ci.' });
            return;
          }
          const payload = (await readJsonBody(req, 4 * 1024 * 1024)) as SubmissionPayload;
          if (!Array.isArray(payload.buckets)) {
            sendJson(res, 400, { error: 'Invalid payload: buckets array is required.' });
            return;
          }
          const result = db.upsertSubmission(user.id, payload, deviceId);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (pathname === '/api/leaderboard' && method === 'GET') {
          const lb = db.getSiteLeaderboard({
            period: url.searchParams.get('period') || 'all',
            client: url.searchParams.get('client') || undefined,
            model: url.searchParams.get('model') || undefined,
            sort: url.searchParams.get('sort') || 'tokens',
          });
          sendJson(res, 200, lb);
          return;
        }

        if (pathname === '/api/compare' && method === 'GET') {
          const aName = url.searchParams.get('a') || '';
          const bName = url.searchParams.get('b') || '';
          const period = url.searchParams.get('period') || '30d';
          const clientFilter = url.searchParams.get('client') || undefined;
          const aProf = db.getUserProfile(aName, period, isAdmin, user.id, clientFilter);
          const bProf = db.getUserProfile(bName, period, isAdmin, user.id, clientFilter);
          if (!aProf || !bProf) {
            sendJson(res, 404, { error: 'Membre introuvable.' });
            return;
          }
          sendJson(res, 200, { period, client: clientFilter || 'all', a: aProf, b: bProf });
          return;
        }

        const profMatch = pathname.match(/^\/api\/users\/([a-z0-9_-]+)\/profile$/i);
        if (profMatch && method === 'GET') {
          const profile = db.getUserProfile(
            profMatch[1],
            url.searchParams.get('period') || 'all',
            isAdmin,
            user.id,
            url.searchParams.get('client') || undefined
          );
          if (!profile) {
            sendJson(res, 404, { error: 'Membre introuvable.' });
            return;
          }
          sendJson(res, 200, profile);
          return;
        }

        // ==================== ADMIN-ONLY ROUTES ====================

        if (pathname.startsWith('/api/admin/')) {
          if (!isAdmin) {
            sendJson(res, 403, { error: 'Accès réservé aux administrateurs.' });
            return;
          }

          if (pathname === '/api/admin/overview' && method === 'GET') {
            sendJson(res, 200, {
              settings: db.getSiteSettings(),
              users: db.listAllUsersAdmin(),
              flags: db.listAnticheatFlags(false),
            });
            return;
          }

          if (pathname === '/api/admin/settings' && method === 'PATCH') {
            const body = await readJsonBody(req, 32 * 1024);
            let validatedWebhook: string | null | undefined = undefined;
            if (body.webhookUrl !== undefined) {
              validatedWebhook = body.webhookUrl ? validateWebhookUrl(String(body.webhookUrl).trim()) : null;
            }
            const settings = db.updateSiteSettings({
              siteName: body.siteName !== undefined ? String(body.siteName) : undefined,
              registrationOpen: body.registrationOpen !== undefined ? Boolean(body.registrationOpen) : undefined,
              webhookUrl: validatedWebhook,
            });
            sendJson(res, 200, { ok: true, settings });
            return;
          }

          if (pathname === '/api/admin/podium.png' && method === 'GET') {
            const settings = db.getSiteSettings();
            const period = url.searchParams.get('period') || '7d';
            const lb = db.getSiteLeaderboard({ period });
            const png = await renderPodiumPng({
              siteName: settings.siteName,
              hostLabel: origin.replace(/^https?:\/\//, ''),
              period,
              totals: lb.totals,
              topClient: lb.clients[0],
              entries: lb.entries,
            });
            if (!png) {
              sendJson(res, 500, { error: 'Impossible de generer le PNG.' });
              return;
            }
            res.writeHead(200, {
              ...SECURITY_HEADERS,
              'Content-Type': 'image/png',
              'Cache-Control': 'no-store',
            });
            res.end(png);
            return;
          }

          if (pathname === '/api/admin/webhook/notify' && method === 'POST') {
            const settings = db.getSiteSettings();
            if (!settings.webhookUrl) {
              sendJson(res, 400, { error: 'Aucun webhook configuré.' });
              return;
            }
            const safeUrl = validateWebhookUrl(settings.webhookUrl);
            const period = url.searchParams.get('period') || '7d';
            const lb = db.getSiteLeaderboard({ period });
            const podiumInput = {
              siteName: settings.siteName,
              hostLabel: origin.replace(/^https?:\/\//, ''),
              period,
              totals: lb.totals,
              topClient: lb.clients[0],
              entries: lb.entries,
            };

            const isDiscord = /discord(app)?\.com/i.test(safeUrl);
            let hookRes: Response;

            if (isDiscord) {
              const png = await renderPodiumPng(podiumInput);
              const embedPayload = buildDiscordEmbedPayload(podiumInput, Boolean(png));
              if (png) {
                const form = new FormData();
                form.append('payload_json', JSON.stringify(embedPayload));
                form.append(
                  'files[0]',
                  new Blob([new Uint8Array(png)], { type: 'image/png' }),
                  'tokrank-podium.png'
                );
                hookRes = await fetch(safeUrl, { method: 'POST', body: form });
              } else {
                hookRes = await fetch(safeUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(embedPayload),
                });
              }
            } else {
              // Slack webhook (clean, emoji-free)
              const topLines = lb.entries.slice(0, 5).map(
                (e, idx) =>
                  `#${idx + 1} *${e.displayName}* — ${formatTokens(e.totalTokens)} tok (${formatCost(e.cost)}) · ${e.currentStreak}j`
              );
              const text = `*${settings.siteName} — Podium (${period})*\nTotal : *${formatTokens(lb.totals.totalTokens)}* tokens (${formatCost(lb.totals.cost)})\n\n${topLines.join('\n')}`;
              hookRes = await fetch(safeUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text }),
              });
            }

            sendJson(res, hookRes.ok ? 200 : 502, { ok: hookRes.ok, status: hookRes.status });
            return;
          }

          const dismissFlagMatch = pathname.match(/^\/api\/admin\/flags\/([a-z0-9-]+)\/dismiss$/i);
          if (dismissFlagMatch && method === 'POST') {
            const ok = db.dismissAnticheatFlag(dismissFlagMatch[1]);
            sendJson(res, ok ? 200 : 404, { ok });
            return;
          }

          const resetUsageMatch = pathname.match(/^\/api\/admin\/users\/([a-z0-9-]+)\/reset-usage$/i);
          if (resetUsageMatch && method === 'POST') {
            db.adminResetUserUsage(resetUsageMatch[1]);
            sendJson(res, 200, { ok: true });
            return;
          }

          if (pathname === '/api/admin/demo/seed' && method === 'POST') {
            const added = db.seedDemoUsers();
            sendJson(res, 200, { ok: true, added });
            return;
          }

          if (pathname === '/api/admin/demo/clear' && method === 'POST') {
            const removed = db.clearDemoUsers();
            sendJson(res, 200, { ok: true, removed });
            return;
          }

          const userAdminMatch = pathname.match(/^\/api\/admin\/users\/([a-z0-9-]+)$/i);
          if (userAdminMatch && method === 'PATCH') {
            const body = await readJsonBody(req, 16 * 1024);
            const updated = db.adminUpdateUser(user.id, userAdminMatch[1], {
              isHidden: body.isHidden !== undefined ? Boolean(body.isHidden) : undefined,
              isBanned: body.isBanned !== undefined ? Boolean(body.isBanned) : undefined,
              role: body.role === 'admin' || body.role === 'member' ? body.role : undefined,
            });
            sendJson(res, 200, { ok: true, user: updated });
            return;
          }

          if (userAdminMatch && method === 'DELETE') {
            const deleted = db.adminDeleteUser(user.id, userAdminMatch[1]);
            sendJson(res, deleted ? 200 : 404, { ok: deleted });
            return;
          }
        }

        sendJson(res, 404, { error: 'Route API introuvable.' });
        return;
      }

      // Static SPA files
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = path.resolve(webDir, safeRel);
      const targetFile =
        candidate.startsWith(webDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : path.join(webDir, 'index.html');

      if (!fs.existsSync(targetFile)) {
        res.writeHead(404, SECURITY_HEADERS);
        res.end('Web dashboard not found.');
        return;
      }
      const ext = path.extname(targetFile);
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      });
      fs.createReadStream(targetFile).pipe(res);
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Requête invalide' });
    }
  });

  server.listen(resolvedOpts.port, () => {
    console.log('');
    console.log(`TokRank Server listening at http://localhost:${resolvedOpts.port}`);
    console.log(`  Database:  ${resolvedOpts.dbPath}`);
    console.log(`  Discovery: http://localhost:${resolvedOpts.port}/.well-known/tokrank.json`);
    console.log('');
  });

  return server;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirect) {
  const port = Number(process.env.PORT || 4110);
  const dbPath = process.env.TOKRANK_DB_PATH || path.join(process.cwd(), 'tokrank.db');
  startServer({
    port,
    dbPath,
    passphrase: process.env.TOKRANK_PASSPHRASE,
    publicUrl: process.env.TOKRANK_PUBLIC_URL,
    trustProxy: process.env.TOKRANK_TRUST_PROXY === '1',
  });
}
