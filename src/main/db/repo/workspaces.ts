import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { Workspace, WorkspaceMember, WorkspaceRole } from '../../../shared/types.js';

export function createOrg(db: DB, name: string): string {
  const id = nanoid();
  db.prepare('INSERT INTO org (id, name, created_at) VALUES (?, ?, ?)').run(id, name, now());
  return id;
}

export function getOrg(db: DB): { id: string; name: string } | null {
  return (db.prepare('SELECT id, name FROM org LIMIT 1').get() as { id: string; name: string }) ?? null;
}

export function createWorkspace(
  db: DB,
  input: { orgId: string; name: string; ownerUserId: string },
): Workspace {
  const ws: Workspace = { id: nanoid(), org_id: input.orgId, name: input.name, created_at: now() };
  db.prepare('INSERT INTO workspaces (id, org_id, name, created_at) VALUES (?, ?, ?, ?)').run(
    ws.id,
    ws.org_id,
    ws.name,
    ws.created_at,
  );
  addMember(db, ws.id, input.ownerUserId, 'admin');
  return ws;
}

export function listWorkspaces(db: DB, userId: string): Workspace[] {
  return db
    .prepare(
      `SELECT w.* FROM workspaces w
       JOIN workspace_members m ON m.workspace_id = w.id
       WHERE m.user_id = ? ORDER BY w.created_at`,
    )
    .all(userId) as unknown as Workspace[];
}

export function getWorkspace(db: DB, id: string): Workspace | null {
  return (db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as unknown as Workspace) ?? null;
}

export function renameWorkspace(db: DB, id: string, name: string): void {
  db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(name, id);
}

export function addMember(db: DB, workspaceId: string, userId: string, role: WorkspaceRole): void {
  db.prepare(
    'INSERT OR REPLACE INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)',
  ).run(workspaceId, userId, role);
}

export function memberRole(db: DB, workspaceId: string, userId: string): WorkspaceRole | null {
  const row = db
    .prepare('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?')
    .get(workspaceId, userId) as { role: WorkspaceRole } | undefined;
  return row?.role ?? null;
}

export function listMembers(db: DB, workspaceId: string): WorkspaceMember[] {
  return db
    .prepare(
      `SELECT m.workspace_id, m.user_id, m.role, u.name, u.email
       FROM workspace_members m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? ORDER BY u.name`,
    )
    .all(workspaceId) as unknown as WorkspaceMember[];
}
