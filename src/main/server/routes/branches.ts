import type { FastifyInstance } from 'fastify';
import { touchGuide } from '../../db/repo/guides.js';
import { getStep } from '../../db/repo/steps.js';
import {
  createBranch,
  deleteBranch,
  getBranch,
  listBranches,
  reorderBranches,
  updateBranch,
} from '../../db/repo/branches.js';
import { guideAccess, canEdit } from '../perm.js';

/** Branch routes: a decision step owns ordered, labelled branches of steps. */
export function branchRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/steps/:id/branches', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!guideAccess(db, req.user, step.guide_id)) {
      return reply.code(403).send({ error: 'Guide not found.' });
    }
    return { branches: listBranches(db, id) };
  });

  app.post('/api/steps/:id/branches', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    if (step.kind !== 'decision') {
      return reply.code(400).send({ error: 'Branches can only be added to decision steps.' });
    }
    const body = req.body as { label?: string };
    const branch = createBranch(db, {
      guideId: step.guide_id,
      decisionStepId: id,
      label: body.label,
    });
    touchGuide(db, step.guide_id);
    return reply.code(201).send({ branch });
  });

  app.put('/api/steps/:id/branches/order', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as { ids?: string[] };
    if (!Array.isArray(body.ids)) return reply.code(400).send({ error: 'ids array required.' });
    reorderBranches(db, id, body.ids);
    touchGuide(db, step.guide_id);
    return { branches: listBranches(db, id) };
  });

  app.patch('/api/branches/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const branch = getBranch(db, id);
    if (!branch) return reply.code(404).send({ error: 'Branch not found.' });
    if (!canEdit(guideAccess(db, req.user, branch.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as { label?: string; endsWith?: 'rejoin' | 'end' };
    if (body.endsWith !== undefined && !['rejoin', 'end'].includes(body.endsWith)) {
      return reply.code(400).send({ error: 'endsWith must be rejoin or end.' });
    }
    updateBranch(db, id, { label: body.label, ends_with: body.endsWith });
    touchGuide(db, branch.guide_id);
    return { branch: getBranch(db, id) };
  });

  app.delete('/api/branches/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const branch = getBranch(db, id);
    if (!branch) return reply.code(404).send({ error: 'Branch not found.' });
    if (!canEdit(guideAccess(db, req.user, branch.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    deleteBranch(db, id);
    touchGuide(db, branch.guide_id);
    return { ok: true };
  });
}
