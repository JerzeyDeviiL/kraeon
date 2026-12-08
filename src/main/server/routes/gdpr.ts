// GDPR & data controls: export my data, self-delete, admin delete-user,
// delete-all-data (owner, typed confirmation). Destructive paths are tested
// only against temp data dirs.
import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import type { DB } from '../../db/index.js';
import { verifyPassword } from '../../security.js';

import { audit, pruneAudit } from '../../audit.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { getGuide } from '../../db/repo/guides.js';
import { tourPayload } from './public.js';
import { guideAccess, requireOrgAdmin, isOrgAdmin} from '../perm.js';

export function registerGdprRoutes(app: FastifyInstance, db: DB): void {


  // Download my data: JSON dump of the user's footprint (+ image paths).
  app.get('/api/me/export', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const uid = req.user.id;
    const dump = {
      exported_at: new Date().toISOString(),
      user: db.prepare('SELECT id, email, name, org_role, created_at, deactivated_at FROM users WHERE id = ?').get(uid),
      memberships: db.prepare('SELECT * FROM workspace_members WHERE user_id = ?').all(uid),
      guides_authored: db.prepare('SELECT id, title, status, created_at, updated_at FROM guides WHERE created_by = ?').all(uid),
      steps_authored: db.prepare('SELECT s.id, s.guide_id, s.title, s.created_at FROM steps s JOIN guides g ON g.id = s.guide_id WHERE g.created_by = ?').all(uid),
      view_events: db.prepare('SELECT guide_id, source, duration_ms, max_step, created_at FROM view_events WHERE viewer_key = ?').all(uid),
      sessions_active: (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(uid) as { n: number }).n,
      api_tokens: db.prepare('SELECT id, name, scopes, created_at, last_used_at FROM api_tokens WHERE user_id = ?').all(uid),
      audit_entries: db.prepare('SELECT action, entity, entity_id, created_at FROM audit_log WHERE actor_id = ?').all(uid),
      pins: db.prepare('SELECT * FROM pins WHERE user_id = ?').all(uid),
    };
    audit(db, uid, 'gdpr.export', 'user', uid);
    reply.header('Content-Disposition', 'attachment; filename="kraeon-my-data.json"');
    return reply.send(dump);
  });

  // Self-delete (re-auth). Owned guides are deleted with the account.
  app.post('/api/me/delete', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const body = req.body as { password?: string };
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id) as { password_hash: string };
    // A passwordless (Solo-created) profile has no hash to verify against.
    if (row.password_hash && (!body.password || !verifyPassword(body.password, row.password_hash)))
      return reply.code(403).send({ error: 'Password confirmation failed' });
    const result = deleteUserData(db, req.user.id);
    audit(db, null, 'gdpr.self_delete', 'user', req.user.id, result);
    return { ok: true, ...result };
  });

  // Admin deletes another user's data (org admin).
  app.post('/api/org/users/:id/delete', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    if (id === req.user!.id) return reply.code(400).send({ error: 'Use self-delete for your own account' });
    const target = db.prepare('SELECT org_role FROM users WHERE id = ?').get(id) as { org_role: string } | undefined;
    if (!target) return reply.code(404).send({ error: 'User not found' });
    // only an owner may delete an owner; the last active owner is untouchable
    if (target.org_role === 'owner') {
      if (req.user!.org_role !== 'owner')
        return reply.code(403).send({ error: 'Only an owner can delete an owner account' });
      const owners = (db.prepare("SELECT COUNT(*) AS n FROM users WHERE org_role = 'owner' AND deactivated_at IS NULL").get() as { n: number }).n;
      if (owners <= 1) return reply.code(409).send({ error: 'The last owner cannot be deleted' });
    }
    const result = deleteUserData(db, id);
    audit(db, req.user!.id, 'gdpr.admin_delete', 'user', id, result);
    return { ok: true, ...result };
  });

  // Delete ALL data — owner only, typed confirmation "DELETE ALL DATA".
  app.post('/api/org/delete-all', async (req, reply) => {
    if (!req.user || req.user.org_role !== 'owner')
      return reply.code(403).send({ error: 'Owner only' });
    const body = req.body as { confirm?: string };
    if (body.confirm !== 'DELETE ALL DATA')
      return reply.code(400).send({ error: 'Type DELETE ALL DATA to confirm' });
    audit(db, req.user.id, 'gdpr.delete_all', 'org');
    const tables = [
      'view_events', 'webhook_deliveries', 'webhooks', 'guide_access', 'invites', 'pins',
      'audit_log', 'api_tokens', 'sessions', 'capture_sessions', 'branches', 'steps', 'guides',
      'videos', 'images', 'workspace_members', 'workspaces', 'users', 'org', 'integration_targets', 'settings',
    ];
    for (const t of tables) {
      try {
        db.prepare(`DELETE FROM ${t}`).run();
      } catch { /* table may not exist */ }
    }
    return { ok: true };
  });
}

export function deleteUserData(db: DB, userId: string): { guides_deleted: number; anonymized: number } {
  const guides = db.prepare('SELECT id FROM guides WHERE created_by = ?').all(userId) as { id: string }[];
  for (const g of guides) db.prepare('DELETE FROM guides WHERE id = ?').run(g.id);
  db.prepare('DELETE FROM workspace_members WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(userId);
  db.prepare('DELETE FROM pins WHERE user_id = ?').run(userId);
  db.prepare('UPDATE view_events SET viewer_key = NULL WHERE viewer_key = ?').run(userId);
  const anon = db.prepare('UPDATE audit_log SET actor_id = NULL WHERE actor_id = ?').run(userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  return { guides_deleted: guides.length, anonymized: Number(anon.changes) };
}

// ---------- audit log query (org admin) ----------
export function registerAuditRoutes(app: FastifyInstance, db: DB): void {
  app.get('/api/org/audit', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    pruneAudit(db);
    const q = req.query as { actor?: string; action?: string; from?: string; to?: string; page?: string; format?: string };
    const conds: string[] = ['1=1'];
    const args: string[] = [];
    if (q.actor) {
      conds.push('(a.actor_id = ? OR u.email LIKE ?)');
      args.push(q.actor, `%${q.actor}%`);
    }
    if (q.action) {
      conds.push('a.action LIKE ?');
      args.push(`%${q.action}%`);
    }
    if (q.from) {
      conds.push('a.created_at >= ?');
      args.push(q.from);
    }
    if (q.to) {
      conds.push('a.created_at <= ?');
      args.push(q.to);
    }
    const page = Math.max(0, Number(q.page) || 0);
    const rows = db
      .prepare(
        `SELECT a.*, u.email AS actor_email, u.name AS actor_name FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE ${conds.join(' AND ')} ORDER BY a.created_at DESC LIMIT 200 OFFSET ?`,
      )
      .all(...args, page * 200) as { actor_id: string; action: string; entity: string; entity_id: string; data_json: string; created_at: string; actor_email: string }[];
    if (q.format === 'csv') {
      const csv = ['timestamp,actor,action,entity,entity_id,data']
        .concat(rows.map((r) => [r.created_at, r.actor_email ?? r.actor_id ?? '', r.action, r.entity ?? '', r.entity_id ?? '', (r.data_json ?? '').replaceAll('"', '""')].map((c) => `"${c}"`).join(',')))
        .join('\n');
      reply.header('Content-Type', 'text/csv').header('Content-Disposition', 'attachment; filename="audit.csv"');
      return reply.send(csv);
    }
    return { entries: rows };
  });
}

// ---------- pins ----------
export function registerPinRoutes(app: FastifyInstance, db: DB): void {
  app.get('/api/pins', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const q = req.query as { workspace_id?: string };
    if (q.workspace_id && !memberRole(db, q.workspace_id, req.user.id))
      return reply.code(403).send({ error: 'Not a member of this workspace' });
    const rows = q.workspace_id
      ? db.prepare('SELECT p.*, g.title AS guide_title FROM pins p JOIN guides g ON g.id = p.guide_id WHERE g.workspace_id = ?').all(q.workspace_id)
      : db.prepare('SELECT p.*, g.title AS guide_title FROM pins p JOIN guides g ON g.id = p.guide_id WHERE g.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)').all(req.user.id);
    return { pins: rows };
  });

  app.post('/api/pins', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const body = req.body as { guide_id?: string; page_url?: string };
    if (!body.guide_id || !body.page_url) return reply.code(400).send({ error: 'guide_id and page_url required' });
    const g = db.prepare('SELECT workspace_id FROM guides WHERE id = ?').get(body.guide_id) as { workspace_id: string } | undefined;
    if (!g || !memberRole(db, g.workspace_id, req.user.id)) return reply.code(403).send({ error: 'No access' });
    const id = randomUUID();
    db.prepare('INSERT INTO pins (id, guide_id, user_id, page_url, created_at) VALUES (?,?,?,?,?)').run(id, body.guide_id, req.user.id, body.page_url, new Date().toISOString());
    audit(db, req.user.id, 'pin.created', 'guide', body.guide_id, { page_url: body.page_url });
    return reply.code(201).send({ id });
  });

  // Guide Me tour payload (authed, for the extension popup).
  app.get('/api/guides/:id/tour', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g) return reply.code(404).send({ error: 'Guide not found' });
    const access = guideAccess(db, req.user, g.id);
    if (!access) return reply.code(403).send({ error: 'No access to this guide' });
    return tourPayload(db, g as never, (s) => `/api/images/${(s as { image_id: string }).image_id}?variant=flattened`);
  });

  app.delete('/api/pins/:id', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Sign in required' });
    const { id } = req.params as { id: string };
    const pin = db
      .prepare('SELECT p.user_id, g.workspace_id FROM pins p JOIN guides g ON g.id = p.guide_id WHERE p.id = ?')
      .get(id) as { user_id: string; workspace_id: string } | undefined;
    if (!pin) return reply.code(404).send({ error: 'Pin not found' });
    const orgAdmin = isOrgAdmin(req.user);
    const wsRole = memberRole(db, pin.workspace_id, req.user.id);
    const wsAdmin = wsRole === 'admin';
    if (pin.user_id !== req.user.id && !orgAdmin && !wsAdmin)
      return reply.code(403).send({ error: 'Only the pin owner or a workspace/org admin can remove this pin' });
    db.prepare('DELETE FROM pins WHERE id = ?').run(id);
    return { ok: true };
  });
}

// glob match: "https://app.example.com/billing/*" → regex
export function globToRegex(glob: string): RegExp {
  return new RegExp('^' + glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}
