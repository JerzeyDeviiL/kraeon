// Phase-5 admin routes: view analytics, invites, members, per-guide access
// overrides, webhooks CRUD, org admin. Permission checks go through perm.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DB } from '../../db/index.js';
import type { WorkspaceRole } from '../../../shared/types.js';
import { getGuide } from '../../db/repo/guides.js';
import { memberRole, listMembers, addMember } from '../../db/repo/workspaces.js';
import { createUser, findUserByEmail } from '../../db/repo/users.js';
import { hashPassword } from '../../security.js';
import { createSession } from '../../db/repo/sessions.js';
import { getSetting, setSetting } from '../../db/repo/settings.js';
import {
  guideAccess, roleRank, publicLinksAllowed, analyticsEnabled,
  requireSession, requireOrgAdmin, isWorkspaceRole, isGuideAccessRole, isOrgRole,
} from '../perm.js';
import { setSessionCookie } from '../context.js';
import { ssoConfig } from '../../sso.js';
import { enqueueWebhook } from '../../webhooks.js';
import { audit } from '../../audit.js';
import { newShareToken } from './public.js';

function pendingPii(db: DB, guideId: string): number {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM steps WHERE guide_id = ? AND pii_status = 'pending'").get(guideId) as { n: number }
  ).n;
}

export function registerAdminRoutes(app: FastifyInstance, db: DB): void {
  // ---------- guide visibility / share token ----------
  app.patch('/api/guides/:id/visibility', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { visibility?: 'private' | 'workspace' | 'public' };
    if (guideAccess(db, req.user, id) !== 'edit') return reply.code(403).send({ error: 'No access' });
    if (!body.visibility) return reply.code(400).send({ error: 'visibility required' });
    if (body.visibility === 'public' && !publicLinksAllowed(db))
      return reply.code(403).send({ error: 'Public links are disabled by your organization' });
    if (body.visibility === 'public' && pendingPii(db, id) > 0)
      return reply.code(409).send({ error: 'Sensitive-data scan still pending; try again in a moment', pending: pendingPii(db, id) });
    const token = body.visibility === 'public' ? (getGuide(db, id)?.share_token ?? newShareToken()) : null;
    db.prepare('UPDATE guides SET visibility = ?, share_token = ? WHERE id = ?').run(body.visibility, token, id);
    audit(db, req.user!.id, 'guide.visibility_changed', 'guide', id, { visibility: body.visibility });
    return { guide: getGuide(db, id), share_url: token ? `/s/${token}` : null };
  });

  app.post('/api/guides/:id/share-token', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    if (guideAccess(db, req.user, id) !== 'edit') return reply.code(403).send({ error: 'No access' });
    const g = getGuide(db, id)!;
    const token = g.visibility === 'public' ? newShareToken() : null;
    db.prepare('UPDATE guides SET share_token = ? WHERE id = ?').run(token, id);
    return { share_token: token, share_url: token ? `/s/${token}` : null };
  });

  // ---------- per-guide access overrides ----------
  app.get('/api/guides/:id/access', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    const g = getGuide(db, id);
    if (!g || !guideAccess(db, req.user, id)) return reply.code(404).send({ error: 'Not found' });
    const overrides = db
      .prepare('SELECT ga.user_id, ga.role, u.name, u.email FROM guide_access ga JOIN users u ON u.id = ga.user_id WHERE ga.guide_id = ?')
      .all(id);
    return { overrides, members: listMembers(db, g!.workspace_id) };
  });

  app.put('/api/guides/:id/access/:userId', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id, userId } = req.params as { id: string; userId: string };
    const body = req.body as { role?: 'view' | 'edit' };
    if (guideAccess(db, req.user, id) !== 'edit') return reply.code(403).send({ error: 'No access' });
    if (!isGuideAccessRole(body.role)) return reply.code(400).send({ error: 'role must be view or edit' });
    // the target must belong to the guide's workspace
    const g = getGuide(db, id)!;
    if (!memberRole(db, g.workspace_id, userId)) return reply.code(400).send({ error: 'User is not a member of this workspace' });
    db.prepare('INSERT INTO guide_access (guide_id, user_id, role) VALUES (?,?,?) ON CONFLICT (guide_id, user_id) DO UPDATE SET role = excluded.role').run(id, userId, body.role);
    return { ok: true };
  });

  app.delete('/api/guides/:id/access/:userId', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id, userId } = req.params as { id: string; userId: string };
    if (guideAccess(db, req.user, id) !== 'edit') return reply.code(403).send({ error: 'No access' });
    db.prepare('DELETE FROM guide_access WHERE guide_id = ? AND user_id = ?').run(id, userId);
    return { ok: true };
  });

  // ---------- analytics ----------
  app.get('/api/analytics', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const q = req.query as { workspace_id?: string; from?: string; to?: string };
    const from = q.from ?? '1970-01-01';
    const to = q.to ?? '2999-12-31';
    const args: (string | number)[] = [from, to];
    let wsCond = '';
    if (q.workspace_id) {
      wsCond = ' AND g.workspace_id = ?';
      args.push(q.workspace_id);
      if (!memberRole(db, q.workspace_id, req.user!.id)) return reply.code(403).send({ error: 'No access' });
    } else {
      wsCond = ' AND g.workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)';
      args.push(req.user!.id);
    }
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS views, COUNT(DISTINCT v.viewer_key) AS uniques,
                AVG(CASE WHEN v.max_step > 0 THEN v.max_step END) AS avg_max_step
         FROM view_events v JOIN guides g ON g.id = v.guide_id
         WHERE v.created_at BETWEEN ? AND ?${wsCond}`,
      )
      .get(...args);
    const perGuide = db
      .prepare(
        `SELECT g.id, g.title, COUNT(*) AS views, COUNT(DISTINCT v.viewer_key) AS uniques,
                AVG(v.duration_ms) AS avg_duration_ms, AVG(v.max_step) AS avg_max_step,
                (SELECT COUNT(*) FROM steps s WHERE s.guide_id = g.id) AS steps
         FROM view_events v JOIN guides g ON g.id = v.guide_id
         WHERE v.created_at BETWEEN ? AND ?${wsCond}
         GROUP BY g.id ORDER BY views DESC`,
      )
      .all(...args);
    const rawSeries = db
      .prepare(
        `SELECT substr(v.created_at, 1, 10) AS day, COUNT(*) AS views
         FROM view_events v JOIN guides g ON g.id = v.guide_id
         WHERE v.created_at BETWEEN ? AND ?${wsCond}
         GROUP BY day ORDER BY day`,
      )
      .all(...args) as { day: string; views: number }[];
    // One bucket per day across the range (zero-fill), capped at 366 days.
    const byDay = new Map(rawSeries.map((r) => [r.day, r.views]));
    const d0 = new Date(rawSeries.length ? Math.min(Date.parse(from), Date.parse(rawSeries[0].day)) : Date.parse(from === '1970-01-01' ? new Date().toISOString() : from));
    const d1 = new Date(Math.min(Date.parse(to), Date.now()));
    const series: { day: string; views: number }[] = [];
    for (let d = new Date(d1); d >= d0 && series.length < 366; d = new Date(d.getTime() - 86400_000)) {
      const key = d.toISOString().slice(0, 10);
      series.push({ day: key, views: byDay.get(key) ?? 0 });
    }
    series.reverse();
    return { totals, per_guide: perGuide, series, enabled: analyticsEnabled(db) };
  });

  // in-app reader view recording (authed)
  app.post('/api/analytics/view', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    if (!analyticsEnabled(db)) return { ok: true };
    const body = req.body as { guide_id?: string; duration_ms?: number; max_step?: number };
    if (!body.guide_id || !guideAccess(db, req.user, body.guide_id)) return reply.code(403).send({ error: 'No access' });
    const g = getGuide(db, body.guide_id)!;
    db.prepare(
      'INSERT INTO view_events (id, guide_id, viewer_key, source, created_at, duration_ms, max_step) VALUES (?,?,?,?,?,?,?)',
    ).run(randomUUID(), body.guide_id, req.user!.id, 'app', new Date().toISOString(), Math.max(0, body.duration_ms ?? 0), Math.max(0, body.max_step ?? 0));
    enqueueWebhook(db, g.workspace_id, 'guide.viewed', { guide_id: g.id, viewer: 'app' });
    return { ok: true };
  });

  // ---------- invites ----------
  app.get('/api/workspaces/:id/invites', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    if (roleRank(memberRole(db, id, req.user!.id)) < 3) return reply.code(403).send({ error: 'Admins only' });
    return { invites: db.prepare("SELECT * FROM invites WHERE workspace_id = ? AND accepted_at IS NULL").all(id) };
  });

  app.post('/api/workspaces/:id/invites', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    if (roleRank(memberRole(db, id, req.user!.id)) < 3) return reply.code(403).send({ error: 'Admins only' });
    const body = req.body as { email?: string; role?: WorkspaceRole };
    if (body.role !== undefined && !isWorkspaceRole(body.role))
      return reply.code(400).send({ error: 'role must be admin, editor or viewer' });
    const token = randomBytes(20).toString('base64url');
    const inviteId = randomUUID();
    audit(db, req.user!.id, 'invite.created', 'workspace', id, { role: body.role ?? 'editor' });
    db.prepare(
      'INSERT INTO invites (id, workspace_id, email, role, token, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)',
    ).run(inviteId, id, body.email ?? '', body.role ?? 'editor', token, req.user!.id, new Date().toISOString(), new Date(Date.now() + 7 * 86400_000).toISOString());
    return reply.code(201).send({ invite: { id: inviteId, token }, url: `/invite/${token}` });
  });

  app.delete('/api/invites/:id', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id } = req.params as { id: string };
    const inv = db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as { workspace_id: string } | undefined;
    if (!inv || roleRank(memberRole(db, inv.workspace_id, req.user!.id)) < 3)
      return reply.code(404).send({ error: 'Not found' });
    db.prepare('DELETE FROM invites WHERE id = ?').run(id);
    return { ok: true };
  });

  // ---------- members (GET lives in workspaces.ts) ----------
  app.patch('/api/workspaces/:id/members/:userId', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id, userId } = req.params as { id: string; userId: string };
    if (roleRank(memberRole(db, id, req.user!.id)) < 3) return reply.code(403).send({ error: 'Admins only' });
    const body = req.body as { role?: WorkspaceRole };
    if (!isWorkspaceRole(body.role)) return reply.code(400).send({ error: 'role must be admin, editor or viewer' });
    db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(body.role, id, userId);
    audit(db, req.user!.id, 'member.role_changed', 'workspace', id, { user_id: userId, role: body.role });
    return { ok: true };
  });

  app.delete('/api/workspaces/:id/members/:userId', async (req, reply) => {
    if (!(await requireSession(req, reply))) return;
    const { id, userId } = req.params as { id: string; userId: string };
    if (roleRank(memberRole(db, id, req.user!.id)) < 3) return reply.code(403).send({ error: 'Admins only' });
    if (userId === req.user!.id) return reply.code(400).send({ error: "You can't remove yourself" });
    db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(id, userId);
    audit(db, req.user!.id, 'member.removed', 'workspace', id, { user_id: userId });
    return { ok: true };
  });

  // ---------- org admin ----------
  app.get('/api/org/users', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    return {
      users: db
        .prepare('SELECT id, name, email, org_role, deactivated_at, created_at FROM users ORDER BY created_at')
        .all(),
    };
  });

  app.patch('/api/org/users/:id', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { org_role?: string; deactivated?: boolean };
    const target = db
      .prepare('SELECT org_role FROM users WHERE id = ?')
      .get(id) as { org_role: string } | undefined;
    if (!target) return reply.code(404).send({ error: 'User not found' });
    // 'owner' is special: only an owner may grant it or touch an owner account
    const touchesOwner = target.org_role === 'owner' || body.org_role === 'owner';
    if (touchesOwner && req.user!.org_role !== 'owner')
      return reply.code(403).send({ error: 'Only an owner can change owner accounts or grant the owner role' });
    if (body.org_role !== undefined && !isOrgRole(body.org_role))
      return reply.code(400).send({ error: 'org_role must be owner, admin or member' });
    if (id === req.user!.id && body.deactivated === true)
      return reply.code(400).send({ error: 'You cannot deactivate your own account here' });
    const demotingOwner = target.org_role === 'owner' && body.org_role !== undefined && body.org_role !== 'owner';
    const deactivatingOwner = target.org_role === 'owner' && body.deactivated === true;
    if (demotingOwner || deactivatingOwner) {
      const owners = (
        db.prepare("SELECT COUNT(*) AS n FROM users WHERE org_role = 'owner' AND deactivated_at IS NULL").get() as { n: number }
      ).n;
      if (owners <= 1) return reply.code(409).send({ error: 'The last owner cannot be demoted or deactivated' });
    }
    if (body.org_role !== undefined) db.prepare('UPDATE users SET org_role = ? WHERE id = ?').run(body.org_role, id);
    if (body.deactivated !== undefined) {
      db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ?').run(body.deactivated ? new Date().toISOString() : null, id);
      if (body.deactivated) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    return { ok: true };
  });

  app.get('/api/org/workspaces', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    return { workspaces: db.prepare('SELECT * FROM workspaces ORDER BY created_at').all() };
  });

  app.post('/api/org/workspaces', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    const body = req.body as { name?: string };
    if (!body.name) return reply.code(400).send({ error: 'name required' });
    const org = db.prepare('SELECT id FROM org LIMIT 1').get() as { id: string };
    const id = randomUUID();
    db.prepare('INSERT INTO workspaces (id, org_id, name, created_at) VALUES (?,?,?,?)').run(id, org.id, body.name, new Date().toISOString());
    db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?,?,?)').run(id, req.user!.id, 'admin');
    return reply.code(201).send({ id });
  });

  app.patch('/api/org/workspaces/:id', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { name?: string; archived?: boolean };
    if (body.name) db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(body.name, id);
    if (body.archived !== undefined)
      db.prepare('UPDATE workspaces SET archived_at = ? WHERE id = ?').run(body.archived ? new Date().toISOString() : null, id);
    return { ok: true };
  });

  app.get('/api/org/settings', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    return {
      allowPublicLinks: publicLinksAllowed(db),
      workspaceCreateRole: getSetting(db, 'org.workspaceCreateRole') ?? 'member',
    };
  });

  app.patch('/api/org/settings', async (req, reply) => {
    if (!(await requireOrgAdmin(req, reply))) return;
    const body = req.body as { allowPublicLinks?: boolean; workspaceCreateRole?: string };
    if (body.allowPublicLinks !== undefined) setSetting(db, 'org.allowPublicLinks', body.allowPublicLinks ? '1' : '0');
    if (body.workspaceCreateRole) setSetting(db, 'org.workspaceCreateRole', body.workspaceCreateRole);
    return { ok: true };
  });
}

// Public invite lookup + accept (no auth — the link IS the credential).
export function registerInviteRoutes(app: FastifyInstance, db: DB): void {
  app.get('/api/invites/:token/info', async (req, reply) => {
    const { token } = req.params as { token: string };
    const inv = db.prepare('SELECT i.*, w.name AS workspace_name FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE i.token = ?').get(token) as
      | { workspace_name: string; role: string; accepted_at: string | null; expires_at: string | null; email: string }
      | undefined;
    if (!inv || inv.accepted_at || (inv.expires_at && inv.expires_at < new Date().toISOString()))
      return reply.code(404).send({ error: 'Invite expired or already used' });
    return { workspace_name: inv.workspace_name, role: inv.role, email: inv.email || null };
  });

  app.post('/api/invites/:token/accept', async (req, reply) => {
    const { token } = req.params as { token: string };
    const inv = db.prepare('SELECT * FROM invites WHERE token = ?').get(token) as
      | { id: string; workspace_id: string; role: WorkspaceRole; email: string; accepted_at: string | null; expires_at: string | null }
      | undefined;
    if (!inv || inv.accepted_at || (inv.expires_at && inv.expires_at < new Date().toISOString()))
      return reply.code(404).send({ error: 'Invite expired or already used' });
    const body = req.body as { name?: string; email?: string; password?: string };
    // Require-SSO orgs never mint password accounts from invite links;
    // already signed-in users can still accept.
    if (!req.user && ssoConfig(db).requireSso)
      return reply.code(403).send({ error: 'This organization requires SSO. Ask an admin to add you.' });
    // An invite addressed to an email only works for that account.
    if (inv.email) {
      const expected = inv.email.toLowerCase();
      const actual = (req.user ? req.user.email : (body.email ?? '')).toLowerCase();
      if (actual !== expected)
        return reply.code(403).send({ error: 'This invite is for a different email address' });
    }
    let userId = req.user?.id ?? null;
    if (!userId) {
      if (!body.email || !body.password || !body.name)
        return reply.code(400).send({ error: 'name, email and password required to join' });
      if (findUserByEmail(db, body.email)) return reply.code(409).send({ error: 'Account exists — sign in first' });
      userId = createUser(db, { name: body.name, email: body.email, passwordHash: hashPassword(body.password), orgRole: 'member' }).id;
    }
    addMember(db, inv.workspace_id, userId, inv.role);
    db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?').run(new Date().toISOString(), inv.id);
    audit(db, userId, 'invite.accepted', 'workspace', inv.workspace_id);
    const session = createSession(db, userId);
    setSessionCookie(reply, req, session);
    return { ok: true, workspace_id: inv.workspace_id };
  });

}
