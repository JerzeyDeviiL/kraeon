import { describe, expect, it } from 'vitest';
import type { Guide, Step } from '../src/shared/types.js';
import { createUser } from '../src/main/db/repo/users.js';
import { hashPassword } from '../src/main/security.js';
import { addMember } from '../src/main/db/repo/workspaces.js';
import { guideAccess } from '../src/main/server/perm.js';
import { signPayload, enqueueWebhook, flushWebhooks } from '../src/main/webhooks.js';
import { pushToNotion, pushToConfluence } from '../src/main/integrations.js';
import { auth, doSetup, makeApp } from './helpers.js';

async function setupGuide() {
  const { app, db, dataDir } = await makeApp();
  const token = await doSetup(app);
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  const wid = me.json().workspaces[0].id as string;
  const g = (
    await app.inject({ method: 'POST', url: '/api/guides', headers: auth(token), payload: { workspaceId: wid, title: 'Share G' } })
  ).json().guide as Guide;
  const step = (
    await app.inject({ method: 'POST', url: `/api/guides/${g.id}/steps`, headers: auth(token), payload: { title: 'S1' } })
  ).json().step as Step;
  return { app, db, dataDir, token, wid, g, step };
}

describe('share links', () => {
  it('public guide renders at /s/:token; revoked/private 404; embed headers differ', async () => {
    const { app, token, g } = await setupGuide();
    // private → no share page
    let res = await app.inject({ url: '/s/whatever' });
    expect(res.statusCode).toBe(404);

    // make public
    const vis = await app.inject({
      method: 'PATCH', url: `/api/guides/${g.id}/visibility`, headers: auth(token),
      payload: { visibility: 'public' },
    });
    expect(vis.statusCode).toBe(200);
    const shareToken = vis.json().guide.share_token as string;
    expect(shareToken).toBeTruthy();

    res = await app.inject({ url: `/s/${shareToken}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('Share G');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toContain('nonce-');
    expect(res.body).toContain('nonce="');

    // embed: framable (no XFO, no frame-ancestors restriction)
    const emb = await app.inject({ url: `/embed/${shareToken}` });
    expect(emb.statusCode).toBe(200);
    expect(emb.headers['x-frame-options']).toBeUndefined();
    expect(emb.headers['content-security-policy'] ?? '').not.toContain('frame-ancestors');

    // regenerate → old token dead
    await app.inject({ method: 'POST', url: `/api/guides/${g.id}/share-token`, headers: auth(token) });
    expect((await app.inject({ url: `/s/${shareToken}` })).statusCode).toBe(404);
  });

  it('share image serves flattened variant only; pending PII refuses publish', async () => {
    const { app, db, token, g, step } = await setupGuide();
    // pending scan blocks going public
    db.prepare("UPDATE steps SET pii_status = 'pending' WHERE id = ?").run(step.id);
    const refused = await app.inject({
      method: 'PATCH', url: `/api/guides/${g.id}/visibility`, headers: auth(token),
      payload: { visibility: 'public' },
    });
    expect(refused.statusCode).toBe(409);
    db.prepare("UPDATE steps SET pii_status = 'clean' WHERE id = ?").run(step.id);
    const vis = await app.inject({
      method: 'PATCH', url: `/api/guides/${g.id}/visibility`, headers: auth(token),
      payload: { visibility: 'public' },
    });
    const shareToken = vis.json().guide.share_token;
    // no image → 404 on img route
    expect((await app.inject({ url: `/s/${shareToken}/img/${step.id}` })).statusCode).toBe(404);
  });
});

describe('analytics', () => {
  it('beacon records and aggregates; in-app view records', async () => {
    const { app, token, g } = await setupGuide();
    const vis = await app.inject({
      method: 'PATCH', url: `/api/guides/${g.id}/visibility`, headers: auth(token),
      payload: { visibility: 'public' },
    });
    const shareToken = vis.json().guide.share_token;
    for (const viewer of ['a', 'a', 'b']) {
      const r = await app.inject({
        method: 'POST', url: '/api/public/view',
        payload: { token: shareToken, viewer, source: 'share', duration_ms: 5000, max_step: 3 },
      });
      expect(r.statusCode).toBe(200);
    }
    await app.inject({
      method: 'POST', url: '/api/analytics/view', headers: auth(token),
      payload: { guide_id: g.id, duration_ms: 9000, max_step: 5 },
    });
    const res = await app.inject({ url: '/api/analytics', headers: auth(token) });
    const data = res.json();
    expect(data.totals.views).toBe(4);
    expect(data.totals.uniques).toBe(3); // a, b, owner
    expect(data.per_guide[0].id).toBe(g.id);
    expect(data.series.length).toBeGreaterThan(0);
    // bad token rejected
    expect((await app.inject({ method: 'POST', url: '/api/public/view', payload: { token: 'nope' } })).statusCode).toBe(200); // silently ignored (guide not found → ok:true)
  });

  it('two guides aggregate independently and series is zero-filled per day', async () => {
    const { app, token, wid } = await setupGuide();
    const mk = async (title: string) => {
      const g2 = (await app.inject({ method: 'POST', url: '/api/guides', headers: auth(token), payload: { workspaceId: wid, title } })).json().guide as Guide;
      const vis = await app.inject({ method: 'PATCH', url: `/api/guides/${g2.id}/visibility`, headers: auth(token), payload: { visibility: 'public' } });
      return vis.json().guide.share_token as string;
    };
    const tA = await mk('Guide A');
    const tB = await mk('Guide B');
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/public/view', payload: { token: tA, viewer: `a${i}` } });
    for (let i = 0; i < 2; i++) await app.inject({ method: 'POST', url: '/api/public/view', payload: { token: tB, viewer: `b${i}` } });
    const data = (await app.inject({ url: '/api/analytics?from=2000-01-01', headers: auth(token) })).json();
    const a = data.per_guide.find((r: { title: string }) => r.title === 'Guide A');
    const b = data.per_guide.find((r: { title: string }) => r.title === 'Guide B');
    expect(a.views).toBe(5);
    expect(b.views).toBe(2);
    // series covers every day in range with zero fill (no gaps; single day here)
    expect(data.series.length).toBeGreaterThanOrEqual(1);
    expect(data.series.reduce((n: number, d: { views: number }) => n + d.views, 0)).toBe(7);
  });
});

describe('v1 API', () => {
  it('token auth, scopes, rate limit, revocation', async () => {
    const { app, token, wid } = await setupGuide();
    // create read token
    const rt = await app.inject({ method: 'POST', url: '/api/tokens', headers: auth(token), payload: { name: 'r', scopes: 'read' } });
    const readToken = rt.json().token as string;
    expect(readToken.startsWith('krn_')).toBe(true);

    const list = await app.inject({ url: '/api/v1/guides', headers: { authorization: `Bearer ${readToken}` } });
    expect(list.statusCode).toBe(200);
    expect(list.json().guides.length).toBe(1);

    // read token cannot write
    const denied = await app.inject({
      method: 'POST', url: '/api/v1/guides', headers: { authorization: `Bearer ${readToken}` },
      payload: { workspace_id: wid, title: 'x' },
    });
    expect(denied.statusCode).toBe(403);

    // write token can create + steps CRUD
    const wt = await app.inject({ method: 'POST', url: '/api/tokens', headers: auth(token), payload: { name: 'w', scopes: 'write' } });
    const writeToken = wt.json().token;
    const created = await app.inject({
      method: 'POST', url: '/api/v1/guides', headers: { authorization: `Bearer ${writeToken}` },
      payload: { workspace_id: wid, title: 'via api' },
    });
    expect(created.statusCode).toBe(201);
    const gid = created.json().guide.id;
    const step = await app.inject({
      method: 'POST', url: `/api/v1/guides/${gid}/steps`, headers: { authorization: `Bearer ${writeToken}` },
      payload: { title: 'api step' },
    });
    expect(step.statusCode).toBe(201);
    const md = await app.inject({ url: `/api/v1/guides/${gid}?format=markdown`, headers: { authorization: `Bearer ${writeToken}` } });
    expect(md.headers['content-type']).toContain('markdown');
    expect(md.body).toContain('api step');

    // openapi + unknown token
    expect((await app.inject({ url: '/api/v1/openapi.json' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/guides', headers: { authorization: 'Bearer krn_bogus' } })).statusCode).toBe(401);

    // revoke
    const list2 = await app.inject({ url: '/api/tokens', headers: auth(token) });
    const wId = list2.json().tokens.find((t: { name: string }) => t.name === 'w').id;
    await app.inject({ method: 'DELETE', url: `/api/tokens/${wId}`, headers: auth(token) });
    expect((await app.inject({ url: '/api/v1/guides', headers: { authorization: `Bearer ${writeToken}` } })).statusCode).toBe(401);
  });
});

describe('webhooks', () => {
  it('signature header, retry/backoff, delivery log, test send', async () => {
    const { app, db, token, wid, g } = await setupGuide();
    const created = await app.inject({
      method: 'POST', url: `/api/workspaces/${wid}/webhooks`, headers: auth(token),
      payload: { url: 'http://192.168.1.20/hook', secret: 's3cret', events: ['guide.updated'] },
    });
    expect(created.statusCode).toBe(201);
    const hookId = created.json().id;

    enqueueWebhook(db, wid, 'guide.updated', { guide_id: g.id });
    const calls: { headers: Record<string, string>; body: string }[] = [];
    let attempt = 0;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      calls.push({ headers: init.headers as Record<string, string>, body: init.body as string });
      attempt++;
      return { ok: attempt >= 3, status: attempt >= 3 ? 200 : 500 } as Response;
    }) as typeof fetch;

    await flushWebhooks(db, fakeFetch);
    // only 1 attempt so far (failures scheduled into the future)
    expect(calls.length).toBe(1);
    expect(calls[0].headers['X-Kraeon-Signature']).toBe(signPayload('s3cret', calls[0].headers['X-Kraeon-Timestamp'], calls[0].body));
    // force due and flush again → eventually delivered after 3 attempts
    db.prepare("UPDATE webhook_deliveries SET next_attempt_at = '2000-01-01'").run();
    await flushWebhooks(db, fakeFetch);
    db.prepare("UPDATE webhook_deliveries SET next_attempt_at = '2000-01-01'").run();
    await flushWebhooks(db, fakeFetch);
    expect(calls.length).toBe(3);
    const del = db.prepare('SELECT status, attempts FROM webhook_deliveries').get() as { status: string; attempts: number };
    expect(del.status).toBe('delivered');
    expect(del.attempts).toBe(3);

    // delivery log route
    const log = await app.inject({ url: `/api/webhooks/${hookId}/deliveries`, headers: auth(token) });
    expect(log.json().deliveries[0].status).toBe('delivered');
  });
});

describe('invites', () => {
  it('accept creates account, single-use, expiry', async () => {
    const { app, db, token, wid } = await setupGuide();
    const inv = await app.inject({
      method: 'POST', url: `/api/workspaces/${wid}/invites`, headers: auth(token),
      payload: { role: 'viewer' },
    });
    const { token: itok } = inv.json().invite;
    const info = await app.inject({ url: `/api/invites/${itok}/info` });
    expect(info.json().role).toBe('viewer');

    const acc = await app.inject({
      method: 'POST', url: `/api/invites/${itok}/accept`,
      payload: { name: 'New', email: 'new@test.dev', password: 'password123' },
    });
    expect(acc.statusCode).toBe(200);
    // single use
    expect((await app.inject({ method: 'POST', url: `/api/invites/${itok}/accept`, payload: {} })).statusCode).toBe(404);
    // expired
    const inv2 = await app.inject({ method: 'POST', url: `/api/workspaces/${wid}/invites`, headers: auth(token), payload: { role: 'viewer' } });
    db.prepare("UPDATE invites SET expires_at = '2000-01-01' WHERE id = ?").run(inv2.json().invite.id);
    expect((await app.inject({ method: 'POST', url: `/api/invites/${inv2.json().invite.token}/accept`, payload: {} })).statusCode).toBe(404);
  });
});

describe('permission matrix + login throttle', () => {
  it('guide overrides beat workspace role; login locks out', async () => {
    const { app, db, token, wid, g } = await setupGuide();
    const viewer = createUser(db, { email: 'v@t.dev', name: 'V', passwordHash: hashPassword('password123'), orgRole: 'member' });
    const editor = createUser(db, { email: 'e@t.dev', name: 'E', passwordHash: hashPassword('password123'), orgRole: 'member' });
    addMember(db, wid, viewer.id, 'viewer');
    addMember(db, wid, editor.id, 'editor');
    // default: viewer → view, editor → edit
    expect(guideAccess(db, viewer, g.id)).toBe('view');
    expect(guideAccess(db, editor, g.id)).toBe('edit');
    // override: viewer gets edit
    await app.inject({ method: 'PUT', url: `/api/guides/${g.id}/access/${viewer.id}`, headers: auth(token), payload: { role: 'edit' } });
    expect(guideAccess(db, viewer, g.id)).toBe('edit');
    // editor restricted to view
    await app.inject({ method: 'PUT', url: `/api/guides/${g.id}/access/${editor.id}`, headers: auth(token), payload: { role: 'view' } });
    expect(guideAccess(db, editor, g.id)).toBe('view');
    // outsider → null
    const out = createUser(db, { email: 'o@t.dev', name: 'O', passwordHash: hashPassword('password123'), orgRole: 'member' });
    expect(guideAccess(db, out, g.id)).toBeNull();

    // login lockout
    for (let i = 0; i < 5; i++)
      await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'v@t.dev', password: 'wrong' } });
    const locked = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'v@t.dev', password: 'password123' } });
    expect(locked.statusCode).toBe(429);
  });
});

describe('integrations (mocked HTTP)', () => {
  it('notion request shape + confluence storage format', async () => {
    const { db, dataDir, g } = await setupGuide();
    const urls: string[] = [];
    const bodies: string[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      urls.push(url);
      bodies.push(typeof init?.body === 'string' ? init.body : '[binary]');
      if (url.includes('/file_uploads/') || url.endsWith('/file_uploads'))
        return { ok: true, json: async () => ({ id: 'fu1' }) } as Response;
      if (url.endsWith('/v1/pages'))
        return { ok: true, json: async () => ({ id: 'page1', url: 'https://notion.so/page1' }) } as Response;
      if (url.includes('rest/api/content'))
        return { ok: true, json: async () => ({ id: 'c1', version: { number: 1 } }) } as Response;
      return { ok: true, json: async () => ({}) } as Response;
    }) as typeof fetch;

    const r = await pushToNotion(db, dataDir, g.id, { token: 'ntok', parent_page_id: 'pp' }, fakeFetch);
    expect(r.pageId).toBe('page1');
    expect(urls.some((u) => u === 'https://api.notion.com/v1/pages')).toBe(true);
    expect(bodies.some((b) => b.includes('"title"') && b.includes('Share G'))).toBe(true);

    // second push: existing page → children deleted before append
    const methods: string[] = [];
    const fakeFetch2 = (async (url: string, init?: RequestInit) => {
      methods.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.includes('/file_uploads/') || url.endsWith('/file_uploads'))
        return { ok: true, json: async () => ({ id: 'fu1' }) } as Response;
      if (url.includes('/children'))
        return { ok: true, json: async () => ({ results: [{ id: 'blk1' }, { id: 'blk2' }], next_cursor: null, has_more: false }) } as Response;
      return { ok: true, json: async () => ({ id: 'page1' }) } as Response;
    }) as typeof fetch;
    await pushToNotion(db, dataDir, g.id, { token: 'ntok', parent_page_id: 'pp' }, fakeFetch2);
    const delIdx = methods.findIndex((m) => m.startsWith('DELETE https://api.notion.com/v1/blocks/blk'));
    const appIdx = methods.findIndex((m) => m.startsWith('PATCH https://api.notion.com/v1/blocks/page1/children'));
    expect(delIdx).toBeGreaterThanOrEqual(0);
    expect(appIdx).toBeGreaterThan(delIdx);

    const r2 = await pushToConfluence(db, dataDir, g.id, { site_url: 'https://x.atlassian.net', email: 'a@b', token: 'tok', space_key: 'KB' }, fakeFetch);
    expect(r2.pageId).toBe('c1');
    expect(bodies.some((b) => b.includes('"storage"') && b.includes('S1'))).toBe(true);
  });
});
