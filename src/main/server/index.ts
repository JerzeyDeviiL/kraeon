import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { zipSync } from 'fflate';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import type { DB } from '../db/index.js';
import { authenticate, requireAuth } from './context.js';
import { authRoutes } from './routes/auth.js';
import { workspaceRoutes } from './routes/workspaces.js';
import { guideRoutes } from './routes/guides.js';
import { stepRoutes } from './routes/steps.js';
import { branchRoutes } from './routes/branches.js';
import { imageRoutes } from './routes/images.js';
import { capturePublicRoutes, captureRoutes } from './routes/capture.js';
import { videoRoutes } from './routes/videos.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerAdminRoutes, registerInviteRoutes } from './routes/admin.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerApiV1, registerTokenRoutes } from './routes/apiV1.js';
import { registerScimRoutes } from './routes/scim.js';
import { registerSsoRoutes } from './routes/sso.js';
import { registerGdprRoutes, registerAuditRoutes, registerPinRoutes } from './routes/gdpr.js';
import { allSettings, setSetting, getSetting } from '../db/repo/settings.js';
import { isOrgAdmin, isWorkspaceRole } from './perm.js';
import { startWebhookWorker } from '../webhooks.js';
import { registerSoloGuard } from './soloGuard.js';
import type { Edition } from '../../shared/edition.js';

// ---- settings write allowlist ----
// Only keys the Settings/Security UI legitimately edits. scim.*, integration
// secrets and anything else are never writable through this route.
const SETTINGS_WRITABLE = new Set([
  'capture.autoBlurPii', 'capture.autoZoom', 'capture.desktopIncludeText',
  'export.gifSecs', 'export.pdfPageSize', 'export.videoSecs',
  'server.port', 'team.enabled', 'team.https',
  'analytics.disabled', 'audit.retentionDays',
  'sso.google.enabled', 'sso.google.clientId', 'sso.google.clientSecret',
  'sso.saml.enabled', 'sso.saml.entryPoint', 'sso.saml.cert', 'sso.saml.issuer',
  'sso.allowedDomains', 'sso.jit', 'sso.jitWorkspace', 'sso.jitRole', 'sso.require', 'sso.groupMap',
]);

const BOOL_SETTINGS = new Set([
  'capture.autoBlurPii', 'capture.autoZoom', 'capture.desktopIncludeText',
  'team.enabled', 'team.https', 'analytics.disabled',
  'sso.google.enabled', 'sso.saml.enabled', 'sso.jit', 'sso.require',
]);

/** Returns an error string when the value is invalid, else null. */
function validateSetting(key: string, val: string): string | null {
  if (BOOL_SETTINGS.has(key)) return val === '0' || val === '1' ? null : 'must be 0 or 1';
  if (key === 'server.port') {
    const p = Number(val);
    return Number.isInteger(p) && p >= 1024 && p <= 65535 ? null : 'must be a port between 1024 and 65535';
  }
  if (key === 'audit.retentionDays' || key === 'export.gifSecs' || key === 'export.videoSecs') {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? null : 'must be a non-negative number';
  }
  if (key === 'sso.jitRole') return isWorkspaceRole(val) ? null : 'must be admin, editor or viewer';
  if (key === 'sso.groupMap') {
    try {
      const map = JSON.parse(val) as Record<string, string>;
      for (const target of Object.values(map)) {
        const role = String(target).split(':').pop();
        if (!isWorkspaceRole(role)) return 'groupMap values must be "workspaceId:admin|editor|viewer"';
      }
      return null;
    } catch {
      return 'must be valid JSON';
    }
  }
  if (val.length > 4000) return 'value too long';
  return null;
}

// Secrets never leave the server: scim token hash dropped entirely, google
// client secret replaced by a 'set' flag.
function publicSettings(db: DB): Record<string, string> {
  const all = allSettings(db);
  const { 'scim.tokenHash': _scim, 'sso.google.clientSecret': _sec, ...rest } = all;
  return {
    ...rest,
    'sso.google.clientSecret': '',
    'sso.google.clientSecretSet': all['sso.google.clientSecret'] ? '1' : '0',
  };
}

export interface ServerOptions {
  db: DB;
  dataDir: string;
  /** TLS credentials for Team-mode HTTPS. */
  https?: { key: string; cert: string };
  /** Built renderer output; enables SPA serving at / with history fallback. */
  staticDir?: string;
  /** Built browser extension dir; enables /api/extension.zip download. */
  extensionDir?: string;
  /** Directory containing LICENSE / TRADEMARKS.md / THIRD_PARTY_NOTICES.txt. */
  legalDir?: string;
  /** App version reported by /api/settings (for the About section). */
  appVersion?: string;
  /** Extra origins allowed in dev (electron-vite dev server). */
  corsOrigins?: string[];
  /** Hostnames allowed in the Host header (DNS-rebinding guard). Injectable for tests. */
  allowedHosts?: () => string[];
  /** Product edition; 'solo' is single-user (no sign-in, no team features). */
  edition?: Edition;
}

export async function createServer(opts: ServerOptions): Promise<FastifyInstance> {
  const edition: Edition = opts.edition ?? 'team';
  const app = Fastify(
    (opts.https
      ? { logger: false, https: { key: opts.https.key, cert: opts.https.cert } }
      : { logger: false }) as never,
  ) as unknown as FastifyInstance;
  app.decorate('db', opts.db);
  app.decorate('dataDir', opts.dataDir);

  await app.register(cors, {
    origin: opts.corsOrigins && opts.corsOrigins.length > 0 ? opts.corsOrigins : false,
    credentials: true,
  });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });

  // Host allowlist: loopback always; Team mode adds interface IPs + hostname.
  // Stops DNS-rebinding attacks that would let a web page drive the API.
  const allowedHosts =
    opts.allowedHosts ??
    (() => {
      const list = ['127.0.0.1', 'localhost', '::1'];
      // Solo ignores team.* settings entirely — always loopback only.
      if (edition === 'team' && getSetting(opts.db, 'team.enabled') === '1') {
        for (const infos of Object.values(os.networkInterfaces()))
          for (const i of infos ?? []) if (i && !i.internal) list.push(i.address);
        const hn = os.hostname().toLowerCase();
        list.push(hn, `${hn}.local`);
      }
      return list;
    });
  const hostName = (h: string | undefined): string => {
    const v = (h ?? '').trim().toLowerCase();
    if (v.startsWith('[')) return v.slice(1, v.indexOf(']'));
    return v.split(':')[0];
  };

  app.addHook('onRequest', async (req, reply) => {
    const name = hostName(req.headers.host);
    if (!name || !allowedHosts().includes(name)) {
      return reply.code(421).send({ error: 'Host not allowed' });
    }
    // CSRF defense in depth: cross-origin writes with cookies are rejected.
    // Bearer-token requests (extension, scripts) are exempt — they can't be
    // forged by a browser page anyway. Extension origins (chrome-extension://)
    // are also exempt: a web page cannot forge that Origin, and the pairing
    // exchange itself carries no token yet.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin && !req.headers.authorization) {
      let oh = '';
      let proto = '';
      try {
        const u = new URL(req.headers.origin);
        oh = hostName(u.host);
        proto = u.protocol;
      } catch {
        /* invalid origin → blocked below */
      }
      const isExtension = proto === 'chrome-extension:' || proto === 'moz-extension:';
      if (!isExtension && (!oh || !allowedHosts().includes(oh))) {
        return reply.code(403).send({ error: 'Cross-origin request blocked' });
      }
    }
  });

  app.addHook('onRequest', async (req) => {
    authenticate(opts.db, req);
  });

  // Solo: multi-user/provisioning route families answer 404 (see soloGuard.ts).
  if (edition === 'solo') registerSoloGuard(app);

  // Security headers on everything; CSP on the SPA document only
  // (/s/* and /embed/* set their own nonce-based CSP).
  const SPA_CSP =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; " +
    "img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self' data:; connect-src 'self' data: blob:; object-src 'none'; " +
    "base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    const url = req.url;
    const ctype = String(reply.getHeader('content-type') ?? '');
    if (
      !url.startsWith('/api/') &&
      !url.startsWith('/embed/') &&
      !url.startsWith('/s/') &&
      ctype.includes('text/html')
    ) {
      reply.header('Content-Security-Policy', SPA_CSP);
    }
    // /embed/* is framable by design; everything else denies framing.
    if (!url.startsWith('/embed/') && !url.startsWith('/api/')) {
      reply.header('X-Frame-Options', 'DENY');
    }
  });

  // Public auth/setup + share/embed routes (no auth required)
  authRoutes(app, edition);
  capturePublicRoutes(app);
  registerPublicRoutes(app, opts.db);
  registerInviteRoutes(app, opts.db);
  registerSsoRoutes(app, opts.db);
  registerScimRoutes(app, opts.db);
  registerApiV1(app, opts.db);

  // Public legal documents (AGPL §13 / trademark terms) — unauthenticated so
  // Team-mode browser users can read them too.
  for (const [route, file] of [
    ['/legal/license', 'LICENSE'],
    ['/legal/notices', 'THIRD_PARTY_NOTICES.txt'],
    ['/legal/trademarks', 'TRADEMARKS.md'],
  ] as const) {
    app.get(route, async (_req, reply) => {
      const p = opts.legalDir ? join(opts.legalDir, file) : '';
      if (!p || !existsSync(p)) return reply.code(404).send({ error: 'Not found' });
      return reply.type('text/plain; charset=utf-8').send(readFileSync(p, 'utf8'));
    });
  }

  // Everything else requires auth
  app.register(async (authed) => {
    authed.addHook('onRequest', requireAuth);
    workspaceRoutes(authed);
    guideRoutes(authed);
    stepRoutes(authed);
    branchRoutes(authed);
    imageRoutes(authed);
    captureRoutes(authed);
    videoRoutes(authed);
    registerAdminRoutes(authed, opts.db);
    registerWebhookRoutes(authed, opts.db);
    registerTokenRoutes(authed, opts.db);
    registerGdprRoutes(authed, opts.db);
    registerAuditRoutes(authed, opts.db);
    registerPinRoutes(authed, opts.db);

    authed.get('/api/settings', async () => ({
      settings: publicSettings(opts.db),
      dataDir: opts.dataDir ?? app.dataDir,
      appVersion: opts.appVersion ?? '',
    }));
    authed.put('/api/settings', async (req, reply) => {
      // Org admins only — these keys control SSO, team exposure, PII blurring.
      if (!isOrgAdmin(req.user)) {
        return reply.code(403).send({ error: 'Only org admins can change settings' });
      }
      const entries = Object.entries((req.body ?? {}) as Record<string, unknown>)
        .map(([k, v]) => [k, String(v ?? '')] as const);
      // validate everything before writing anything — a bad key must not
      // leave earlier keys half-applied
      for (const [k, val] of entries) {
        // Solo has no team mode, SSO or SCIM — those keys are meaningless there.
        if (edition === 'solo' && /^(team\.|sso\.|scim\.)/.test(k)) {
          return reply.code(400).send({ error: `Unknown or protected setting: ${k}` });
        }
        if (!SETTINGS_WRITABLE.has(k)) {
          return reply.code(400).send({ error: `Unknown or protected setting: ${k}` });
        }
        const err = validateSetting(k, val);
        if (err) return reply.code(400).send({ error: `${k}: ${err}` });
      }
      for (const [k, val] of entries) {
        // empty google client secret keeps the stored one
        if (k === 'sso.google.clientSecret' && val === '') continue;
        setSetting(opts.db, k, val);
      }
      return { settings: publicSettings(opts.db) };
    });
    authed.get('/api/health', async () => ({ ok: true }));

    // Downloadable zip of the bundled browser extension.
    authed.get('/api/extension.zip', async (req, reply) => {
      const dir = opts.extensionDir;
      if (!dir || !existsSync(dir)) return reply.code(404).send({ error: 'Extension not bundled.' });
      const files: Record<string, Uint8Array> = {};
      const walk = (d: string, p: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const fp = join(d, e.name);
          if (e.isDirectory()) walk(fp, `${p}${e.name}/`);
          else files[`kraeon-capture/${p}${e.name}`] = new Uint8Array(readFileSync(fp));
        }
      };
      walk(dir, '');
      const zipped = zipSync(files, { level: 6 });
      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', 'attachment; filename="kraeon-capture-extension.zip"');
      return reply.send(Buffer.from(zipped));
    });
  });

  // Serve the built SPA (Team mode + Electron prod both load from the server)
  if (opts.staticDir && existsSync(join(opts.staticDir, 'index.html'))) {
    // registered in one context so reply.sendFile (added by @fastify/static)
    // is available to the history-fallback handler
    await app.register(async (spa) => {
      await spa.register(fastifyStatic, { root: opts.staticDir!, index: ['index.html'] });
      spa.setNotFoundHandler((req, reply) => {
        if (req.method === 'GET' && !req.url.startsWith('/api/')) {
          return reply.sendFile('index.html');
        }
        return reply.code(404).send({ error: 'Not found.' });
      });
    });
  }

  startWebhookWorker(opts.db);
  return app;
}

/** Listen on 127.0.0.1:port, scanning upward if the port is taken. */
export async function listen(
  app: FastifyInstance,
  preferredPort: number,
  host = '127.0.0.1',
  maxAttempts = 20,
): Promise<{ port: number; url: string }> {
  for (let i = 0; i < maxAttempts; i++) {
    const port = preferredPort + i;
    try {
      await app.listen({ port, host });
      return { port, url: `http://${host}:${port}` };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    }
  }
  throw new Error(`No free port found in range ${preferredPort}-${preferredPort + maxAttempts - 1}`);
}
