// Security regression tests: token scopes, deactivated users, settings
// lockdown, permission overrides, org-role rules, pins/images IDOR,
// host/origin guards, pairing + webhook limits, sanitizer, upload ext,
// image authz, pending-PII public pages.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Guide, Step } from '../src/shared/types.js';
import type { DB } from '../src/main/db/index.js';
import { auth, doSetup, makeApp } from './helpers.js';
import { createUser } from '../src/main/db/repo/users.js';
import { hashPassword } from '../src/main/security.js';
import { createSession } from '../src/main/db/repo/sessions.js';
import { addMember } from '../src/main/db/repo/workspaces.js';
import { createApiToken } from '../src/main/db/repo/capture.js';
import { sanitizeHtml } from '../src/shared/exportHtml.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

interface Ctx {
  app: FastifyInstance;
  db: DB;
  dataDir: string;
  token: string;
  wid: string;
  uid: string;
}

async function setup(): Promise<Ctx> {
  const { app, db, dataDir } = await makeApp();
  const token = await doSetup(app);
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  const wid = me.json().workspaces[0].id as string;
  const uid = me.json().user.id as string;
  return { app, db, dataDir, token, wid, uid };
}

async function makeGuide(ctx: Ctx, title = 'G'): Promise<Guide> {
  const r = await ctx.app.inject({
    method: 'POST', url: '/api/guides', headers: auth(ctx.token),
    payload: { workspaceId: ctx.wid, title },
  });
  return r.json().guide as Guide;
}

async function addUser(ctx: Ctx, email: string, wsRole: 'admin' | 'editor' | 'viewer', orgRole = 'member'): Promise<{ id: string; token: string }> {
  const u = createUser(ctx.db, { email, name: email, passwordHash: hashPassword('password123'), orgRole: orgRole as never });
  addMember(ctx.db, ctx.wid, u.id, wsRole);
  return { id: u.id, token: createSession(ctx.db, u.id) };
}

function captureToken(ctx: Ctx): string {
  const raw = `krc_test_${randomUUID()}`;
  createApiToken(ctx.db, { userId: ctx.uid, name: 'ext', scopes: 'capture', rawToken: raw });
  return raw;
}
function v1Token(ctx: Ctx, scopes: 'v1:read' | 'v1:write' = 'v1:read'): string {
  const raw = `krn_test_${randomUUID()}`;
  createApiToken(ctx.db, { userId: ctx.uid, name: 'api', scopes, rawToken: raw });
  return raw;
}

// ---------- A1: token scopes ----------
describe('A1 token scope enforcement', () => {
  it('capture token: rejected on settings/tokens, allowed on extension routes', async () => {
    const ctx = await setup();
    const cap = captureToken(ctx);
    const g = await makeGuide(ctx);
    const step = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'S' } })
    ).json().step as Step;

    // denied: session-only surfaces
    for (const [method, url] of [
      ['PUT', '/api/settings'],
      ['POST', '/api/tokens'],
      ['GET', '/api/capture/tokens'],
      ['POST', '/api/capture/pairing-code'],
      ['GET', '/api/org/users'],
      ['DELETE', '/api/guides/' + g.id],
    ] as const) {
      const r = await ctx.app.inject({ method, url, headers: auth(cap), payload: method === 'PUT' || method === 'POST' ? {} : undefined });
      expect([401, 403], `${method} ${url}`).toContain(r.statusCode);
    }

    // allowed: the extension's actual calls
    expect((await ctx.app.inject({ url: '/api/me', headers: auth(cap) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: `/api/guides?workspace_id=${ctx.wid}`, headers: auth(cap) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(cap) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: `/api/guides/${g.id}/tour`, headers: auth(cap) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: '/api/pins', headers: auth(cap) })).statusCode).toBe(200);
    const pin = await ctx.app.inject({
      method: 'POST', url: '/api/pins', headers: auth(cap),
      payload: { guide_id: g.id, page_url: 'https://example.com/*' },
    });
    expect(pin.statusCode).toBe(201);
    void step;
  });

  it('v1 token rejected on internal routes, works on /api/v1', async () => {
    const ctx = await setup();
    const v1 = v1Token(ctx);
    expect((await ctx.app.inject({ url: '/api/me', headers: auth(v1) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ url: '/api/guides?workspace_id=' + ctx.wid, headers: auth(v1) })).statusCode).toBe(403);
    expect((await ctx.app.inject({ url: '/api/v1/guides', headers: auth(v1) })).statusCode).toBe(200);
    const vw = v1Token(ctx, 'v1:write');
    const created = await ctx.app.inject({
      method: 'POST', url: '/api/v1/guides', headers: auth(vw),
      payload: { workspace_id: ctx.wid, title: 'Via API' },
    });
    expect(created.statusCode).toBe(201);
    // viewer-role write via v1 must fail (A9)
    const viewer = await addUser(ctx, 'viewer@test.dev', 'viewer');
    const vToken = `krn_v_${randomUUID()}`;
    createApiToken(ctx.db, { userId: viewer.id, name: 'v', scopes: 'v1:write', rawToken: vToken });
    const denied = await ctx.app.inject({
      method: 'POST', url: '/api/v1/guides', headers: auth(vToken),
      payload: { workspace_id: ctx.wid, title: 'Nope' },
    });
    expect(denied.statusCode).toBe(403);
  });
});

// ---------- A2: deactivated users ----------
describe('A2 deactivated users lose access', () => {
  it('session and api token both rejected after deactivation', async () => {
    const ctx = await setup();
    const u = await addUser(ctx, 'soon@test.dev', 'editor');
    const cap = `krc_dep_${randomUUID()}`;
    createApiToken(ctx.db, { userId: u.id, name: 'ext', scopes: 'capture', rawToken: cap });

    expect((await ctx.app.inject({ url: '/api/me', headers: auth(u.token) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ url: '/api/me', headers: auth(cap) })).statusCode).toBe(200);

    ctx.db.prepare("UPDATE users SET deactivated_at = ? WHERE id = ?").run(new Date().toISOString(), u.id);
    expect((await ctx.app.inject({ url: '/api/me', headers: auth(u.token) })).statusCode).toBe(401);
    expect((await ctx.app.inject({ url: '/api/me', headers: auth(cap) })).statusCode).toBe(401);
    // sessions are deleted on admin-driven deactivation (PATCH route)
    const adminPatch = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${u.id}`, headers: auth(ctx.token),
      payload: { deactivated: true },
    });
    expect(adminPatch.statusCode).toBe(200);
    expect((ctx.db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id = ?').get(u.id) as { n: number }).n).toBe(0);
  });
});

// ---------- A3: settings lockdown ----------
describe('A3 settings write protection', () => {
  it('non-admin PUT → 403; owner PUT unknown key → 400; GET hides secrets', async () => {
    const ctx = await setup();
    const member = await addUser(ctx, 'member@test.dev', 'viewer');

    const denied = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(member.token),
      payload: { 'capture.autoBlurPii': '0' },
    });
    expect(denied.statusCode).toBe(403);

    const unknown = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'scim.tokenHash': 'x', 'evil.key': '1' },
    });
    expect(unknown.statusCode).toBe(400);

    const badBool = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'team.enabled': 'yes' },
    });
    expect(badBool.statusCode).toBe(400);

    const badRole = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'sso.jitRole': 'superuser' },
    });
    expect(badRole.statusCode).toBe(400);

    // GET never leaks secrets
    ctx.db.prepare("INSERT INTO settings (key, value) VALUES ('scim.tokenHash','deadbeef'),('sso.google.clientSecret','shh') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    const get = await ctx.app.inject({ url: '/api/settings', headers: auth(member.token) });
    const settings = get.json().settings as Record<string, string>;
    expect(settings['scim.tokenHash']).toBeUndefined();
    expect(settings['sso.google.clientSecret']).toBe('');
    expect(settings['sso.google.clientSecretSet']).toBe('1');

    // empty clientSecret keeps the stored one; real write works
    const keep = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'sso.google.clientSecret': '' },
    });
    expect(keep.statusCode).toBe(200);
    const secretRow = ctx.db.prepare("SELECT value FROM settings WHERE key='sso.google.clientSecret'").get() as { value: string };
    expect(secretRow.value).toBe('shh');
    const okPut = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'capture.autoBlurPii': '0', 'server.port': '49999' },
    });
    expect(okPut.statusCode).toBe(200);
    expect((okPut.json().settings as Record<string, string>)['capture.autoBlurPii']).toBe('0');
  });

  it('rejects the whole PUT when any key is invalid — nothing is written', async () => {
    const ctx = await setup();
    const before = (await ctx.app.inject({ url: '/api/settings', headers: auth(ctx.token) }))
      .json().settings as Record<string, string>;
    const r = await ctx.app.inject({
      method: 'PUT', url: '/api/settings', headers: auth(ctx.token),
      payload: { 'capture.autoZoom': '0', 'bogus.key': '1' },
    });
    expect(r.statusCode).toBe(400);
    const after = (await ctx.app.inject({ url: '/api/settings', headers: auth(ctx.token) }))
      .json().settings as Record<string, string>;
    expect(after['capture.autoZoom']).toBe(before['capture.autoZoom']);
  });
});

// ---------- A4: per-guide view override ----------
describe('A4 per-guide overrides honored everywhere', () => {
  it('view-only override blocks step PATCH and DELETE', async () => {
    const ctx = await setup();
    const ed = await addUser(ctx, 'ed@test.dev', 'editor');
    const g = await makeGuide(ctx);
    const step = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'S' } })
    ).json().step as Step;
    // editor gets 'view' override on this guide
    ctx.db.prepare('INSERT INTO guide_access (guide_id, user_id, role) VALUES (?,?,?)').run(g.id, ed.id, 'view');

    const patch = await ctx.app.inject({
      method: 'PATCH', url: `/api/steps/${step.id}`, headers: auth(ed.token),
      payload: { title: 'hacked' },
    });
    expect(patch.statusCode).toBe(403);
    const del = await ctx.app.inject({ method: 'DELETE', url: `/api/steps/${step.id}`, headers: auth(ed.token) });
    expect(del.statusCode).toBe(403);
    const branch = await ctx.app.inject({ method: 'DELETE', url: `/api/branches/nonexistent`, headers: auth(ed.token) });
    expect([403, 404]).toContain(branch.statusCode);
    // but they can still read
    expect((await ctx.app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(ed.token) })).statusCode).toBe(200);
    void step;
  });
});

// ---------- A5/A6: role validation + org escalation ----------
describe('A5/A6 role validation and owner protection', () => {
  it('invalid roles rejected; admin cannot grant owner or touch owner', async () => {
    const ctx = await setup();
    const g = await makeGuide(ctx);
    const ed = await addUser(ctx, 'ed2@test.dev', 'editor');

    // invalid workspace role on member patch
    const badMem = await ctx.app.inject({
      method: 'PATCH', url: `/api/workspaces/${ctx.wid}/members/${ed.id}`, headers: auth(ctx.token),
      payload: { role: 'superuser' },
    });
    expect(badMem.statusCode).toBe(400);
    // invalid guide access role
    const badAcc = await ctx.app.inject({
      method: 'PUT', url: `/api/guides/${g.id}/access/${ed.id}`, headers: auth(ctx.token),
      payload: { role: 'admin' },
    });
    expect(badAcc.statusCode).toBe(400);
    // access for non-member of workspace rejected
    const outsider = createUser(ctx.db, { email: 'out@test.dev', name: 'o', passwordHash: hashPassword('password123'), orgRole: 'member' as never });
    const nonMember = await ctx.app.inject({
      method: 'PUT', url: `/api/guides/${g.id}/access/${outsider.id}`, headers: auth(ctx.token),
      payload: { role: 'view' },
    });
    expect(nonMember.statusCode).toBe(400);

    // org admin cannot make self owner
    const admin = await addUser(ctx, 'adm@test.dev', 'viewer', 'admin');
    const selfOwner = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${admin.id}`, headers: auth(admin.token),
      payload: { org_role: 'owner' },
    });
    expect(selfOwner.statusCode).toBe(403);
    // admin cannot delete the owner
    const delOwner = await ctx.app.inject({
      method: 'POST', url: `/api/org/users/${ctx.uid}/delete`, headers: auth(admin.token),
    });
    expect(delOwner.statusCode).toBe(403);
    // admin cannot demote the owner
    const demote = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${ctx.uid}`, headers: auth(admin.token),
      payload: { org_role: 'member' },
    });
    expect(demote.statusCode).toBe(403);
    // last owner cannot be demoted/deleted even by themselves via route
    const selfDemote = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${ctx.uid}`, headers: auth(ctx.token),
      payload: { org_role: 'admin' },
    });
    expect(selfDemote.statusCode).toBe(409);
    // invalid org_role value
    const badOrg = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${ed.id}`, headers: auth(ctx.token),
      payload: { org_role: 'root' },
    });
    expect(badOrg.statusCode).toBe(400);
    // self-deactivation blocked
    const selfDeact = await ctx.app.inject({
      method: 'PATCH', url: `/api/org/users/${ctx.uid}`, headers: auth(ctx.token),
      payload: { deactivated: true },
    });
    expect(selfDeact.statusCode).toBe(400);
  });
});

// ---------- A8: pins IDOR ----------
describe('A8 pins require workspace membership', () => {
  it('workspace_id filter rejected for non-members', async () => {
    const ctx = await setup();
    const other = await setup(); // separate install = separate workspace
    const pin = await ctx.app.inject({
      method: 'POST', url: '/api/pins', headers: auth(ctx.token),
      payload: { guide_id: (await makeGuide(ctx)).id, page_url: 'https://x.dev/*' },
    });
    expect(pin.statusCode).toBe(201);
    const leak = await other.app.inject({ url: `/api/pins?workspace_id=${ctx.wid}`, headers: auth(other.token) });
    // different DB entirely — always empty; the real check is same-install non-member:
    const member = await addUser(ctx, 'nm@test.dev', 'viewer');
    // member IS a member of ctx.wid — use a user with no membership instead
    const lone = createUser(ctx.db, { email: 'lone@test.dev', name: 'l', passwordHash: hashPassword('password123'), orgRole: 'member' as never });
    const loneTok = createSession(ctx.db, lone.id);
    const r = await ctx.app.inject({ url: `/api/pins?workspace_id=${ctx.wid}`, headers: auth(loneTok) });
    expect(r.statusCode).toBe(403);
    void member; void leak;
  });
});

// ---------- A9: foreign image_id ----------
describe('A9 image_id lineage', () => {
  it('step cannot point at another guide\'s image', async () => {
    const ctx = await setup();
    const g1 = await makeGuide(ctx, 'G1');
    const g2 = await makeGuide(ctx, 'G2');
    const s1 = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g1.id}/steps`, headers: auth(ctx.token), payload: { title: 'S1' } })
    ).json().step as Step;
    // upload an image attached to g1's step
    const boundary = '----sec';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="stepId"\r\n\r\n${s1.id}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await ctx.app.inject({ method: 'POST', url: '/api/images', headers: { ...auth(ctx.token), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(up.statusCode).toBe(201);
    const imgId = up.json().image.id as string;

    const s2 = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g2.id}/steps`, headers: auth(ctx.token), payload: { title: 'S2' } })
    ).json().step as Step;
    const bad = await ctx.app.inject({
      method: 'PATCH', url: `/api/steps/${s2.id}`, headers: auth(ctx.token),
      payload: { image_id: imgId },
    });
    expect(bad.statusCode).toBe(400);
    // same guide is fine
    const ok = await ctx.app.inject({
      method: 'PATCH', url: `/api/steps/${s1.id}`, headers: auth(ctx.token),
      payload: { image_id: imgId },
    });
    expect(ok.statusCode).toBe(200);
  });
});

// ---------- B1/B2: host + origin ----------
describe('B1/B2 host and origin guards', () => {
  it('rejects foreign Host, accepts loopback', async () => {
    const { app } = await makeApp();
    await doSetup(app);
    const bad = await app.inject({ url: '/api/setup', headers: { host: 'evil.example.com' } });
    expect(bad.statusCode).toBe(421);
    const good = await app.inject({ url: '/api/setup' }); // default Host: localhost:80
    expect(good.statusCode).toBe(200);
  });

  it('rejects cross-origin writes, allows bearer + same-origin', async () => {
    const ctx = await setup();
    // CSRF risk is cookie-authenticated writes; Bearer requests are exempt by design
    const cross = await ctx.app.inject({
      method: 'POST', url: '/api/guides',
      headers: { cookie: `kraeon=${ctx.token}`, origin: 'https://evil.example.com', host: 'localhost:80' },
      payload: { workspaceId: ctx.wid, title: 'x' },
    });
    expect(cross.statusCode).toBe(403);
    // bearer token without origin (extension/curl style) is fine
    const noOrigin = await ctx.app.inject({
      method: 'POST', url: '/api/guides', headers: auth(ctx.token),
      payload: { workspaceId: ctx.wid, title: 'ok' },
    });
    expect(noOrigin.statusCode).toBe(201);
    // same-origin browser post (cookie auth) is fine
    const same = await ctx.app.inject({
      method: 'POST', url: '/api/guides',
      headers: { cookie: `kraeon=${ctx.token}`, origin: 'http://localhost:47821' },
      payload: { workspaceId: ctx.wid, title: 'ok2' },
    });
    expect(same.statusCode).toBe(201);
  });

  it('allows chrome-extension origins — pairing carries no token yet', async () => {
    const ctx = await setup();
    const r = await ctx.app.inject({
      method: 'POST', url: '/api/capture/pair',
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
      payload: { code: '000000' },
    });
    // must reach the route (bad code → 4xx), not be stopped by the origin guard
    expect(r.statusCode).not.toBe(403);
  });
});

// ---------- B3: pairing limiter ----------
describe('B3 pairing brute-force limit', () => {
  it('10 failed pair attempts → 429', async () => {
    const ctx = await setup();
    let last = 0;
    for (let i = 0; i < 11; i++) {
      const r = await ctx.app.inject({ method: 'POST', url: '/api/capture/pair', payload: { code: '000000' } });
      last = r.statusCode;
    }
    expect(last).toBe(429);
    // a fresh app still works? no — limiter is global per process; success path unaffected before limit
  });
});

// ---------- B4: webhook SSRF + secret ----------
describe('B4 webhook SSRF', () => {
  it('rejects loopback/link-local targets; list hides secret', async () => {
    const ctx = await setup();
    for (const url of ['http://127.0.0.1:8080/hook', 'http://169.254.169.254/latest', 'http://[::1]/x', 'http://0.0.0.0/x']) {
      const r = await ctx.app.inject({
        method: 'POST', url: `/api/workspaces/${ctx.wid}/webhooks`, headers: auth(ctx.token),
        payload: { url, events: ['guide.created'] },
      });
      expect(r.statusCode, url).toBe(400);
    }
    // private LAN allowed (self-hosted receivers)
    const lan = await ctx.app.inject({
      method: 'POST', url: `/api/workspaces/${ctx.wid}/webhooks`, headers: auth(ctx.token),
      payload: { url: 'http://192.168.1.50/hook', secret: 's3cr3t', events: ['guide.created'] },
    });
    expect(lan.statusCode).toBe(201);
    const list = await ctx.app.inject({ url: `/api/workspaces/${ctx.wid}/webhooks`, headers: auth(ctx.token) });
    const hooks = list.json().hooks as Record<string, unknown>[];
    expect(hooks[0].secret).toBeUndefined();
    expect(hooks[0].has_secret).toBe(true);
  });
});

// ---------- C1: sanitizer + write-time sanitize ----------
describe('C1 HTML sanitization', () => {
  it('strips scripts, handlers, javascript: URLs, svg, entities', () => {
    const cases: [string, RegExp][] = [
      ['<img src=x onerror=alert(1)>', /onerror|<img/i],
      ['<a href="javascript:alert(1)">x</a>', /javascript:/i],
      ['<a href=" javascript:alert(1)">x</a>', /javascript:/i],
      ['<svg/onload=alert(1)>', /<svg|onload/i],
      ['<scr<script>ipt>alert(1)</script>', /<script/i],
      ['<p onclick=alert(1)>hi</p>', /onclick/i],
      ['<a href="x', /<a /i],
      ['<a href="&#106;avascript:alert(1)">x</a>', /&#106;|javascript:/i],
    ];
    for (const [input, banned] of cases) {
      const out = sanitizeHtml(input);
      expect(out, input).not.toMatch(banned);
    }
    // legit formatting survives
    expect(sanitizeHtml('<p>Hi <strong>there</strong></p>')).toBe('<p>Hi <strong>there</strong></p>');
    expect(sanitizeHtml('<a href="https://ok.dev">l</a>')).toContain('href="https://ok.dev"');
    // raw-text element bodies are dropped entirely, not left as stray text
    expect(sanitizeHtml('<script>alert(1)</script>')).toBe('');
    expect(sanitizeHtml('<style>body{color:red}</style><p>x</p>')).toBe('<p>x</p>');
  });

  it('body_html sanitized on PATCH write', async () => {
    const ctx = await setup();
    const g = await makeGuide(ctx);
    const step = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'S' } })
    ).json().step as Step;
    const r = await ctx.app.inject({
      method: 'PATCH', url: `/api/steps/${step.id}`, headers: auth(ctx.token),
      payload: { body_html: '<p onclick="x()">ok</p><img src=x onerror=alert(1)><script>alert(1)</script>' },
    });
    expect(r.statusCode).toBe(200);
    const html = r.json().step.body_html as string;
    expect(html).not.toMatch(/onerror|onclick|<script|<img/i);
    expect(html).toContain('<p>ok</p>');
  });
});

// ---------- C9: capture upload extension ----------
describe('C9 capture upload extension allowlist', () => {
  it('non-image filename extension is stored as .png', async () => {
    const ctx = await setup();
    const cap = captureToken(ctx);
    const sess = await ctx.app.inject({
      method: 'POST', url: '/api/capture/sessions', headers: auth(cap),
      payload: { workspaceId: ctx.wid, title: 'Cap' },
    });
    expect(sess.statusCode).toBe(201);
    const sid = sess.json().session.id as string;
    const boundary = '----c9';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="event"\r\n\r\n{}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evil.html"\r\nContent-Type: text/html\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await ctx.app.inject({
      method: 'POST', url: `/api/capture/sessions/${sid}/steps`,
      headers: { ...auth(cap), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(up.statusCode).toBe(201);
    const img = ctx.db.prepare('SELECT path FROM images ORDER BY created_at DESC LIMIT 1').get() as { path: string };
    expect(img.path.endsWith('.png')).toBe(true);
  });
});

// ---------- C10: image access ----------
describe('C10 image authorization', () => {
  it('unattached images session-only; attached need guide view; pending originals edit-only', async () => {
    const ctx = await setup();
    const g = await makeGuide(ctx);
    const step = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'S' } })
    ).json().step as Step;

    // unattached image (orphan upload, no stepId)
    const boundary = '----c10';
    const mkUpload = (stepId?: string) => {
      const fields = stepId
        ? `--${boundary}\r\nContent-Disposition: form-data; name="stepId"\r\n\r\n${stepId}\r\n`
        : '';
      return Buffer.concat([
        Buffer.from(`--${boundary}\r\n${fields}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="o.png"\r\nContent-Type: image/png\r\n\r\n`),
        PNG,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
    };
    const orphanUp = await ctx.app.inject({
      method: 'POST', url: '/api/images',
      headers: { ...auth(ctx.token), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: mkUpload(),
    });
    const orphanId = orphanUp.json().image.id as string;
    const cap = captureToken(ctx);
    // capture token cannot read unattached image
    expect((await ctx.app.inject({ url: `/api/images/${orphanId}`, headers: auth(cap) })).statusCode).toBe(403);
    // session can
    expect((await ctx.app.inject({ url: `/api/images/${orphanId}`, headers: auth(ctx.token) })).statusCode).toBe(200);

    // attached image: viewer with no guide access gets 403
    const lone = createUser(ctx.db, { email: 'lone2@test.dev', name: 'l', passwordHash: hashPassword('password123'), orgRole: 'member' as never });
    const loneTok = createSession(ctx.db, lone.id);
    const attUp = await ctx.app.inject({
      method: 'POST', url: '/api/images',
      headers: { ...auth(ctx.token), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: mkUpload(step.id),
    });
    const attId = attUp.json().image.id as string;
    expect((await ctx.app.inject({ url: `/api/images/${attId}`, headers: auth(loneTok) })).statusCode).toBe(403);
    // editor member of workspace can read
    const ed = await addUser(ctx, 'ed3@test.dev', 'editor');
    expect((await ctx.app.inject({ url: `/api/images/${attId}`, headers: auth(ed.token) })).statusCode).toBe(200);

    // pending PII original: viewer gets 403 even with guide view access
    ctx.db.prepare("UPDATE steps SET pii_status='pending' WHERE id=?").run(step.id);
    const viewer = await addUser(ctx, 'vw@test.dev', 'viewer');
    const v = await ctx.app.inject({ url: `/api/images/${attId}`, headers: auth(viewer.token) });
    expect(v.statusCode).toBe(403);
    // editor still fine
    expect((await ctx.app.inject({ url: `/api/images/${attId}`, headers: auth(ed.token) })).statusCode).toBe(200);
  });
});

// ---------- C11: public page omits pending-PII image ----------
describe('C11 pending-PII images hidden publicly', () => {
  it('published guide with pending step serves no image', async () => {
    const ctx = await setup();
    const g = await makeGuide(ctx);
    const s1 = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'Clean' } })
    ).json().step as Step;
    // attach image to s1, keep pii clean
    const boundary = '----c11';
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="stepId"\r\n\r\n${s1.id}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    await ctx.app.inject({ method: 'POST', url: '/api/images', headers: { ...auth(ctx.token), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    ctx.db.prepare("UPDATE steps SET pii_status='clean' WHERE id=?").run(s1.id);

    // publish
    const vis = await ctx.app.inject({
      method: 'PATCH', url: `/api/guides/${g.id}/visibility`, headers: auth(ctx.token),
      payload: { visibility: 'public' },
    });
    expect(vis.statusCode).toBe(200);
    const shareToken = vis.json().guide.share_token as string;

    // now add a step with pending PII + image (post-publish scan lag)
    const s2 = (
      await ctx.app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(ctx.token), payload: { title: 'Pending' } })
    ).json().step as Step;
    const payload2 = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="stepId"\r\n\r\n${s2.id}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\nContent-Type: image/png\r\n\r\n`),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    await ctx.app.inject({ method: 'POST', url: '/api/images', headers: { ...auth(ctx.token), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: payload2 });
    ctx.db.prepare("UPDATE steps SET pii_status='pending' WHERE id=?").run(s2.id);

    const page = await ctx.app.inject({ url: `/s/${shareToken}` });
    expect(page.statusCode).toBe(200);
    // the pending step's image URL must not appear; the clean step's may
    const html = page.body;
    const pendingImg = ctx.db.prepare('SELECT image_id FROM steps WHERE id=?').get(s2.id) as { image_id: string };
    expect(html).not.toContain(`/s/${shareToken}/img/${s2.id}`);
    void pendingImg;
    // direct img route 404s for the pending step
    const imgRes = await ctx.app.inject({ url: `/s/${shareToken}/img/${s2.id}` });
    expect(imgRes.statusCode).toBe(404);
    // clean step still serves
    const imgOk = await ctx.app.inject({ url: `/s/${shareToken}/img/${s1.id}` });
    expect(imgOk.statusCode).toBe(200);
  });
});
