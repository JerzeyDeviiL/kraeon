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
import { guideAccess, canEdit } from '../perm.js';
import { getImage } from '../../db/repo/images.js';
import { sanitizeHtml } from '../../../shared/exportHtml.js';
import type { Step, StepKind } from '../../../shared/types.js';

/** An image_id may only point at an image already used in this guide (or its
 *  original/derived lineage), or an unattached upload — never another guide's. */
function imageAllowedForGuide(db: FastifyInstance['db'], imageId: string, guideId: string): boolean {
  const img = getImage(db, imageId);
  if (!img) return false;
  const q = 'SELECT guide_id FROM steps WHERE image_id = ? LIMIT 1';
  const attached =
    (db.prepare(q).get(imageId) as { guide_id: string } | undefined) ??
    (img.original_image_id
      ? (db.prepare(q).get(img.original_image_id) as { guide_id: string } | undefined)
      : undefined);
  return !attached || attached.guide_id === guideId;
}

export function stepRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/guides/:id/steps', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!guideAccess(db, req.user, id)) {
      return reply.code(getGuide(db, id) ? 403 : 404).send({ error: 'Guide not found.' });
    }
    return { steps: listSteps(db, id), branches: listGuideBranches(db, id) };
  });

  // Steps still needing a PII scan (image attached, not yet scanned). Used by
  // the app-level scan queue and to gate publish/exports.
  app.get('/api/guides/:id/pii-pending', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!guideAccess(db, req.user, id)) {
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
    if (gids.some((g) => !guideAccess(db, req.user, g))) return reply.code(403).send({ error: 'Not a member.' });
    return { steps };
  });

  app.post('/api/guides/:id/steps', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!getGuide(db, id)) return reply.code(404).send({ error: 'Guide not found.' });
    if (!canEdit(guideAccess(db, req.user, id))) {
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
    if (!canEdit(guideAccess(db, req.user, id))) {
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
    if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as Partial<Step>;
    if (typeof body.image_id === 'string' && body.image_id &&
        !imageAllowedForGuide(db, body.image_id, step.guide_id)) {
      return reply.code(400).send({ error: 'image_id must belong to this guide or be an unattached upload.' });
    }
    // stored HTML is sanitized on write so every consumer (reader, exports,
    // public pages) sees clean markup even if a client skipped the editor
    if (typeof body.body_html === 'string') body.body_html = sanitizeHtml(body.body_html);
    updateStep(db, id, body);
    touchGuide(db, step.guide_id);
    return { step: getStep(db, id) };
  });

  app.delete('/api/steps/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    deleteStep(db, id);
    touchGuide(db, step.guide_id);
    return { ok: true };
  });
}
