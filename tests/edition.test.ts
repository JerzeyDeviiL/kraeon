import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type DB } from '../src/main/db/index.js';
import { createServer } from '../src/main/server/index.js';
import { ensureSoloProfile, SOLO_EMAIL } from '../src/main/solo.js';
import { createSession } from '../src/main/db/repo/sessions.js';
import { createGuide } from '../src/main/db/repo/guides.js';
import { getSetting } from '../src/main/db/repo/settings.js';
import { findUserByEmail } from '../src/main/db/repo/users.js';
import { auth, doSetup } from './helpers.js';

async function soloApp(): Promise<{ app: FastifyInstance; db: DB; token: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'kraeon-solo-'));
  const db = openDatabase(':memory:');
  const app = await createServer({ db, dataDir: dir, edition: 'solo' });
  await app.ready();
  const uid = ensureSoloProfile(db);
  return { app, db, token: createSession(db, uid) };
}

describe('solo edition guard', () => {
  let app: FastifyInstance;
  let db: DB;
  let token: string;
  beforeAll(async () => {
    ({ app, db, token } = await soloApp());
  });
  afterAll(async () => {
    await app.close();
  });

  it('cannot be bypassed with an percent-encoded path', async () => {
    for (const url of ['/api/%61nalytics', '/api/analytic%73?workspace_id=x', '/api/org/%75sers']) {
      const res = await app.inject({ method: 'GET', url, headers: auth(token) });
      expect(res.statusCode, url).toBe(404);
      expect(res.json().error, url).toBe('Not available in the single-user edition.');
    }
  });

  it('still serves core routes with a solo session', async () => {
    const wsId = (db.prepare('SELECT id FROM workspaces LIMIT 1').get() as { id: string }).id;
    for (const url of [`/api/guides?workspace_id=${wsId}`, '/api/pins', '/api/settings']) {
      const res = await app.inject({ method: 'GET', url, headers: auth(token) });
      expect(res.statusCode, url).toBe(200);
    }
    const pair = await app.inject({ method: 'POST', url: '/api/capture/pairing-code', headers: auth(token) });
    expect(pair.statusCode).toBe(200);
    const setup = await app.inject({ method: 'GET', url: '/api/setup' });
    expect(setup.statusCode).toBe(200);
    expect(setup.json()).toMatchObject({ needsSetup: false, edition: 'solo' });
  });

  it('404s every multi-user route family', async () => {
    const blocked: [string, string][] = [
      ['GET', '/api/analytics'],
      ['POST', '/api/analytics/view'],
      ['POST', '/api/public/view'],
      ['GET', '/api/workspaces/ws1/members'],
      ['POST', '/api/workspaces/ws1/invites'],
      ['DELETE', '/api/invites/inv1'],
      ['GET', '/api/invites/tok/info'],
      ['GET', '/api/org/users'],
      ['GET', '/api/org/workspaces'],
      ['GET', '/api/org/settings'],
      ['GET', '/api/org/audit'],
      ['GET', '/api/guides/g1/access'],
      ['POST', '/api/auth/login'],
      ['POST', '/api/setup'],
      ['POST', '/api/setup/claim'],
      ['GET', '/api/auth/sso'],
      ['GET', '/api/auth/google/start'],
      ['GET', '/api/auth/saml/start'],
      ['POST', '/api/security/scim-token'],
      ['GET', '/scim/v2/Users'],
    ];
    for (const [method, url] of blocked) {
      const res = await app.inject({ method: method as 'GET', url, headers: auth(token), payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      // the claim route is not even registered in Solo: the router's own 404
      if (url !== '/api/setup/claim') expect(res.json().error).toContain('single-user');
    }
  });

  it('query strings and trailing slashes cannot bypass the guard', async () => {
    for (const url of ['/api/analytics?x=1', '/api/analytics/', '/api/org/users/?x=1', '/api/auth/login/?y=2']) {
      const res = await app.inject({ method: url.includes('login') ? 'POST' : 'GET', url, headers: auth(token), payload: {} });
      expect(res.statusCode, url).toBe(404);
    }
    // GET /api/setup must stay reachable
    const ok = await app.inject({ method: 'GET', url: '/api/setup?x=1' });
    expect(ok.statusCode).toBe(200);
  });

  it('keeps privacy endpoints reachable', async () => {
    for (const url of ['/api/me/export', '/api/org/delete-all']) {
      // existence check: not the solo 404 body (may 4xx for other reasons)
      const res = await app.inject({ method: 'GET', url, headers: auth(token) });
      expect(res.json().error ?? '').not.toContain('single-user');
    }
  });

  it('rejects team./sso./scim. settings writes but accepts capture.*', async () => {
    const bad = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: auth(token),
      payload: { 'team.enabled': '1' },
    });
    expect(bad.statusCode).toBe(400);
    expect(getSetting(db, 'team.enabled')).toBeNull();

    const bad2 = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: auth(token),
      payload: { 'sso.jit': '1' },
    });
    expect(bad2.statusCode).toBe(400);

    const good = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: auth(token),
      payload: { 'capture.autoZoom': '0' },
    });
    expect(good.statusCode).toBe(200);
    expect(getSetting(db, 'capture.autoZoom')).toBe('0');
  });
});

describe('ensureSoloProfile', () => {
  it('creates owner + org + workspace + flag on an empty DB, idempotent', () => {
    const db = openDatabase(':memory:');
    const id1 = ensureSoloProfile(db);
    expect(getSetting(db, 'solo.unclaimed')).toBe('1');
    const user = findUserByEmail(db, SOLO_EMAIL);
    expect(user?.id).toBe(id1);
    expect(user?.org_role).toBe('owner');
    expect(user?.password_hash).toBe('');
    const ws = db.prepare('SELECT COUNT(*) AS n FROM workspaces').get() as { n: number };
    expect(ws.n).toBe(1);
    const id2 = ensureSoloProfile(db);
    expect(id2).toBe(id1);
    expect((db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(1);
  });

  it('adopts the oldest active owner on a DB with users, flag untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kraeon-teamdb-'));
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: dir });
    await app.ready();
    const token = await doSetup(app);
    await app.close();
    void token;
    // simulate: solo.unclaimed absent (team-created profile)
    const id = ensureSoloProfile(db);
    const owner = db.prepare("SELECT id FROM users WHERE org_role='owner'").get() as { id: string };
    expect(id).toBe(owner.id);
    expect(getSetting(db, 'solo.unclaimed')).toBeNull();
    const hash = (findUserByEmail(db, 'owner@test.dev') as { password_hash: string }).password_hash;
    expect(hash).not.toBe('');
  });
});

describe('passwordless profile cannot log in', () => {
  it('login with empty or any password → 401', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kraeon-pwless-'));
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: dir }); // team edition on a solo profile
    await app.ready();
    ensureSoloProfile(db);
    for (const password of ['', 'anything123']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: SOLO_EMAIL, password },
      });
      expect(res.statusCode).toBe(401);
    }
    await app.close();
  });
});

describe('team claim of a solo profile', () => {
  it('full claim lifecycle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kraeon-claim-'));
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: dir });
    await app.ready();
    const soloId = ensureSoloProfile(db);
    // guide created under the solo profile must survive the claim
    const wsId = (db.prepare('SELECT id FROM workspaces LIMIT 1').get() as { id: string }).id;
    createGuide(db, { workspaceId: wsId, title: 'Solo guide', createdBy: soloId });

    const setup = await app.inject({ method: 'GET', url: '/api/setup' });
    expect(setup.json()).toMatchObject({ needsSetup: false, edition: 'team', needsPassword: true });

    // non-loopback claim → 403
    const remote = await app.inject({
      method: 'POST',
      url: '/api/setup/claim',
      remoteAddress: '192.168.1.50',
      payload: { name: 'Me', email: 'me@x.dev', password: 'password123' },
    });
    expect(remote.statusCode).toBe(403);

    // short password → 400
    const short = await app.inject({
      method: 'POST',
      url: '/api/setup/claim',
      payload: { name: 'Me', email: 'me@x.dev', password: 'short' },
    });
    expect(short.statusCode).toBe(400);

    // valid claim → 200 + token
    const ok = await app.inject({
      method: 'POST',
      url: '/api/setup/claim',
      payload: { name: 'Me', email: 'me@x.dev', password: 'password123' },
    });
    expect(ok.statusCode).toBe(200);
    const { token } = ok.json() as { token: string };
    expect(token).toBeTruthy();
    expect(getSetting(db, 'solo.unclaimed')).toBeNull();

    // login with the new credentials works
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'me@x.dev', password: 'password123' },
    });
    expect(login.statusCode).toBe(200);

    // second claim → 409
    const again = await app.inject({
      method: 'POST',
      url: '/api/setup/claim',
      payload: { name: 'Me', email: 'me2@x.dev', password: 'password123' },
    });
    expect(again.statusCode).toBe(409);

    // guides created under the solo profile are still listed
    const guides = await app.inject({
      method: 'GET',
      url: `/api/guides?workspace_id=${wsId}`,
      headers: auth(token),
    });
    expect(guides.statusCode).toBe(200);
    expect(JSON.stringify(guides.json())).toContain('Solo guide');

    // needsPassword now false
    const setup2 = await app.inject({ method: 'GET', url: '/api/setup' });
    expect(setup2.json().needsPassword).toBe(false);
    await app.close();
  });
});

describe('team edition unchanged', () => {
  it('default setup + previously-blocked routes still work', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kraeon-team-'));
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: dir });
    await app.ready();
    const setup = await app.inject({ method: 'GET', url: '/api/setup' });
    expect(setup.json()).toMatchObject({ needsSetup: true, edition: 'team', needsPassword: false });
    const token = await doSetup(app);
    const res = await app.inject({ method: 'GET', url: '/api/analytics', headers: auth(token) });
    expect(res.statusCode).not.toBe(404);
    await app.close();
  });
});
