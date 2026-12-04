// Webhook management routes (session auth, workspace editors/admins).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DB } from '../../db/index.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { roleRank } from '../perm.js';
import { WEBHOOK_EVENTS, signPayload, flushWebhooks, webhookUrlAllowed } from '../../webhooks.js';

export function registerWebhookRoutes(app: FastifyInstance, db: DB): void {
  const allowed = (req: { user: { id: string } | null }, wsId: string) =>
    !!req.user && roleRank(memberRole(db, wsId, req.user.id)) >= 2;

  app.get('/api/workspaces/:id/webhooks', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!allowed(req, id)) return reply.code(403).send({ error: 'No access' });
    const hooks = db.prepare('SELECT * FROM webhooks WHERE workspace_id = ? ORDER BY created_at').all(id) as {
      id: string;
      events_json: string;
    }[];
    return {
      hooks: hooks.map((h) => {
        const { secret, ...rest } = h as { secret?: string | null } & Record<string, unknown>;
        return { ...rest, has_secret: !!secret, events: JSON.parse((h as { events_json: string }).events_json || '[]') };
      }),
      available_events: WEBHOOK_EVENTS,
    };
  });

  app.post('/api/workspaces/:id/webhooks', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!allowed(req, id)) return reply.code(403).send({ error: 'No access' });
    const body = req.body as { url?: string; secret?: string; events?: string[] };
    if (!body.url || !/^https?:\/\//.test(body.url)) return reply.code(400).send({ error: 'http(s) url required' });
    if (!(await webhookUrlAllowed(body.url)))
      return reply.code(400).send({ error: 'Webhook URL must resolve to a public address' });
    const events = (body.events ?? []).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e));
    if (!events.length) return reply.code(400).send({ error: 'At least one valid event required' });
    const hid = randomUUID();
    db.prepare('INSERT INTO webhooks (id, workspace_id, url, secret, events_json, created_at) VALUES (?,?,?,?,?,?)').run(
      hid, id, body.url, body.secret ?? null, JSON.stringify(events), new Date().toISOString(),
    );
    return reply.code(201).send({ id: hid });
  });

  app.delete('/api/webhooks/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const hook = db.prepare('SELECT workspace_id FROM webhooks WHERE id = ?').get(id) as { workspace_id: string } | undefined;
    if (!hook || !allowed(req, hook.workspace_id)) return reply.code(404).send({ error: 'Not found' });
    db.prepare('DELETE FROM webhooks WHERE id = ?').run(id);
    return { ok: true };
  });

  app.get('/api/webhooks/:id/deliveries', async (req, reply) => {
    const { id } = req.params as { id: string };
    const hook = db.prepare('SELECT workspace_id FROM webhooks WHERE id = ?').get(id) as { workspace_id: string } | undefined;
    if (!hook || !allowed(req, hook.workspace_id)) return reply.code(404).send({ error: 'Not found' });
    return {
      deliveries: db
        .prepare('SELECT id, event, status, attempts, response_code, error, created_at FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT 50')
        .all(id),
    };
  });

  app.post('/api/webhooks/:id/test', async (req, reply) => {
    const { id } = req.params as { id: string };
    const hook = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id) as
      | { workspace_id: string; url: string; secret: string | null }
      | undefined;
    if (!hook || !allowed(req, hook.workspace_id)) return reply.code(404).send({ error: 'Not found' });
    if (!(await webhookUrlAllowed(hook.url)))
      return reply.code(400).send({ error: 'Webhook URL resolves to a blocked address' });
    const body = JSON.stringify({ event: 'test', workspace_id: hook.workspace_id, at: new Date().toISOString(), data: { ping: true } });
    const ts = Math.floor(Date.now() / 1000).toString();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Kraeon-Timestamp': ts };
    if (hook.secret) headers['X-Kraeon-Signature'] = signPayload(hook.secret, ts, body);
    try {
      const res = await fetch(hook.url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      return { ok: res.ok, status: res.status };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'network error' };
    }
  });

  // Retry any pending deliveries now (used by tests + a "retry now" affordance).
  app.post('/api/webhooks/flush', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    await flushWebhooks(db);
    return { ok: true };
  });
}
