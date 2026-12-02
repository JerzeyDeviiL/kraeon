import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { allSettings, setSetting } from '../db/repo/settings.js';
import { startWebhookWorker } from '../webhooks.js';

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
}

export async function createServer(opts: ServerOptions): Promise<FastifyInstance> {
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

  app.addHook('onRequest', async (req) => {
    authenticate(opts.db, req);
  });

  // /embed/* is framable by design; everything else denies framing.
  app.addHook('onSend', async (req, reply) => {
    if (!req.url.startsWith('/embed/') && !req.url.startsWith('/api/')) {
      reply.header('X-Frame-Options', 'DENY');
    }
  });

  // Public auth/setup + share/embed routes (no auth required)
  authRoutes(app);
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
      settings: allSettings(opts.db),
      dataDir: opts.dataDir ?? app.dataDir,
      appVersion: opts.appVersion ?? '',
    }));
    authed.put('/api/settings', async (req) => {
      const body = req.body as Record<string, string>;
      for (const [k, v] of Object.entries(body ?? {})) setSetting(opts.db, k, String(v));
      return { settings: allSettings(opts.db) };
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
