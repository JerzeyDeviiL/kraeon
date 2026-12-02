// Audit log: actor, action, entity, metadata JSON. Never log secrets or
// field values. Retention prunes rows older than settings.audit.retentionDays.
import { randomUUID } from 'node:crypto';
import type { DB } from './db/index.js';
import { getSetting } from './db/repo/settings.js';

export function audit(
  db: DB,
  actorId: string | null,
  action: string,
  entity?: string,
  entityId?: string,
  meta?: Record<string, unknown>,
): void {
  db.prepare('INSERT INTO audit_log (id, actor_id, action, entity, entity_id, data_json, created_at) VALUES (?,?,?,?,?,?,?)').run(
    randomUUID(), actorId, action, entity ?? null, entityId ?? null, meta ? JSON.stringify(meta) : null,
    new Date().toISOString(),
  );
}

export function pruneAudit(db: DB): void {
  const days = Number(getSetting(db, 'audit.retentionDays') ?? 90) || 90;
  db.prepare('DELETE FROM audit_log WHERE created_at < ?').run(
    new Date(Date.now() - days * 86400_000).toISOString(),
  );
}
