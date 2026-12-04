// Central permission resolution. Every route that reads or writes a guide
// should funnel through guideAccess so workspace roles and per-guide
// overrides are enforced identically everywhere.
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../db/index.js';
import type { Guide, User, WorkspaceRole } from '../../shared/types.js';
import { getGuide } from '../db/repo/guides.js';
import { memberRole } from '../db/repo/workspaces.js';
import { getSetting } from '../db/repo/settings.js';

export type Access = 'edit' | 'view' | null;

export function guideAccess(db: DB, user: User | null, guideId: string): Access {
  const guide = getGuide(db, guideId);
  if (!guide || !user) return null;
  const wsRole = memberRole(db, guide.workspace_id, user.id);
  if (!wsRole) return null;
  const ov = db
    .prepare('SELECT role FROM guide_access WHERE guide_id = ? AND user_id = ?')
    .get(guideId, user.id) as { role: 'view' | 'edit' } | undefined;
  if (ov) return ov.role;
  if (wsRole === 'viewer') return 'view';
  return 'edit'; // admin + editor
}

export function canEdit(access: Access): boolean {
  return access === 'edit';
}

/** Workspace-role write check (admin|editor) — distinct from per-guide access. */
export function canWriteWorkspace(r: WorkspaceRole | null): boolean {
  return r === 'admin' || r === 'editor';
}

export function orgRole(db: DB, userId: string): string | null {
  const u = db.prepare('SELECT org_role, deactivated_at FROM users WHERE id = ?').get(userId) as
    | { org_role: string; deactivated_at: string | null }
    | undefined;
  return u && !u.deactivated_at ? u.org_role : null;
}

/** Org-wide toggle: admins can forbid public links. */
export function publicLinksAllowed(db: DB): boolean {
  return getSetting(db, 'org.allowPublicLinks') !== '0';
}

export function analyticsEnabled(db: DB): boolean {
  return getSetting(db, 'analytics.disabled') !== '1';
}

export function guidePublic(db: DB, guide: Guide): boolean {
  return guide.visibility === 'public' && !!guide.share_token && publicLinksAllowed(db);
}

export function roleRank(r: WorkspaceRole | null): number {
  return r === 'admin' ? 3 : r === 'editor' ? 2 : r === 'viewer' ? 1 : 0;
}

// ---- role validation: never store arbitrary role strings ----

export const WORKSPACE_ROLES = ['admin', 'editor', 'viewer'] as const;
export const ORG_ROLES = ['owner', 'admin', 'member'] as const;
export const GUIDE_ACCESS_ROLES = ['view', 'edit'] as const;

export function isWorkspaceRole(r: unknown): r is WorkspaceRole {
  return typeof r === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(r);
}
export function isOrgRole(r: unknown): r is (typeof ORG_ROLES)[number] {
  return typeof r === 'string' && (ORG_ROLES as readonly string[]).includes(r);
}
export function isGuideAccessRole(r: unknown): r is 'view' | 'edit' {
  return typeof r === 'string' && (GUIDE_ACCESS_ROLES as readonly string[]).includes(r);
}

/** True when the caller is an org owner or admin. */
export function isOrgAdmin(user: { org_role?: string } | null | undefined): boolean {
  return !!user && (user.org_role === 'owner' || user.org_role === 'admin');
}

/** Guard helpers shared by every admin route (send the error reply themselves). */
export async function requireSession(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!req.user) {
    await reply.code(401).send({ error: 'Sign in required' });
    return false;
  }
  return true;
}

export async function requireOrgAdmin(req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (!isOrgAdmin(req.user)) {
    await reply.code(403).send({ error: 'Org admins only' });
    return false;
  }
  return true;
}
