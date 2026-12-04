import type { FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../db/index.js';
import type { User } from '../../shared/types.js';
import { findSessionUser } from '../db/repo/sessions.js';
import { findApiTokenUser } from '../db/repo/capture.js';
import { findUserById } from '../db/repo/users.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: DB;
    dataDir: string;
  }
  interface FastifyRequest {
    user: User | null;
    sessionToken: string | null;
    /** 'session' | api-token scopes ('capture', 'v1:read', 'v1:write') | null */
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
  // ?token= exists for <img>/<video> URLs — GET only, never for writes.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const q = (req.query as Record<string, unknown>)?.token;
    if (typeof q === 'string' && q) return q;
  }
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
    // API token (browser-extension capture token or /api/v1 token)
    const api = findApiTokenUser(db, token); // JOIN already excludes deactivated users
    if (api) {
      user = findUserById(db, api.userId);
      req.authScope = api.scopes;
    }
  }
  req.user = user;
  return user;
}

// Capture tokens (issued to the browser extension via pairing) may call only
// the routes the extension actually uses. Everything else needs a session.
// routeOptions.url is the registered pattern (e.g. '/api/capture/sessions/:id/steps').
const CAPTURE_TOKEN_GETS = new Set([
  '/api/me',
  '/api/guides',
  '/api/guides/:id/steps',
  '/api/guides/:id/tour',
  '/api/pins',
]);
const CAPTURE_TOKEN_POSTS = new Set(['/api/pins']);

function captureTokenAllowed(req: FastifyRequest): boolean {
  const url = req.routeOptions?.url ?? '';
  // session lifecycle: list/create/get/control/steps under /api/capture/sessions*
  if (url.startsWith('/api/capture/sessions')) return true;
  if (req.method === 'GET' || req.method === 'HEAD') return CAPTURE_TOKEN_GETS.has(url);
  if (req.method === 'POST') return CAPTURE_TOKEN_POSTS.has(url);
  return false;
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) {
    await reply.code(401).send({ error: 'Not signed in. Sign in and try again.' });
    return;
  }
  if (req.authScope === 'session') return;
  if (req.authScope === 'capture') {
    if (captureTokenAllowed(req)) return;
    await reply.code(403).send({ error: 'This token cannot call that endpoint.' });
    return;
  }
  // v1:* tokens belong to /api/v1 only
  await reply.code(403).send({ error: 'This token cannot call that endpoint.' });
}

/** Session-cookie writer shared by every login/invite path (Secure on https). */
export function setSessionCookie(reply: FastifyReply, req: FastifyRequest, token: string): void {
  reply.setCookie('kraeon', token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: req.protocol === 'https',
  });
}

