import { createReadStream, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { imageSize } from 'image-size';
import type { FastifyInstance } from 'fastify';
import { createImage, getImage } from '../../db/repo/images.js';
import { getStep, updateStep } from '../../db/repo/steps.js';
import { touchGuide } from '../../db/repo/guides.js';
import { guideAccess, canEdit } from '../perm.js';
import { getSetting } from '../../db/repo/settings.js';

export const EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** Workspace a stored image belongs to, resolved via the step it is attached to
 *  (or, for derived variants, via its original image's step). */
function imageGuideId(db: FastifyInstance['db'], imageId: string): string | null {
  const own = db
    .prepare('SELECT guide_id FROM steps WHERE image_id = ? LIMIT 1')
    .get(imageId) as { guide_id: string } | undefined;
  if (own) return own.guide_id;
  const img = getImage(db, imageId);
  if (img?.original_image_id) {
    const p = db
      .prepare('SELECT guide_id FROM steps WHERE image_id = ? LIMIT 1')
      .get(img.original_image_id) as { guide_id: string } | undefined;
    return p?.guide_id ?? null;
  }
  return null;
}

/** The flattened variant derived from this image, if one exists. */
function flattenedOf(db: FastifyInstance['db'], imageId: string) {
  return (
    (db
      .prepare('SELECT * FROM images WHERE original_image_id = ? LIMIT 1')
      .get(imageId) as unknown as ReturnType<typeof getImage>) ?? null
  );
}

export function imageRoutes(app: FastifyInstance): void {
  const db = app.db;

  // Multipart upload: field "file", optional fields "stepId" (attach) and
  // "originalImageId" (derived variant, e.g. the flattened render).
  app.post('/api/images', async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No file uploaded.' });
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    const stepId = typeof fields.stepId?.value === 'string' ? fields.stepId.value : null;
    const originalImageId =
      typeof fields.originalImageId?.value === 'string' ? fields.originalImageId.value : null;

    if (stepId) {
      const step = getStep(db, stepId);
      if (!step) return reply.code(404).send({ error: 'Step not found.' });
      if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
        return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
      }
    }
    if (originalImageId) {
      const guideId = imageGuideId(db, originalImageId);
      if (guideId && !canEdit(guideAccess(db, req.user, guideId))) {
        return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
      }
    }

    const ext = (extname(file.filename ?? '') || '.png').toLowerCase();
    if (!EXT_MIME[ext]) {
      return reply.code(400).send({ error: 'Only PNG, JPEG, GIF or WebP images are supported.' });
    }
    const buf = await file.toBuffer();
    let width: number | null = null;
    let height: number | null = null;
    try {
      const dim = imageSize(buf);
      width = dim.width ?? null;
      height = dim.height ?? null;
    } catch {
      /* dims unknown */
    }
    const img = createImage(db, { path: '', width, height, originalImageId });
    const dir = join(app.dataDir, 'images');
    await mkdir(dir, { recursive: true });
    const rel = `images/${img.id}${ext}`;
    await writeFile(join(app.dataDir, rel), buf);
    db.prepare('UPDATE images SET path = ? WHERE id = ?').run(rel, img.id);

    if (stepId) {
      updateStep(db, stepId, {
        image_id: img.id,
        pii_status: getSetting(db, 'capture.autoBlurPii') !== '0' ? 'pending' : 'clean',
      });
      const step = getStep(db, stepId)!;
      touchGuide(db, step.guide_id);
    }
    return reply.code(201).send({ image: getImage(db, img.id) });
  });

  // Authenticated image serving (Bearer, cookie, or ?token= for <img> tags).
  // ?variant=flattened serves the derived flattened image when one exists.
  // Originals that have a flattened variant are editor/admin-only — viewers
  // always get the flattened render so blur/redact cannot be bypassed.
  app.get('/api/images/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const variant = (req.query as { variant?: string }).variant;
    let img = getImage(db, id);
    if (!img) return reply.code(404).send({ error: 'Image not found.' });

    const flattened = flattenedOf(db, img.id);
    if (variant === 'flattened' && flattened) img = flattened;

    const guideId = imageGuideId(db, img.id) ?? imageGuideId(db, id);
    if (!guideId) {
      // Orphan uploads (no step references them) are session-only — API
      // tokens must not be able to enumerate unattached files.
      if (req.authScope !== 'session') {
        return reply.code(404).send({ error: 'Image not found.' });
      }
    } else {
      const access = guideAccess(db, req.user, guideId);
      if (!access) return reply.code(403).send({ error: 'No access to this image.' });
      // Originals are edit-only once a flattened variant exists or the owning
      // step's PII scan is still pending — viewers get the flattened render.
      if (img.original_image_id === null) {
        const attachedId = img.id;
        const pending = !!db
          .prepare(`SELECT 1 FROM steps WHERE image_id = ? AND pii_status = 'pending' LIMIT 1`)
          .get(attachedId);
        if ((flattened || pending) && access !== 'edit') {
          return reply.code(403).send({ error: 'Only editors can access the original image.' });
        }
      }
    }

    const abs = resolve(app.dataDir, img.path);
    if (!abs.startsWith(resolve(app.dataDir)) || !existsSync(abs)) {
      return reply.code(404).send({ error: 'Image file missing on disk.' });
    }
    reply.header('Cache-Control', 'private, max-age=3600');
    reply.type(EXT_MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream');
    return reply.send(createReadStream(abs));
  });

  // Remove an image from a step (file + row kept for original_image_id lineage).
  app.delete('/api/steps/:id/image', async (req, reply) => {
    const { id } = req.params as { id: string };
    const step = getStep(db, id);
    if (!step) return reply.code(404).send({ error: 'Step not found.' });
    if (!canEdit(guideAccess(db, req.user, step.guide_id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    updateStep(db, id, { image_id: null, pii_status: 'clean' });
    touchGuide(db, step.guide_id);
    return { step: getStep(db, id) };
  });
}

