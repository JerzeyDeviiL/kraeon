// Public REST API under /api/v1/* authenticated by API tokens (Bearer).
// Tokens live in api_tokens with scopes 'v1:read' | 'v1:write' and an optional
// workspace scope. Per-token rate limiting is a fixed window (120 req/min).
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../../db/index.js';
import type { Guide, Step } from '../../../shared/types.js';
import { getGuide, createGuide, updateGuide, deleteGuide, listGuides } from '../../db/repo/guides.js';
import { listSteps, getStep, createStep, updateStep, deleteStep } from '../../db/repo/steps.js';
import { listGuideBranches } from '../../db/repo/branches.js';
import { findApiTokenUser, createApiToken, listApiTokens, revokeApiToken, sha256 } from '../../db/repo/capture.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { renderGuideHtml, renderGuideMarkdown, sanitizeHtml } from '../../../shared/exportHtml.js';
import { guideAccess, canWriteWorkspace } from '../perm.js';
import { imageVisiblePublicly } from './public.js';
import { enqueueWebhook } from '../../webhooks.js';
import { openapiSpec } from '../openapi.js';

const WINDOW_MS = 60_000;
const LIMIT = 120;
const buckets = new Map<string, { count: number; reset: number }>();

function rateOk(tokenHash: string): boolean {
  const now = Date.now();
  const b = buckets.get(tokenHash);
  if (!b || now > b.reset) {
    buckets.set(tokenHash, { count: 1, reset: now + WINDOW_MS });
    return true;
  }
  if (b.count >= LIMIT) return false;
  b.count++;
  return true;
}

interface TokenCtx {
  userId: string;
  write: boolean;
  workspaceId: string | null;
}

/** Authenticate a v1 Bearer token; returns null if invalid/rate-limited (reply already sent). */
async function v1Auth(db: DB, req: FastifyRequest, reply: FastifyReply): Promise<TokenCtx | null> {
  const header = req.headers.authorization;
  const raw = header?.startsWith('Bearer ') ? header.slice(7) : null;
  if (!raw || !raw.startsWith('krn_')) {
    await reply.code(401).send({ error: 'API token required (Authorization: Bearer krn_...)' });
    return null;
  }
  if (!rateOk(sha256(raw))) {
    await reply.code(429).send({ error: 'Rate limit exceeded (120/min)' });
    return null;
  }
  const found = findApiTokenUser(db, raw);
  if (!found || !found.scopes.startsWith('v1:')) {
    await reply.code(401).send({ error: 'Invalid or revoked token' });
    return null;
  }
  const row = db.prepare('SELECT workspace_id FROM api_tokens WHERE id = ?').get(found.tokenId) as
    | { workspace_id: string | null }
    | undefined;
  return { userId: found.userId, write: found.scopes === 'v1:write', workspaceId: row?.workspace_id ?? null };
}

function wsAllowed(ctx: TokenCtx, guide: Guide): boolean {
  return !ctx.workspaceId || guide.workspace_id === ctx.workspaceId;
}

function guideOut(g: Guide) {
  return {
    id: g.id,
    workspace_id: g.workspace_id,
    title: g.title,
    description: g.description,
    status: g.status,
    visibility: g.visibility,
    share_token: g.visibility === 'public' ? g.share_token : null,
    created_at: g.created_at,
    updated_at: g.updated_at,
  };
}

function stepOut(s: Step) {
  return {
    id: s.id,
    guide_id: s.guide_id,
    position: s.position,
    parent_step_id: s.parent_step_id,
    branch_key: s.branch_key,
    kind: s.kind,
    title: s.title,
    body_html: s.body_html,
    image_id: s.image_id,
    url: s.url,
    updated_at: s.updated_at,
  };
}

export function registerApiV1(app: FastifyInstance, db: DB): void {
  const base = '/api/v1';

  app.get(`${base}/openapi.json`, async () => openapiSpec);

  app.get(`${base}/workspaces`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx) return;
    const rows = ctx.workspaceId
      ? db.prepare('SELECT id, name, created_at FROM workspaces WHERE id = ? AND archived_at IS NULL').all(ctx.workspaceId)
      : (db
          .prepare(
            'SELECT w.id, w.name, w.created_at FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = ? AND w.archived_at IS NULL',
          )
          .all(ctx.userId) as { id: string; name: string; created_at: string }[]);
    return { workspaces: rows };
  });

  app.get(`${base}/guides`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx) return;
    const q = req.query as { workspace_id?: string };
    const wsIds = ctx.workspaceId
      ? [ctx.workspaceId]
      : (db.prepare('SELECT workspace_id FROM workspace_members WHERE user_id = ?').all(ctx.userId) as { workspace_id: string }[]).map((r) => r.workspace_id);
    const rows = wsIds
      .flatMap((w) => listGuides(db, { workspaceId: w }))
      .filter(
        (g) =>
          (!q.workspace_id || g.workspace_id === q.workspace_id) &&
          guideAccess(db, { id: ctx.userId } as never, g.id) !== null,
      );
    return { guides: rows.map(guideOut) };
  });

  app.get(`${base}/guides/:id`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    const access = g ? guideAccess(db, { id: ctx.userId } as never, id) : null;
    if (!g || !access || !wsAllowed(ctx, g)) return reply.code(404).send({ error: 'Not found' });
    const q = req.query as { format?: string };
    const steps = listSteps(db, id);
    if (q.format === 'markdown') {
      reply.header('Content-Type', 'text/markdown; charset=utf-8');
      return renderGuideMarkdown({ guide: g, steps, branches: listGuideBranches(db, id) }, (s) => (s.image_id && imageVisiblePublicly(db, s) ? `/api/images/${s.image_id}?variant=flattened` : null));
    }
    if (q.format === 'html') {
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return renderGuideHtml(
        { guide: g, steps, branches: listGuideBranches(db, id) },
        { mode: 'standalone', imageSrc: (s) => (s.image_id && imageVisiblePublicly(db, s) ? `/api/images/${s.image_id}?variant=flattened` : null) },
      );
    }
    return { guide: guideOut(g), steps: steps.map(stepOut), branches: listGuideBranches(db, id) };
  });

  const writeDenied = async (ctx: TokenCtx, reply: FastifyReply) => {
    if (!ctx.write) {
      await reply.code(403).send({ error: 'Token has read scope only' });
      return true;
    }
    return false;
  };

  app.post(`${base}/guides`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const body = req.body as { workspace_id?: string; title?: string; description?: string };
    if (!body.workspace_id || !body.title) return reply.code(400).send({ error: 'workspace_id and title required' });
    if (ctx.workspaceId && ctx.workspaceId !== body.workspace_id)
      return reply.code(403).send({ error: 'Token scoped to a different workspace' });
    if (!canWriteWorkspace(memberRole(db, body.workspace_id, ctx.userId)))
      return reply.code(403).send({ error: 'Write role required in that workspace' });
    const g = createGuide(db, {
      workspaceId: body.workspace_id,
      title: body.title,
      description: body.description ?? '',
      createdBy: ctx.userId,
    });
    enqueueWebhook(db, g.workspace_id, 'guide.created', { guide_id: g.id, title: g.title });
    return reply.code(201).send({ guide: guideOut(g) });
  });

  app.patch(`${base}/guides/:id`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g || guideAccess(db, { id: ctx.userId } as never, id) !== 'edit' || !wsAllowed(ctx, g))
      return reply.code(404).send({ error: 'Not found' });
    const body = req.body as { title?: string; description?: string; status?: 'draft' | 'published' };
    updateGuide(db, id, body);
    enqueueWebhook(db, g.workspace_id, 'guide.updated', { guide_id: id });
    if (body.status === 'published') enqueueWebhook(db, g.workspace_id, 'guide.published', { guide_id: id });
    return { guide: guideOut(getGuide(db, id)!) };
  });

  app.delete(`${base}/guides/:id`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g || guideAccess(db, { id: ctx.userId } as never, id) !== 'edit' || !wsAllowed(ctx, g))
      return reply.code(404).send({ error: 'Not found' });
    deleteGuide(db, id);
    enqueueWebhook(db, g.workspace_id, 'guide.deleted', { guide_id: id });
    return { ok: true };
  });

  app.get(`${base}/guides/:id/steps`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g || !guideAccess(db, { id: ctx.userId } as never, id) || !wsAllowed(ctx, g))
      return reply.code(404).send({ error: 'Not found' });
    return { steps: listSteps(db, id).map(stepOut) };
  });

  app.post(`${base}/guides/:id/steps`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g || guideAccess(db, { id: ctx.userId } as never, id) !== 'edit' || !wsAllowed(ctx, g))
      return reply.code(404).send({ error: 'Not found' });
    const body = req.body as {
      title?: string;
      kind?: Step['kind'];
      index?: number;
      parent_step_id?: string;
      branch_key?: string;
      body_html?: string;
    };
    const step = createStep(db, {
      guideId: id,
      title: body.title,
      kind: body.kind,
      index: body.index,
      parentStepId: body.parent_step_id ?? null,
      branchKey: body.branch_key ?? null,
    });
    if (body.body_html) updateStep(db, step.id, { body_html: sanitizeHtml(body.body_html) });
    return reply.code(201).send({ step: stepOut(getStep(db, step.id)!) });
  });

  app.patch(`${base}/steps/:id`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const { id } = req.params as { id: string };
    const s = getStep(db, id);
    if (!s || guideAccess(db, { id: ctx.userId } as never, s.guide_id) !== 'edit')
      return reply.code(404).send({ error: 'Not found' });
    const body = req.body as { title?: string; body_html?: string };
    if (typeof body.body_html === 'string') body.body_html = sanitizeHtml(body.body_html);
    updateStep(db, id, body);
    return { step: stepOut(getStep(db, id)!) };
  });

  app.delete(`${base}/steps/:id`, async (req, reply) => {
    const ctx = await v1Auth(db, req, reply);
    if (!ctx || (await writeDenied(ctx, reply))) return;
    const { id } = req.params as { id: string };
    const s = getStep(db, id);
    if (!s || guideAccess(db, { id: ctx.userId } as never, s.guide_id) !== 'edit')
      return reply.code(404).send({ error: 'Not found' });
    deleteStep(db, id);
    return { ok: true };
  });
}

// ---- token management (session-authed, under /api not /api/v1) ----

export function registerTokenRoutes(app: FastifyInstance, db: DB): void {
  app.post('/api/tokens', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const body = req.body as { name?: string; scopes?: string; workspace_id?: string };
    if (!body.name) return reply.code(400).send({ error: 'name required' });
    const scope = body.scopes === 'write' ? 'v1:write' : 'v1:read';
    const raw = 'krn_' + randomBytes(24).toString('base64url');
    const { id } = createApiToken(db, { userId: req.user.id, name: body.name, scopes: scope, rawToken: raw });
    if (body.workspace_id)
      db.prepare('UPDATE api_tokens SET workspace_id = ? WHERE id = ?').run(body.workspace_id, id);
    return reply.code(201).send({ id, token: raw }); // shown once
  });

  app.get('/api/tokens', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    return {
      tokens: [
        ...listApiTokens(db, req.user.id, 'v1:read'),
        ...listApiTokens(db, req.user.id, 'v1:write'),
      ],
    };
  });

  app.delete('/api/tokens/:id', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const { id } = req.params as { id: string };
    return { ok: revokeApiToken(db, req.user.id, id) };
  });
}

export function newId(): string {
  return randomUUID();
}
