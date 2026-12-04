import { createWriteStream, createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DB } from '../../db/index.js';
import { memberRole } from '../../db/repo/workspaces.js';
import { canWriteWorkspace } from '../perm.js';
import { getCaptureSession } from '../../db/repo/capture.js';

export interface VideoRow {
  id: string;
  workspace_id: string | null;
  guide_id: string | null;
  session_id: string | null;
  path: string;
  title: string;
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  size_bytes: number;
  thumbnail_path: string | null;
  trim_start_ms: number;
  trim_end_ms: number | null;
  created_by: string | null;
  created_at: string;
}

function getVideo(db: DB, id: string): VideoRow | undefined {
  return db.prepare('SELECT * FROM videos WHERE id = ?').get(id) as unknown as VideoRow | undefined;
}

export function videoRoutes(app: FastifyInstance): void {
  const db = app.db;

  // Raw binary chunk bodies for streaming MediaRecorder output to disk.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
    const chunks: Buffer[] = [];
    payload.on('data', (c: Buffer) => chunks.push(c));
    payload.on('end', () => done(null, Buffer.concat(chunks)));
    payload.on('error', done);
  });

  app.get('/api/workspaces/:id/videos', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!memberRole(db, id, req.user!.id)) return reply.code(403).send({ error: 'Not a member.' });
    const videos = db
      .prepare('SELECT * FROM videos WHERE workspace_id = ? ORDER BY created_at DESC')
      .all(id) as unknown as VideoRow[];
    return { videos };
  });

  app.get('/api/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !memberRole(db, v.workspace_id, req.user!.id)) {
      return reply.code(403).send({ error: 'Not a member.' });
    }
    if (!v.workspace_id && req.authScope !== 'session') {
      return reply.code(403).send({ error: 'Not found.' });
    }
    return { video: v };
  });

  // Create a recording row + empty file; chunks are appended via /chunk.
  app.post('/api/videos', async (req, reply) => {
    const body = req.body as {
      workspaceId?: string;
      sessionId?: string;
      title?: string;
      guideId?: string;
    };
    if (!body.workspaceId) return reply.code(400).send({ error: 'workspaceId required.' });
    if (!canWriteWorkspace(memberRole(db, body.workspaceId, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const id = randomUUID();
    await mkdir(join(app.dataDir, 'videos'), { recursive: true });
    const rel = `videos/${id}.webm`;
    await writeFile(join(app.dataDir, rel), Buffer.alloc(0));
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO videos (id, workspace_id, guide_id, session_id, path, title, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      id, body.workspaceId, body.guideId ?? null, body.sessionId ?? null,
      rel, body.title ?? 'Screen recording', req.user!.id, now,
    );
    // link the capture session so step posts get video_ms timestamps
    if (body.sessionId) {
      const s = getCaptureSession(db, body.sessionId);
      if (s) {
        db.prepare('UPDATE capture_sessions SET video_id = ?, video_started_at = ? WHERE id = ?')
          .run(id, now, body.sessionId);
      }
    }
    return reply.code(201).send({ video: getVideo(db, id) });
  });

  app.post('/api/videos/:id/chunk', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !canWriteWorkspace(memberRole(db, v.workspace_id, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) {
      return reply.code(400).send({ error: 'Empty chunk.' });
    }
    const stream = createWriteStream(join(app.dataDir, v.path), { flags: 'a' });
    await new Promise<void>((res, rej) => {
      stream.write(buf, (e) => (e ? rej(e) : undefined));
      stream.end(() => res());
      stream.on('error', rej);
    });
    return { ok: true };
  });

  // Finalize: duration/dims/thumbnail (dataURL png).
  app.post('/api/videos/:id/finish', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !canWriteWorkspace(memberRole(db, v.workspace_id, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as {
      durationMs?: number; width?: number; height?: number; thumbnailDataUrl?: string;
    };
    let thumb: string | null = v.thumbnail_path;
    if (body.thumbnailDataUrl?.startsWith('data:image/png;base64,')) {
      const rel = `videos/${id}.thumb.png`;
      await writeFile(join(app.dataDir, rel), Buffer.from(body.thumbnailDataUrl.split(',')[1], 'base64'));
      thumb = rel;
    }
    const size = existsSync(join(app.dataDir, v.path))
      ? statSync(join(app.dataDir, v.path)).size : 0;
    db.prepare(
      'UPDATE videos SET duration_ms = ?, width = ?, height = ?, size_bytes = ?, thumbnail_path = ? WHERE id = ?',
    ).run(body.durationMs ?? null, body.width ?? null, body.height ?? null, size, thumb, id);
    return { video: getVideo(db, id) };
  });

  // External video import (mp4/webm/mov). Multipart: file + title/workspaceId.
  app.post('/api/videos/import', async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: 'No file uploaded.' });
    const ws = (file.fields.workspaceId as { value?: string } | undefined)?.value;
    if (!ws) return reply.code(400).send({ error: 'workspaceId required.' });
    if (!canWriteWorkspace(memberRole(db, ws, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const fname = file.filename ?? 'video.webm';
    const ext = (fname.match(/\.(webm|mp4|mov|m4v)$/i)?.[0] ?? '.webm').toLowerCase();
    const id = randomUUID();
    await mkdir(join(app.dataDir, 'videos'), { recursive: true });
    const rel = `videos/${id}${ext}`;
    const buf = await file.toBuffer();
    await writeFile(join(app.dataDir, rel), buf);
    const title = (file.fields.title as { value?: string } | undefined)?.value
      ?? fname.replace(/\.[^.]+$/, '');
    db.prepare(
      `INSERT INTO videos (id, workspace_id, path, title, size_bytes, created_by, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(id, ws, rel, title, buf.length, req.user!.id, new Date().toISOString());
    return reply.code(201).send({ video: getVideo(db, id) });
  });

  app.patch('/api/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !canWriteWorkspace(memberRole(db, v.workspace_id, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    const body = req.body as {
      title?: string; trimStartMs?: number; trimEndMs?: number | null; durationMs?: number;
      width?: number; height?: number;
    };
    db.prepare(
      `UPDATE videos SET title = COALESCE(?, title), trim_start_ms = COALESCE(?, trim_start_ms),
         trim_end_ms = ?, duration_ms = COALESCE(?, duration_ms),
         width = COALESCE(?, width), height = COALESCE(?, height) WHERE id = ?`,
    ).run(body.title ?? null, body.trimStartMs ?? null,
      body.trimEndMs === undefined ? v.trim_end_ms : body.trimEndMs,
      body.durationMs ?? null, body.width ?? null, body.height ?? null, id);
    return { video: getVideo(db, id) };
  });

  app.delete('/api/videos/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !canWriteWorkspace(memberRole(db, v.workspace_id, req.user!.id))) {
      return reply.code(403).send({ error: 'Your role in this workspace is read-only.' });
    }
    db.prepare('DELETE FROM videos WHERE id = ?').run(id);
    db.prepare('UPDATE capture_sessions SET video_id = NULL WHERE video_id = ?').run(id);
    db.prepare('UPDATE steps SET video_id = NULL, video_ms = NULL WHERE video_id = ?').run(id);
    for (const p of [v.path, v.thumbnail_path]) {
      if (p) await unlink(join(app.dataDir, p)).catch(() => undefined);
    }
    return { ok: true };
  });

  // Authenticated streaming (cookie/Bearer/?token=) with range support.
  app.get('/api/videos/:id/file', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v) return reply.code(404).send({ error: 'Video not found.' });
    if (v.workspace_id && !memberRole(db, v.workspace_id, req.user!.id)) {
      return reply.code(403).send({ error: 'Not a member.' });
    }
    if (!v.workspace_id && req.authScope !== 'session') {
      return reply.code(403).send({ error: 'Not found.' });
    }
    const abs = join(app.dataDir, v.path);
    if (!existsSync(abs)) return reply.code(404).send({ error: 'File missing.' });
    const size = statSync(abs).size;
    const mime = v.path.endsWith('.mp4') || v.path.endsWith('.m4v') ? 'video/mp4'
      : v.path.endsWith('.mov') ? 'video/quicktime' : 'video/webm';
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : size - 1;
        reply.code(206).headers({
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': mime,
        });
        return reply.send(createReadStream(abs, { start, end }));
      }
    }
    reply.headers({ 'Content-Type': mime, 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    return reply.send(createReadStream(abs));
  });

  app.get('/api/videos/:id/thumb', async (req, reply) => {
    const { id } = req.params as { id: string };
    const v = getVideo(db, id);
    if (!v || !v.thumbnail_path) return reply.code(404).send({ error: 'No thumbnail.' });
    if (v.workspace_id && !memberRole(db, v.workspace_id, req.user!.id)) {
      return reply.code(403).send({ error: 'Not a member.' });
    }
    if (!v.workspace_id && req.authScope !== 'session') {
      return reply.code(403).send({ error: 'Not found.' });
    }
    const abs = join(app.dataDir, v.thumbnail_path);
    if (!existsSync(abs)) return reply.code(404).send({ error: 'No thumbnail.' });
    reply.header('Content-Type', 'image/png');
    return reply.send(createReadStream(abs));
  });
}
