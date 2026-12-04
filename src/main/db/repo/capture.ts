import { createHash, randomInt } from 'node:crypto';
import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { CaptureSession, CaptureSessionState } from '../../../shared/types.js';

// ---- pairing codes (6 digits, 5 min, single use) ----

export function createPairingCode(db: DB, userId: string): { code: string; expiresAt: string } {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO pairing_codes (code, user_id, expires_at) VALUES (?, ?, ?)').run(
    code,
    userId,
    expiresAt,
  );
  return { code, expiresAt };
}

/** Consumes the code (single use). Returns userId or null. */
export function redeemPairingCode(db: DB, code: string): string | null {
  const row = db
    .prepare('SELECT user_id, expires_at FROM pairing_codes WHERE code = ?')
    .get(code) as { user_id: string; expires_at: string } | undefined;
  if (!row || row.expires_at <= now()) return null;
  db.prepare('DELETE FROM pairing_codes WHERE code = ?').run(code);
  return row.user_id;
}

// ---- api tokens (scope 'capture' for extension) ----

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function createApiToken(
  db: DB,
  input: { userId: string; name: string; scopes: string; rawToken: string },
): { id: string } {
  const id = nanoid();
  db.prepare(
    'INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.userId, input.name, sha256(input.rawToken), input.scopes, now());
  return { id };
}

export function findApiTokenUser(
  db: DB,
  rawToken: string,
): { userId: string; scopes: string; tokenId: string } | null {
  const row = db
    .prepare(
      `SELECT t.id, t.user_id, t.scopes FROM api_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL AND u.deactivated_at IS NULL`,
    )
    .get(sha256(rawToken)) as { id: string; user_id: string; scopes: string } | undefined;
  if (!row) return null;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id);
  return { userId: row.user_id, scopes: row.scopes, tokenId: row.id };
}

export function listApiTokens(db: DB, userId: string, scope: string) {
  return db
    .prepare(
      `SELECT id, name, created_at, last_used_at FROM api_tokens
       WHERE user_id = ? AND scopes = ? AND revoked_at IS NULL ORDER BY created_at DESC`,
    )
    .all(userId, scope) as unknown as {
    id: string;
    name: string;
    created_at: string;
    last_used_at: string | null;
  }[];
}

export function revokeApiToken(db: DB, userId: string, tokenId: string): boolean {
  const res = db
    .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
    .run(now(), tokenId, userId);
  return res.changes > 0;
}

// ---- capture sessions ----

export function createCaptureSession(
  db: DB,
  input: {
    workspaceId: string;
    guideId: string;
    source: 'browser' | 'desktop';
    insertAfterStepId?: string | null;
    createdGuide: boolean;
    userId: string;
  },
): CaptureSession {
  const s: CaptureSession = {
    id: nanoid(),
    workspace_id: input.workspaceId,
    guide_id: input.guideId,
    source: input.source,
    state: 'recording',
    insert_after_step_id: input.insertAfterStepId ?? null,
    created_by: input.userId,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO capture_sessions
       (id, workspace_id, guide_id, source, state, insert_after_step_id, last_inserted_step_id,
        created_guide, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    s.id,
    s.workspace_id,
    s.guide_id,
    s.source,
    s.state,
    s.insert_after_step_id,
    s.insert_after_step_id,
    input.createdGuide ? 1 : 0,
    s.created_by,
    s.created_at,
  );
  return s;
}

export function getCaptureSession(db: DB, id: string) {
  return db.prepare('SELECT * FROM capture_sessions WHERE id = ?').get(id) as unknown as
    | (CaptureSession & { last_inserted_step_id: string | null; created_guide: number })
    | undefined;
}

export function setSessionState(db: DB, id: string, state: CaptureSessionState): void {
  db.prepare('UPDATE capture_sessions SET state = ? WHERE id = ?').run(state, id);
}

export function setSessionLastStep(db: DB, id: string, stepId: string | null): void {
  db.prepare('UPDATE capture_sessions SET last_inserted_step_id = ? WHERE id = ?').run(stepId, id);
}

export function deleteSessionSteps(db: DB, sessionId: string): string[] {
  const rows = db
    .prepare('SELECT id, guide_id, position FROM steps WHERE capture_session_id = ?')
    .all(sessionId) as unknown as { id: string; guide_id: string; position: number }[];
  for (const r of rows) {
    db.prepare('DELETE FROM steps WHERE id = ?').run(r.id);
    db.prepare(
      'UPDATE steps SET position = position - 1 WHERE guide_id = ? AND position > ?',
    ).run(r.guide_id, r.position);
  }
  return rows.map((r) => r.id);
}

export function listCaptureSessions(db: DB, workspaceId: string): CaptureSession[] {
  return db
    .prepare(
      'SELECT * FROM capture_sessions WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 25',
    )
    .all(workspaceId) as unknown as CaptureSession[];
}
