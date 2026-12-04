import { randomBytes } from 'node:crypto';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { User } from '../../../shared/types.js';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export function createSession(db: DB, userId: string): string {
  const token = randomBytes(32).toString('base64url');
  const created = now();
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId,
    created,
    expires,
  );
  return token;
}

export function findSessionUser(db: DB, token: string): User | null {
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.org_role, u.created_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ? AND u.deactivated_at IS NULL`,
    )
    .get(token, now()) as User | undefined;
  return row ?? null;
}

export function deleteSession(db: DB, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}
