import { describe, expect, it } from 'vitest';
import { auth, doSetup, makeApp } from './helpers.js';

describe('setup + auth', () => {
  it('reports needsSetup, creates owner + workspace, then logs in/out', async () => {
    const { app } = await makeApp();

    expect((await app.inject({ url: '/api/setup' })).json().needsSetup).toBe(true);

    const token = await doSetup(app);
    expect(token).toBeTruthy();
    expect((await app.inject({ url: '/api/setup' })).json().needsSetup).toBe(false);

    // setup twice is rejected
    const again = await app.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { name: 'X', email: 'x@x.dev', password: 'password123' },
    });
    expect(again.statusCode).toBe(409);

    // /api/me
    const me = await app.inject({ url: '/api/me', headers: auth(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.org_role).toBe('owner');
    expect(me.json().workspaces).toHaveLength(1);

    // wrong password
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@test.dev', password: 'wrong' },
    });
    expect(bad.statusCode).toBe(401);

    // correct login
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'owner@test.dev', password: 'password123' },
    });
    expect(ok.statusCode).toBe(200);

    // logout kills the session
    const t2 = ok.json().token as string;
    await app.inject({ method: 'POST', url: '/api/auth/logout', headers: auth(t2) });
    const after = await app.inject({ url: '/api/me', headers: auth(t2) });
    expect(after.statusCode).toBe(401);
  });
});
