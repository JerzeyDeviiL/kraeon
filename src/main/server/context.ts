import type { FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../db/index.js';
import type { User, WorkspaceRole } from '../../shared/types.js';
import { findSessionUser } from '../db/repo/sessions.js';
import { findApiTokenUser } from '../db/repo/capture.js';
import { findUserById } from '../db/repo/users.js';
import { memberRole } from '../db/repo/workspaces.js';
import { getGuide } from '../db/repo/guides.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: DB;
    dataDir: string;
  }
  interface FastifyRequest {
    user: User | null;
    sessionToken: string | null;
    /** 'session' | 'capture' (api token) | null */
    authScope: string | null;
    db: DB;
    dataDir: string;
  }
}

export function extractToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  const cookie = req.headers.cookie;
  if (cookie) {
    const match = /(?:^|;\s*)kraeon=([^;]+)/.exec(cookie);
    if (match) return decodeURIComponent(match[1]);
  }
  const q = (req.query as Record<string, unknown>)?.token;
  if (typeof q === 'string' && q) return q;
  return null;
}

export function authenticate(db: DB, req: FastifyRequest): User | null {
  const token = extractToken(req);
  req.sessionToken = token;
  req.authScope = null;
  let user = token ? findSessionUser(db, token) : null;
  if (user) {
    req.authScope = 'session';
  } else if (token) {
    // API token (e.g. browser extension capture token)
    const api = findApiTokenUser(db, token);
    if (api) {
      user = findUserById(db, api.userId);
      req.authScope = api.scopes;
    }
  }
  req.user = user;
  return user;
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) {
    await reply.code(401).send({ error: 'Not signed in. Sign in and try again.' });
  }
}

/** Resolve the caller's role in the workspace that owns this guide. */
export function guideRole(db: DB, req: FastifyRequest, guideId: string): WorkspaceRole | null {
  const guide = getGuide(db, guideId);
  if (!guide || !req.user) return null;
  return memberRole(db, guide.workspace_id, req.user.id);
}

export function canWrite(role: WorkspaceRole | null): boolean {
  return role === 'admin' || role === 'editor';
}
