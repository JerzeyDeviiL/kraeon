import type { FastifyInstance } from 'fastify';
import {
  createGuide,
  deleteGuide,
  duplicateGuide,
  getGuide,
  listGuides,
  updateGuide,
} from '../../db/repo/guides.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { canWrite } from '../context.js';
import { guideAccess } from '../perm.js';
import { enqueueWebhook } from '../../webhooks.js';
import type { GuideStatus } from '../../../shared/types.js';

export function guideRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/guides', async (req, reply) => {
    const q = req.query as { workspace_id?: string; q?: string; status?: GuideStatus };
    if (!q.workspace_id) return reply.code(400).send({ error: 'workspace_id is required.' });
    if (!memberRole(db, q.workspace_id, req.user!.id)) {
      return reply.code(403).send({ error: 'You are not a member of this workspace.' });
    }
    return { guides: listGuides(db, { workspaceId: q.workspace_id, q: q.q, status: q.status }) };
  });

  app.post('/api/guides', async (req, reply) => {
    const body = req.body as { workspaceId?: string; title?: string; description?: string };
    if (!body.workspaceId || !body.title?.trim()) {
      return reply.code(400).send({ error: 'workspaceId and title are required.' });
    }
    const role = memberRole(db, body.workspaceId, req.user!.id);
    if (!canWrite(role)) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const guide = createGuide(db, {
      workspaceId: body.workspaceId,
      title: body.title.trim(),
      description: body.description,
      createdBy: req.user!.id,
    });
    enqueueWebhook(db, guide.workspace_id, 'guide.created', { guide_id: guide.id, title: guide.title });
    return reply.code(201).send({ guide });
  });

  app.get('/api/guides/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!guideAccess(db, req.user, id)) {
      return reply.code(getGuide(db, id) ? 403 : 404).send({ error: 'Guide not found.' });
    }
    return { guide: getGuide(db, id) };
  });

  app.patch('/api/guides/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (guideAccess(db, req.user, id) !== 'edit') {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as { title?: string; description?: string; status?: GuideStatus };
    updateGuide(db, id, body);
    const g = getGuide(db, id)!;
    enqueueWebhook(db, g.workspace_id, 'guide.updated', { guide_id: id });
    if (body.status === 'published') enqueueWebhook(db, g.workspace_id, 'guide.published', { guide_id: id });
    return { guide: g };
  });

  app.post('/api/guides/:id/duplicate', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (guideAccess(db, req.user, id) !== 'edit') {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    return reply.code(201).send({ guide: duplicateGuide(db, id, req.user!.id) });
  });

  app.delete('/api/guides/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (guideAccess(db, req.user, id) !== 'edit') {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const g = getGuide(db, id)!;
    deleteGuide(db, id);
    enqueueWebhook(db, g.workspace_id, 'guide.deleted', { guide_id: id });
    return { ok: true };
  });
}
