import { describe, expect, it } from 'vitest';
import type { Guide, User } from '../src/shared/types.js';
import { createUser } from '../src/main/db/repo/users.js';
import { createSession } from '../src/main/db/repo/sessions.js';
import { addMember } from '../src/main/db/repo/workspaces.js';
import { hashPassword } from '../src/main/security.js';
import { auth, doSetup, makeApp } from './helpers.js';

describe('role enforcement', () => {
  it('viewer can read but cannot create/edit/delete guides or steps', async () => {
    const { app, db } = await makeApp();
    const ownerToken = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(ownerToken) });
    const wid = me.json().workspaces[0].id as string;

    // second user, added as viewer
    const viewer = createUser(db, {
      email: 'viewer@test.dev',
      name: 'Vie',
      passwordHash: hashPassword('password123'),
      orgRole: 'member',
    }) as User;
    addMember(db, wid, viewer.id, 'viewer');
    const vToken = createSession(db, viewer.id);

    // owner makes a guide + step
    const g = (
      await app.inject({
        method: 'POST',
        url: '/api/guides',
        headers: auth(ownerToken),
        payload: { workspaceId: wid, title: 'SOP' },
      })
    ).json().guide as Guide;
    const step = (
      await app.inject({
        method: 'POST',
        url: `/api/guides/${g.id}/steps`,
        headers: auth(ownerToken),
        payload: { kind: 'step', title: 'First' },
      })
    ).json().step;

    // viewer CAN read
    expect(
      (await app.inject({ url: `/api/guides?workspace_id=${wid}`, headers: auth(vToken) }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(vToken) })).statusCode,
    ).toBe(200);

    // viewer CANNOT write
    for (const attempt of [
      { method: 'POST', url: '/api/guides', payload: { workspaceId: wid, title: 'x' } },
      { method: 'PATCH', url: `/api/guides/${g.id}`, payload: { title: 'x' } },
      { method: 'DELETE', url: `/api/guides/${g.id}` },
      { method: 'POST', url: `/api/guides/${g.id}/steps`, payload: {} },
      { method: 'PATCH', url: `/api/steps/${step.id}`, payload: { title: 'x' } },
      { method: 'DELETE', url: `/api/steps/${step.id}` },
    ] as const) {
      const res = await app.inject({
        method: attempt.method,
        url: attempt.url,
        headers: auth(vToken),
        payload: 'payload' in attempt ? attempt.payload : undefined,
      });
      expect(res.statusCode, `${attempt.method} ${attempt.url}`).toBe(403);
    }

    // non-member cannot even read
    const stranger = createUser(db, {
      email: 'stranger@test.dev',
      name: 'S',
      passwordHash: hashPassword('password123'),
      orgRole: 'member',
    });
    const sToken = createSession(db, stranger.id);
    const res = await app.inject({ url: `/api/guides/${g.id}`, headers: auth(sToken) });
    expect(res.statusCode).toBe(403);
  });
});
