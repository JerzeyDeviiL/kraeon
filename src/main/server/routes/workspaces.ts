import type { FastifyInstance } from 'fastify';
import {
  addMember,
  createWorkspace,
  getOrg,
  listMembers,
  listWorkspaces,
  memberRole,
  renameWorkspace,
} from '../../db/repo/workspaces.js';
import type { WorkspaceRole } from '../../../shared/types.js';
import { isWorkspaceRole, isOrgAdmin } from '../perm.js';
import { getSetting } from '../../db/repo/settings.js';

export function workspaceRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/workspaces', async (req) => {
    return { workspaces: listWorkspaces(db, req.user!.id) };
  });

  app.post('/api/workspaces', async (req, reply) => {
    const body = req.body as { name?: string };
    if (!body.name?.trim()) return reply.code(400).send({ error: 'Workspace name is required.' });
    // org setting: 'admin' restricts workspace creation to org admins
    if (getSetting(db, 'org.workspaceCreateRole') === 'admin' && !isOrgAdmin(req.user)) {
      return reply.code(403).send({ error: 'Only org admins can create workspaces' });
    }
    const org = getOrg(db);
    if (!org) return reply.code(500).send({ error: 'Organization missing; run setup again.' });
    const ws = createWorkspace(db, { orgId: org.id, name: body.name.trim(), ownerUserId: req.user!.id });
    return reply.code(201).send({ workspace: ws });
  });

  app.patch('/api/workspaces/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (memberRole(db, id, req.user!.id) !== 'admin') {
      return reply.code(403).send({ error: 'Only workspace admins can rename a workspace.' });
    }
    const body = req.body as { name?: string };
    if (!body.name?.trim()) return reply.code(400).send({ error: 'Workspace name is required.' });
    renameWorkspace(db, id, body.name.trim());
    return { ok: true };
  });

  app.get('/api/workspaces/:id/members', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!memberRole(db, id, req.user!.id)) {
      return reply.code(403).send({ error: 'You are not a member of this workspace.' });
    }
    return { members: listMembers(db, id) };
  });

  // Direct membership changes arrive with invites in phase 5; exposed now for completeness.
  app.post('/api/workspaces/:id/members', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (memberRole(db, id, req.user!.id) !== 'admin') {
      return reply.code(403).send({ error: 'Only workspace admins can manage members.' });
    }
    const body = req.body as { userId?: string; role?: WorkspaceRole };
    if (!body.userId || !isWorkspaceRole(body.role)) return reply.code(400).send({ error: 'userId and a valid role (admin, editor, viewer) required.' });
    addMember(db, id, body.userId, body.role);
    return { ok: true };
  });
}
