// SCIM 2.0 provisioning: /scim/v2/Users, /scim/v2/Groups, ServiceProviderConfig,
// Schemas, ResourceTypes. Bearer auth via hashed SCIM token. Groups map to
// workspaces (members get the workspace-mapped role).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../../db/index.js';
import type { WorkspaceRole } from '../../../shared/types.js';
import { checkScimToken } from '../../sso.js';
import { audit } from '../../audit.js';
import { addMember, memberRole } from '../../db/repo/workspaces.js';

const SCIM_CT = 'application/scim+json';
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';

interface UserRow {
  id: string;
  email: string;
  name: string;
  deactivated_at: string | null;
  created_at: string;
}

function scimUser(u: UserRow, base: string) {
  return {
    schemas: [USER_SCHEMA],
    id: u.id,
    userName: u.email,
    name: { formatted: u.name },
    displayName: u.name,
    emails: [{ value: u.email, primary: true }],
    active: !u.deactivated_at,
    meta: { resourceType: 'User', location: `${base}/Users/${u.id}`, created: u.created_at },
  };
}

async function scimAuth(db: DB, req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const h = req.headers.authorization;
  const raw = h?.startsWith('Bearer ') ? h.slice(7) : null;
  if (!raw || !checkScimToken(db, raw)) {
    await reply.code(401).header('WWW-Authenticate', 'Bearer').type(SCIM_CT)
      .send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Unauthorized', status: '401' });
    return false;
  }
  return true;
}

function listResponse(resources: unknown[], total: number, startIndex: number, count: number) {
  return {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length < count ? resources.length : count,
    Resources: resources,
  };
}

export function registerScimRoutes(app: FastifyInstance, db: DB): void {
  const base = '/scim/v2';
  app.addContentTypeParser(SCIM_CT, { parseAs: 'string' }, (_req, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch (err) {
      done(err as Error);
    }
  });

  app.get(`${base}/ServiceProviderConfig`, async (_req, reply) => {
    reply.type(SCIM_CT).send({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'SCIM token from Settings > Security' }],
    });
  });

  app.get(`${base}/Schemas`, async (_req, reply) => {
    reply.type(SCIM_CT).send(listResponse(
      [{ id: USER_SCHEMA, name: 'User' }, { id: GROUP_SCHEMA, name: 'Group' }].map((s) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:Schema'], ...s })),
      2, 1, 200,
    ));
  });

  app.get(`${base}/ResourceTypes`, async (_req, reply) => {
    reply.type(SCIM_CT).send(listResponse(
      [
        { id: 'User', name: 'User', endpoint: '/Users', schema: USER_SCHEMA },
        { id: 'Group', name: 'Group', endpoint: '/Groups', schema: GROUP_SCHEMA },
      ],
      2, 1, 200,
    ));
  });

  // ---------- Users ----------
  app.get(`${base}/Users`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const q = req.query as { filter?: string; startIndex?: string; count?: string };
    const start = Math.max(1, Number(q.startIndex) || 1);
    const count = Math.min(200, Number(q.count) || 100);
    let rows = db.prepare('SELECT * FROM users ORDER BY created_at').all() as unknown as UserRow[];
    const m = /userName\s+eq\s+"([^"]+)"/i.exec(q.filter ?? '');
    if (m) rows = rows.filter((u) => u.email.toLowerCase() === m[1].toLowerCase());
    const total = rows.length;
    reply.type(SCIM_CT).send(listResponse(rows.slice(start - 1, start - 1 + count).map((u) => scimUser(u, req.url.split('/Users')[0])), total, start, count));
  });

  app.get(`${base}/Users/:id`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const { id } = req.params as { id: string };
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined;
    if (!u) return reply.code(404).type(SCIM_CT).send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Not found', status: '404' });
    reply.type(SCIM_CT).send(scimUser(u, base));
  });

  app.post(`${base}/Users`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const body = req.body as { userName?: string; displayName?: string; emails?: { value: string }[]; active?: boolean };
    const email = body.userName ?? body.emails?.[0]?.value;
    if (!email) return reply.code(400).type(SCIM_CT).send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'userName required', status: '400' });
    const existing = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?)').get(email) as unknown as UserRow | undefined;
    if (existing) {
      if (body.displayName) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.displayName, existing.id);
      reply.code(200).type(SCIM_CT).send(scimUser(db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as unknown as UserRow, base));
      return;
    }
    const { createUser } = await import('../../db/repo/users.js');
    const user = createUser(db, {
      email,
      name: body.displayName ?? email.split('@')[0],
      passwordHash: randomUUID(), // SSO/SCIM-only account
      orgRole: 'member',
    });
    audit(db, null, 'scim.user_created', 'user', user.id, { email });
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as UserRow;
    reply.code(201).type(SCIM_CT).send(scimUser(row, base));
  });

  // PATCH: Okta style {Operations:[{op,path,value}]} and Entra style ({active:false} ops)
  app.patch(`${base}/Users/:id`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const { id } = req.params as { id: string };
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined;
    if (!u) return reply.code(404).type(SCIM_CT).send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Not found', status: '404' });
    const ops = (req.body as { Operations?: { op?: string; path?: string; value?: unknown }[] }).Operations ?? [];
    for (const op of ops) {
      const path = (op.path ?? '').toLowerCase();
      const val = op.value as Record<string, unknown> | boolean | string;
      if (path === 'active' || (path === '' && typeof val === 'object' && val && 'active' in val)) {
        const active = typeof val === 'boolean' ? val : (val as Record<string, unknown>).active !== false;
        db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ?').run(active ? null : new Date().toISOString(), id);
        if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
        audit(db, null, active ? 'scim.user_activated' : 'scim.user_deactivated', 'user', id);
      }
      if (path === 'displayname' || path === 'name.formatted') {
        db.prepare('UPDATE users SET name = ? WHERE id = ?').run(String(val), id);
      }
      if (path === 'username' || path === 'emails' || (typeof val === 'object' && val && 'userName' in val)) {
        const email = typeof val === 'string' ? val : String((val as Record<string, unknown>).userName ?? '');
        if (email) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id);
      }
    }
    reply.type(SCIM_CT).send(scimUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow, base));
  });

  app.delete(`${base}/Users/:id`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const { id } = req.params as { id: string };
    db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, null, 'scim.user_deleted', 'user', id);
    reply.code(204).send();
  });

  // ---------- Groups → workspaces ----------
  // A SCIM group named after a workspace (or with meta.kraeonWorkspaceId) maps
  // members into that workspace with the mapped role.
  app.get(`${base}/Groups`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const wss = db.prepare('SELECT w.*, (SELECT COUNT(*) FROM workspace_members m WHERE m.workspace_id = w.id) AS members FROM workspaces w').all() as (Record<string, unknown> & { id: string; name: string; members: number; created_at: string })[];
    reply.type(SCIM_CT).send(listResponse(wss.map((w) => ({
      schemas: [GROUP_SCHEMA],
      id: w.id,
      displayName: w.name,
      members: [],
      meta: { resourceType: 'Group', location: `${base}/Groups/${w.id}`, created: w.created_at },
    })), wss.length, 1, 200));
  });

  app.patch(`${base}/Groups/:id`, async (req, reply) => {
    if (!(await scimAuth(db, req, reply))) return;
    const { id } = req.params as { id: string };
    const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id);
    if (!ws) return reply.code(404).type(SCIM_CT).send({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], detail: 'Not found', status: '404' });
    const ops = (req.body as { Operations?: { op?: string; value?: { members?: { value: string }[]; displayName?: string } }[] }).Operations ?? [];
    for (const op of ops) {
      const members = op.value?.members ?? [];
      for (const mem of members) {
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(mem.value);
        if (!u) continue;
        if (!memberRole(db, id, mem.value)) {
          addMember(db, id, mem.value, 'editor' as WorkspaceRole);
          audit(db, null, 'scim.group_member_added', 'workspace', id, { user_id: mem.value });
        }
      }
    }
    reply.type(SCIM_CT).send({ schemas: [GROUP_SCHEMA], id });
  });
}
