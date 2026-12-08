import type { FastifyInstance } from 'fastify';
import { hashPassword, verifyPassword } from '../../security.js';
import { createUser, findUserByEmail, userCount } from '../../db/repo/users.js';
import { createSession, deleteSession } from '../../db/repo/sessions.js';
import { createOrg, createWorkspace, listWorkspaces } from '../../db/repo/workspaces.js';
import { extractToken, setSessionCookie } from '../context.js';
import { audit } from '../../audit.js';
import { ssoConfig } from '../../sso.js';
import { getSetting } from '../../db/repo/settings.js';
import { findUserById } from '../../db/repo/users.js';
import type { Edition } from '../../../shared/edition.js';

// Login throttling: per-email failed-attempt counters with lockout backoff.
const attempts = new Map<string, { count: number; lockedUntil: number }>();
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 60_000;

export function loginAllowed(email: string): boolean {
  const a = attempts.get(email);
  return !a || Date.now() > a.lockedUntil;
}

// Per-IP throttle: stops distributed password spraying that per-email
// counters miss. 30 failures/min/IP is generous for humans, fatal for bots.
const ipFails = new Map<string, number[]>();
const IP_MAX_FAILS = 30;
const IP_WINDOW_MS = 60_000;

export function ipLoginAllowed(ip: string): boolean {
  const now = Date.now();
  const list = (ipFails.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  ipFails.set(ip, list);
  return list.length < IP_MAX_FAILS;
}

export function ipLoginFailed(ip: string): void {
  const list = ipFails.get(ip) ?? [];
  list.push(Date.now());
  ipFails.set(ip, list);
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

export function authRoutes(app: FastifyInstance, edition: Edition = 'team'): void {
  const db = app.db;

  app.get('/api/setup', async () => ({
    needsSetup: userCount(db) === 0,
    edition,
    // A Solo profile has no password; the Team build must claim it before
    // anyone can sign in (the passwordless hash can never match a login).
    needsPassword:
      edition === 'team' && userCount(db) > 0 && getSetting(db, 'solo.unclaimed') === '1',
  }));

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
    setSessionCookie(reply, req, token);
    return { token, user };
  });

  // Team only: a Solo-created profile has no password. Until one is set,
  // anyone who can reach the server could take the owner account — so the
  // claim is restricted to loopback clients.
  if (edition === 'team') {
    app.post('/api/setup/claim', async (req, reply) => {
      if (getSetting(db, 'solo.unclaimed') !== '1') {
        return reply.code(409).send({ error: 'Nothing to claim.' });
      }
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip)) {
        return reply.code(403).send({ error: 'Claim must be done from this computer.' });
      }
      const body = req.body as { name?: string; email?: string; password?: string };
      if (!body.name || !body.email || !body.password) {
        return reply.code(400).send({ error: 'Name, email and password are required.' });
      }
      if (body.password.length < 8) {
        return reply.code(400).send({ error: 'Password must be at least 8 characters.' });
      }
      const owner = db
        .prepare(
          "SELECT id FROM users WHERE org_role = 'owner' AND deactivated_at IS NULL ORDER BY created_at ASC LIMIT 1",
        )
        .get() as { id: string } | undefined;
      if (!owner) return reply.code(409).send({ error: 'Nothing to claim.' });
      const taken = findUserByEmail(db, body.email.toLowerCase());
      if (taken && taken.id !== owner.id) {
        return reply.code(409).send({ error: 'That email is already in use.' });
      }
      db.prepare('UPDATE users SET name = ?, email = ?, password_hash = ? WHERE id = ?').run(
        body.name,
        body.email.toLowerCase(),
        hashPassword(body.password),
        owner.id,
      );
      db.prepare("DELETE FROM settings WHERE key = 'solo.unclaimed'").run();
      audit(db, owner.id, 'auth.claim', 'user', owner.id);
      const token = createSession(db, owner.id);
      const user = findUserById(db, owner.id);
      setSessionCookie(reply, req, token);
      return { token, user };
    });
  }

  app.post('/api/auth/login', async (req, reply) => {
    const body = req.body as { email?: string; password?: string };
    const email = (body.email ?? '').toLowerCase();
    if (!ipLoginAllowed(req.ip)) {
      return reply.code(429).send({ error: 'Too many failed attempts. Try again in a minute.' });
    }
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
      ipLoginFailed(req.ip);
      if (email) loginFailed(email);
      if (found) audit(db, found.id, 'auth.login_failed', 'user', found.id);
      return reply.code(401).send({ error: 'Email or password is incorrect.' });
    }
    attempts.delete(email);
    audit(db, found.id, 'auth.login', 'user', found.id);
    const token = createSession(db, found.id);
    const { password_hash: _ph, ...user } = found;
    setSessionCookie(reply, req, token);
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
    // /api/me lives outside the authed scope; v1 tokens must not see user identity here
    if (req.authScope !== 'session' && req.authScope !== 'capture') {
      return reply.code(403).send({ error: 'This token cannot call that endpoint.' });
    }
    return { user: req.user, workspaces: listWorkspaces(db, req.user.id) };
  });
}
