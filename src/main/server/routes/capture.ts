import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { imageSize } from 'image-size';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  createApiToken,
  createCaptureSession,
  createPairingCode,
  deleteSessionSteps,
  getCaptureSession,
  listApiTokens,
  listCaptureSessions,
  redeemPairingCode,
  revokeApiToken,
  setSessionLastStep,
  setSessionState,
} from '../../db/repo/capture.js';
import { createGuide, deleteGuide, getGuide, touchGuide } from '../../db/repo/guides.js';
import { createStep, getStep } from '../../db/repo/steps.js';
import { createImage } from '../../db/repo/images.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { getSetting } from '../../db/repo/settings.js';
import { canEdit, canWriteWorkspace, guideAccess } from '../perm.js';
import { EXT_MIME } from './images.js';
import { stepTitle } from '../../../shared/stepText.js';
import { clickImagePoint, computeZoom } from '../../../shared/zoom.js';
import type { CaptureEvent } from '../../../shared/types.js';

type SessionRow = NonNullable<ReturnType<typeof getCaptureSession>>;

export function captureRoutes(app: FastifyInstance): void {
  const db = app.db;

  // ---------- pairing (browser extension) ----------

  app.post('/api/capture/pairing-code', async (req) => {
    return createPairingCode(db, req.user!.id);
  });

  // Unauthenticated: extension redeems a code for a long-lived capture token.
  // Registered OUTSIDE the authed scope by createServer.
  // (See registerCapturePublic below.)

  app.get('/api/capture/tokens', async (req) => {
    return { tokens: listApiTokens(db, req.user!.id, 'capture') };
  });

  app.delete('/api/capture/tokens/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!revokeApiToken(db, req.user!.id, id)) {
      return reply.code(404).send({ error: 'Token not found.' });
    }
    return { ok: true };
  });

  // ---------- sessions ----------

  app.post('/api/capture/sessions', async (req, reply) => {
    const body = req.body as {
      workspaceId?: string;
      guideId?: string;
      title?: string;
      insertAfterStepId?: string;
      source?: 'browser' | 'desktop';
    };
    if (!body.workspaceId || (!body.guideId && !body.title?.trim())) {
      return reply.code(400).send({ error: 'workspaceId plus guideId or title are required.' });
    }
    if (!canWriteWorkspace(memberRole(db, body.workspaceId, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }

    let guideId = body.guideId ?? null;
    let createdGuide = false;
    if (!guideId) {
      guideId = createGuide(db, {
        workspaceId: body.workspaceId,
        title: body.title!.trim(),
        createdBy: req.user!.id,
      }).id;
      createdGuide = true;
    } else if (!getGuide(db, guideId) || getGuide(db, guideId)!.workspace_id !== body.workspaceId) {
      return reply.code(404).send({ error: 'Guide not found in this workspace.' });
    }
    // per-guide 'view' overrides must block capture into that guide too
    if (guideAccess(db, req.user, guideId) !== 'edit') {
      return reply.code(403).send({ error: 'Your access to this guide is read-only.' });
    }
    const session = createCaptureSession(db, {
      workspaceId: body.workspaceId,
      guideId,
      source: body.source ?? 'browser',
      insertAfterStepId: body.insertAfterStepId,
      createdGuide,
      userId: req.user!.id,
    });
    return reply.code(201).send({ session, guide: getGuide(db, guideId) });
  });

  app.get('/api/capture/sessions', async (req, reply) => {
    const q = req.query as { workspace_id?: string };
    if (!q.workspace_id) return reply.code(400).send({ error: 'workspace_id is required.' });
    if (!memberRole(db, q.workspace_id, req.user!.id)) {
      return reply.code(403).send({ error: 'You are not a member of this workspace.' });
    }
    return { sessions: listCaptureSessions(db, q.workspace_id) };
  });

  const loadSession = (
    req: FastifyRequest,
    reply: FastifyReply,
    id: string,
  ): SessionRow | null => {
    const s = getCaptureSession(db, id);
    if (!s) {
      void reply.code(404).send({ error: 'Capture session not found.' });
      return null;
    }
    // guideAccess is authoritative: workspace role AND per-guide overrides
    if (!canEdit(guideAccess(db, req.user, s.guide_id))) {
      void reply.code(403).send({ error: 'Your access to this guide is read-only.' });
      return null;
    }
    return s;
  };

  app.get('/api/capture/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = loadSession(req, reply, id);
    if (!s) return;
    return { session: s };
  });

  for (const [action, apply] of [
    ['pause', (s: SessionRow) => s.state === 'recording' && setSessionState(db, s.id, 'paused')],
    ['resume', (s: SessionRow) => s.state === 'paused' && setSessionState(db, s.id, 'recording')],
    ['finish', (s: SessionRow) => s.state !== 'discarded' && setSessionState(db, s.id, 'finished')],
    [
      'restart',
      (s: SessionRow) => {
        if (s.state === 'finished' || s.state === 'discarded') return false;
        deleteSessionSteps(db, s.id);
        setSessionLastStep(db, s.id, s.insert_after_step_id);
        setSessionState(db, s.id, 'recording');
        return true;
      },
    ],
    [
      'discard',
      (s: SessionRow) => {
        deleteSessionSteps(db, s.id);
        if (s.created_guide) deleteGuide(db, s.guide_id);
        else touchGuide(db, s.guide_id);
        db.prepare('DELETE FROM capture_sessions WHERE id = ?').run(s.id);
        return true;
      },
    ],
  ] as const) {
    app.post(`/api/capture/sessions/:id/${action}`, async (req, reply) => {
      const { id } = req.params as { id: string };
      const s = loadSession(req, reply, id);
      if (!s) return;
      if (apply(s) === false) {
        return reply.code(409).send({ error: `Cannot ${action} a session in state "${s.state}".` });
      }
      return action === 'discard' ? { ok: true } : { session: getCaptureSession(db, id) };
    });
  }

  // ---------- step ingestion ----------
  // multipart: field "event" (CaptureEvent JSON), field "file" (PNG screenshot)
  app.post('/api/capture/sessions/:id/steps', async (req, reply) => {
    const { id } = req.params as { id: string };
    const s = loadSession(req, reply, id);
    if (!s) return;
    if (s.state !== 'recording') {
      return reply.code(409).send({ error: `Session is ${s.state}; steps are not being recorded.` });
    }

    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No screenshot uploaded.' });
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    let event: CaptureEvent;
    try {
      event = JSON.parse(String(fields.event?.value ?? '{}')) as CaptureEvent;
    } catch {
      return reply.code(400).send({ error: 'Invalid event JSON.' });
    }

    const buf = await file.toBuffer();
    // same allowlist as /api/images — the client filename must not choose
    // an arbitrary type to store under data/images
    const rawExt = (extname(file.filename ?? '') || '.png').toLowerCase();
    const ext = EXT_MIME[rawExt] ? rawExt : '.png';
    let imgW = 0;
    let imgH = 0;
    try {
      const dim = imageSize(buf);
      imgW = dim.width ?? 0;
      imgH = dim.height ?? 0;
    } catch {
      /* dims unknown */
    }
    // keyboard steps upload an empty file: store no image for them. A 0-byte
    // image would sit in the PII queue forever ("cannot be decoded") and block
    // every export of the guide.
    let img: { id: string } | null = null;
    if (buf.length > 0) {
      img = createImage(db, { path: '', width: imgW, height: imgH });
      const dir = join(app.dataDir, 'images');
      await mkdir(dir, { recursive: true });
      const rel = `images/${img.id}${ext === '.png' ? '.png' : ext}`;
      await writeFile(join(app.dataDir, rel), buf);
      db.prepare('UPDATE images SET path = ? WHERE id = ?').run(rel, img.id);
    }

    // insertion point: after the session's last step, else after the anchor,
    // else append at end
    const anchorId = s.last_inserted_step_id ?? s.insert_after_step_id;
    const anchor = anchorId ? getStep(db, anchorId) : null;
    const index = anchor ? anchor.position + 1 : undefined;

    const dpr = event.dpr || 1;
    const click = {
      x: event.x,
      y: event.y,
      w: event.rect?.w ?? 0,
      h: event.rect?.h ?? 0,
      vw: event.vw,
      vh: event.vh,
      dpr,
      // target rect origin (same viewport space as x/y) when the event carries one
      ...(event.rect ? { rx: event.rect.x, ry: event.rect.y } : {}),
      ...(event.rect
        ? { rectSource: event.rectSource ?? ('element' as const) }
        : {}),
      ...(event.cursorInImage === true ? { cursorInImage: true } : {}),
    };
    const autoZoom = getSetting(db, 'capture.autoZoom') !== '0';
    // Fraction-based projection: image px = (x/vw)*imgW — robust when the
    // reported dpr differs from the actual capture scale (OS display scaling).
    const ip = clickImagePoint({ x: event.x, y: event.y, vw: event.vw, vh: event.vh }, imgW, imgH);
    // target-framed zoom: center on the target center, size driven by target
    let center = ip;
    let targetW = 0;
    let targetH = 0;
    if (event.rect && imgW && imgH) {
      const fx = (vx: number) => (vx / event.vw) * imgW;
      const fy = (vy: number) => (vy / event.vh) * imgH;
      targetW = (event.rect.w / event.vw) * imgW;
      targetH = (event.rect.h / event.vh) * imgH;
      center = { x: fx(event.rect.x + event.rect.w / 2), y: fy(event.rect.y + event.rect.h / 2) };
    }
    const zoom = autoZoom && imgW && imgH ? computeZoom(imgW, imgH, center.x, center.y, targetW, targetH) : null;

    const step = createStep(db, {
      guideId: s.guide_id,
      kind: 'step',
      title: stepTitle(event),
      index,
      // capture into a branch when the anchor step lives inside one
      parentStepId: anchor?.parent_step_id ?? null,
      branchKey: anchor?.branch_key ?? null,
    });
    const videoMs = s.video_started_at
      ? Math.max(0, Date.now() - new Date(s.video_started_at).getTime())
      : null;
    db.prepare(
      `UPDATE steps SET capture_session_id = ?, image_id = ?, click_json = ?, zoom_json = ?,
         url = ?, app_name = ?, selector = ?, element_text = ?, pii_status = ?, video_id = ?, video_ms = ?,
         revised_in_guide_rev = (SELECT revision FROM guides WHERE id = ?)
       WHERE id = ?`,
    ).run(
      s.id,
      img?.id ?? null,
      JSON.stringify(click),
      zoom ? JSON.stringify(zoom) : null,
      event.url ?? null,
      event.appName ?? event.windowTitle ?? null,
      event.selector ?? null,
      event.label ?? null,
      img && getSetting(db, 'capture.autoBlurPii') !== '0' ? 'pending' : 'clean',
      s.video_id ?? null,
      videoMs,
      s.guide_id,
      step.id,
    );
    setSessionLastStep(db, s.id, step.id);
    touchGuide(db, s.guide_id);
    return reply.code(201).send({ step: getStep(db, step.id) });
  });
}

// Pairing brute-force guard: codes are 6 digits, so cap failures globally and
// per address — 10 misses in a rolling minute locks the endpoint for 60s.
const pairFails = new Map<string, number[]>();
const PAIR_MAX_FAILS = 10;
const PAIR_WINDOW_MS = 60_000;

function pairAllowed(key: string): boolean {
  const now = Date.now();
  const list = (pairFails.get(key) ?? []).filter((t) => now - t < PAIR_WINDOW_MS);
  pairFails.set(key, list);
  return list.length < PAIR_MAX_FAILS;
}
function pairFailed(key: string): void {
  const list = pairFails.get(key) ?? [];
  list.push(Date.now());
  pairFails.set(key, list);
}

/** Public (unauthenticated) capture routes — registered outside the auth scope. */
export function capturePublicRoutes(app: FastifyInstance): void {
  const db = app.db;
  app.post('/api/capture/pair', async (req, reply) => {
    const body = req.body as { code?: string; name?: string };
    if (!body.code || !/^\d{6}$/.test(body.code)) {
      return reply.code(400).send({ error: 'A 6-digit pairing code is required.' });
    }
    if (!pairAllowed('global') || !pairAllowed(`ip:${req.ip}`)) {
      return reply.code(429).send({ error: 'Too many failed attempts. Try again in a minute.' });
    }
    const userId = redeemPairingCode(db, body.code);
    if (!userId) {
      pairFailed('global');
      pairFailed(`ip:${req.ip}`);
      return reply.code(401).send({ error: 'Pairing code is invalid or expired.' });
    }
    const rawToken = `krc_${randomBytes(24).toString('base64url')}`;
    createApiToken(db, {
      userId,
      name: body.name?.trim() || 'Browser extension',
      scopes: 'capture',
      rawToken,
    });
    return { token: rawToken };
  });
}
