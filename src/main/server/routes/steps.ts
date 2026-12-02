import type { FastifyInstance } from 'fastify';
import { getGuide, touchGuide } from '../../db/repo/guides.js';
import { listGuideBranches } from '../../db/repo/branches.js';
import {
  createStep,
  deleteStep,
  getStep,
  listSteps,
  reorderSteps,
  updateStep,
} from '../../db/repo/steps.js';
import { canWrite, guideRole } from '../context.js';
import type { Step, StepKind } from '../../../shared/types.js';

export function stepRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/guides/:id/steps', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!guideRole(db, req, id)) {
      return reply.code(getGuide(db, id) ? 403 : 404).send({ error: 'Guide not found.' });
    }
    return { steps: listSteps(db, id), branches: listGuideBranches(db, id) };
  });

  // Steps still needing a PII scan (image attached, not yet scanned). Used by
  // the app-level scan queue and to gate publish/exports.
  app.get('/api/guides/:id/pii-pending', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!guideRole(db, req, id)) {
      return reply.code(getGuide(db, id) ? 403 : 404).send({ error: 'Guide not found.' });
    }
    const steps = db
      .prepare(`SELECT * FROM steps WHERE guide_id = ? AND pii_status = 'pending' AND image_id IS NOT NULL`)
      .all(id) as unknown as Step[];
    return { steps };
  });

  app.get('/api/workspaces/:id/pii-pending', async (req, reply) => {
    const { id } = req.params as { id: string };
    const steps = db
      .prepare(
        `SELECT s.* FROM steps s JOIN guides g ON g.id = s.guide_id
         WHERE g.workspace_id = ? AND s.pii_status = 'pending' AND s.image_id IS NOT NULL`,
      )
      .all(id) as unknown as Step[];
    // verify membership on each distinct guide
    const gids = [...new Set(steps.map((s) => s.guide_id))];
    if (gids.some((g) => !guideRole(db, req, g))) return reply.code(403).send({ error: 'Not a member.' });
    return { steps };
  });

  app.post('/api/guides/:id/steps', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (!canWrite(guideRole(db, req, id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as {
      kind?: StepKind;
      title?: string;
      index?: number;
      parentStepId?: string;
      branchKey?: string;
    };
    // inserting into a branch requires both parts of the container
    if ((body.parentStepId == null) !== (body.branchKey == null)) {
      return reply.code(400).send({ error: 'parentStepId and branchKey must be set together.' });
    }
    if (body.parentStepId) {
      const parent = getStep(db, body.parentStepId);
      if (!parent || parent.guide_id !== id || parent.kind !== 'decision') {
        return reply.code(400).send({ error: 'parentStepId must be a decision step in this guide.' });
      }
      const ok = listGuideBranches(db, id).some(
        (b) => b.decision_step_id === parent.id && b.branch_key === body.branchKey,
      );
      if (!ok) return reply.code(400).send({ error: 'No such branch on this decision step.' });
    }
    const step = createStep(db, {
      guideId: id,
      kind: body.kind,
      title: body.title,
      index: body.index,
      parentStepId: body.parentStepId,
      branchKey: body.branchKey,
    });
    touchGuide(db, id);
    return reply.code(201).send({ step });
  });

  app.put('/api/guides/:id/steps/order', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (!canWrite(guideRole(db, req, id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as { ids?: string[] };
    if (!Array.isArray(body.ids)) return reply.code(400).send({ error: 'ids array required.' });
    reorderSteps(db, id, body.ids);
    return { steps: listSteps(db, id) };
  });

  app.patch('/api/steps/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canWrite(guideRole(db, req, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    updateStep(db, id, req.body as Partial<Step>);
    touchGuide(db, step.guide_id);
    return { step: getStep(db, id) };
  });

  app.delete('/api/steps/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canWrite(guideRole(db, req, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    deleteStep(db, id);
    touchGuide(db, step.guide_id);
    return { ok: true };
  });
}
