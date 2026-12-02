import type { FastifyInstance } from 'fastify';
import { hashPassword, verifyPassword } from '../../security.js';
import { createUser, findUserByEmail, userCount } from '../../db/repo/users.js';
import { createSession, deleteSession } from '../../db/repo/sessions.js';
import { createOrg, createWorkspace, listWorkspaces } from '../../db/repo/workspaces.js';
import { extractToken } from '../context.js';
import { audit } from '../../audit.js';
import { ssoConfig } from '../../sso.js';

// Login throttling: per-email failed-attempt counters with lockout backoff.
const attempts = new Map<string, { count: number; lockedUntil: number }>();
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 60_000;

export function loginAllowed(email: string): boolean {
  const a = attempts.get(email);
  return !a || Date.now() > a.lockedUntil;
}

export function loginFailed(email: string): void {
  const a = attempts.get(email) ?? { count: 0, lockedUntil: 0 };
  a.count += 1;
  if (a.count >= LOGIN_MAX_ATTEMPTS) {
    a.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
    a.count = 0;
  }
  attempts.set(email, a);
}

export function authRoutes(app: FastifyInstance): void {
  const db = app.db;

  app.get('/api/setup', async () => ({ needsSetup: userCount(db) === 0 }));

  app.post('/api/setup', async (req, reply) => {
    if (userCount(db) > 0) return reply.code(409).send({ error: 'Setup already completed.' });
    const body = req.body as {
      name?: string;
      email?: string;
      password?: string;
      orgName?: string;
      workspaceName?: string;
    };
    if (!body.name || !body.email || !body.password) {
      return reply.code(400).send({ error: 'Name, email and password are required.' });
    }
    if (body.password.length < 8) {
      return reply.code(400).send({ error: 'Password must be at least 8 characters.' });
    }
    const user = createUser(db, {
      email: body.email,
      name: body.name,
      passwordHash: hashPassword(body.password),
      orgRole: 'owner',
    });
    const orgId = createOrg(db, body.orgName || `${body.name}'s organization`);
    createWorkspace(db, {
      orgId,
      name: body.workspaceName || 'Default workspace',
      ownerUserId: user.id,
    });
    const token = createSession(db, user.id);
    reply.setCookie('kraeon', token, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https' });
    return { token, user };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = req.body as { email?: string; password?: string };
    const email = (body.email ?? '').toLowerCase();
    if (email && !loginAllowed(email)) {
      return reply.code(429).send({ error: 'Too many failed attempts. Try again in a minute.' });
    }
    const found = email ? findUserByEmail(db, email) : null;
    const deactivated = found
      ? (db.prepare('SELECT deactivated_at FROM users WHERE id = ?').get(found.id) as { deactivated_at: string | null }).deactivated_at
      : null;
    // Require-SSO: only the org owner keeps password login (break-glass).
    if (found && ssoConfig(db).requireSso && found.org_role !== 'owner') {
      return reply.code(403).send({ error: 'This organization requires SSO. Use the sign-in button below.' });
    }
    if (!found || deactivated || !body.password || !verifyPassword(body.password, found.password_hash)) {
      if (email) loginFailed(email);
      if (found) audit(db, found.id, 'auth.login_failed', 'user', found.id);
      return reply.code(401).send({ error: 'Email or password is incorrect.' });
    }
    attempts.delete(email);
    audit(db, found.id, 'auth.login', 'user', found.id);
    const token = createSession(db, found.id);
    const { password_hash: _ph, ...user } = found;
    reply.setCookie('kraeon', token, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https' });
    return { token, user };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = extractToken(req);
    if (req.user) audit(db, req.user.id, 'auth.logout', 'user', req.user.id);
    if (token) deleteSession(db, token);
    reply.clearCookie('kraeon', { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Not signed in.' });
    return { user: req.user, workspaces: listWorkspaces(db, req.user.id) };
  });
}
