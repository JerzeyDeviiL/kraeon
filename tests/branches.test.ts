import { describe, expect, it } from 'vitest';
import { auth, doSetup, makeApp } from './helpers.js';

async function setup() {
  const { app, db } = await makeApp();
  const token = await doSetup(app);
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  const wid = me.json().workspaces[0].id as string;
  const g = (
    await app.inject({
      method: 'POST',
      url: '/api/guides',
      headers: auth(token),
      payload: { workspaceId: wid, title: 'Branched' },
    })
  ).json().guide;
  return { app, db, token, wid, guideId: g.id as string };
}

const post = (app: any, token: string, url: string, payload: object) =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

describe('branches', () => {
  it('creates branches on a decision step with letter keys', async () => {
    const { app, token, guideId } = await setup();
    const dec = (
      await post(app, token, `/api/guides/${guideId}/steps`, { kind: 'decision', title: 'Which role?' })
    ).json().step;
    const a = (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Admin' })).json().branch;
    const b = (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Viewer' })).json().branch;
    expect(a.branch_key).toBe('A');
    expect(b.branch_key).toBe('B');
    expect(a.ends_with).toBe('rejoin');
  });

  it('rejects branches on non-decision steps', async () => {
    const { app, token, guideId } = await setup();
    const s = (await post(app, token, `/api/guides/${guideId}/steps`, {})).json().step;
    const res = await post(app, token, `/api/steps/${s.id}/branches`, { label: 'X' });
    expect(res.statusCode).toBe(400);
  });

  it('adds/orders steps inside a branch independently of the main path', async () => {
    const { app, token, guideId } = await setup();
    const m1 = (await post(app, token, `/api/guides/${guideId}/steps`, { title: 'Main 1' })).json().step;
    const dec = (await post(app, token, `/api/guides/${guideId}/steps`, { kind: 'decision' })).json().step;
    const m2 = (await post(app, token, `/api/guides/${guideId}/steps`, { title: 'Main 2' })).json().step;
    (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Admin' }));
    (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Viewer' }));

    const a1 = (
      await post(app, token, `/api/guides/${guideId}/steps`, {
        title: 'A1', parentStepId: dec.id, branchKey: 'A',
      })
    ).json().step;
    const a2 = (
      await post(app, token, `/api/guides/${guideId}/steps`, {
        title: 'A2', parentStepId: dec.id, branchKey: 'A',
      })
    ).json().step;
    const b1 = (
      await post(app, token, `/api/guides/${guideId}/steps`, {
        title: 'B1', parentStepId: dec.id, branchKey: 'B',
      })
    ).json().step;

    expect(a1.parent_step_id).toBe(dec.id);
    expect(a1.branch_key).toBe('A');
    expect(a2.position).toBe(1); // positions scoped per branch
    expect(b1.position).toBe(0);
    expect(m2.position).toBe(2); // main path unaffected

    // reorder within branch A
    const re = await app.inject({
      method: 'PUT',
      url: `/api/guides/${guideId}/steps/order`,
      headers: auth(token),
      payload: { ids: [a2.id, a1.id] },
    });
    expect(re.statusCode).toBe(200);
    const list = (
      await app.inject({ url: `/api/guides/${guideId}/steps`, headers: auth(token) })
    ).json();
    const aSteps = list.steps
      .filter((s: any) => s.parent_step_id === dec.id && s.branch_key === 'A')
      .sort((x: any, y: any) => x.position - y.position);
    expect(aSteps.map((s: any) => s.title)).toEqual(['A2', 'A1']);
    expect(list.branches.length).toBe(2);
    void m1;
  });

  it('rejects branch steps with an invalid branch/parent combo', async () => {
    const { app, token, guideId } = await setup();
    const dec = (await post(app, token, `/api/guides/${guideId}/steps`, { kind: 'decision' })).json().step;
    const res = await post(app, token, `/api/guides/${guideId}/steps`, {
      title: 'X', parentStepId: dec.id, branchKey: 'Z',
    });
    expect(res.statusCode).toBe(400);
    const res2 = await post(app, token, `/api/guides/${guideId}/steps`, {
      title: 'Y', parentStepId: dec.id,
    });
    expect(res2.statusCode).toBe(400);
  });

  it('renames, reorders, sets end behavior, deletes branches', async () => {
    const { app, token, guideId } = await setup();
    const dec = (await post(app, token, `/api/guides/${guideId}/steps`, { kind: 'decision' })).json().step;
    const a = (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Admin' })).json().branch;
    const b = (await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Viewer' })).json().branch;

    const patched = (
      await app.inject({
        method: 'PATCH', url: `/api/branches/${a.id}`, headers: auth(token),
        payload: { label: 'If admin', endsWith: 'end' },
      })
    ).json().branch;
    expect(patched.label).toBe('If admin');
    expect(patched.ends_with).toBe('end');

    const re = await app.inject({
      method: 'PUT', url: `/api/steps/${dec.id}/branches/order`, headers: auth(token),
      payload: { ids: [b.id, a.id] },
    });
    expect(re.json().branches.map((x: any) => x.branch_key)).toEqual(['B', 'A']);

    // delete branch B — its steps go with it
    await post(app, token, `/api/guides/${guideId}/steps`, {
      title: 'B1', parentStepId: dec.id, branchKey: 'B',
    });
    const del = await app.inject({ method: 'DELETE', url: `/api/branches/${b.id}`, headers: auth(token) });
    expect(del.statusCode).toBe(200);
    const list = (
      await app.inject({ url: `/api/guides/${guideId}/steps`, headers: auth(token) })
    ).json();
    expect(list.branches.map((x: any) => x.branch_key)).toEqual(['A']);
    expect(list.steps.filter((s: any) => s.branch_key === 'B').length).toBe(0);
    // positions of remaining branches compacted
    expect(list.branches[0].position).toBe(0);
  });

  it('deleting the decision step removes branches and their steps', async () => {
    const { app, token, guideId } = await setup();
    const dec = (await post(app, token, `/api/guides/${guideId}/steps`, { kind: 'decision' })).json().step;
    await post(app, token, `/api/steps/${dec.id}/branches`, { label: 'Admin' });
    await post(app, token, `/api/guides/${guideId}/steps`, {
      title: 'A1', parentStepId: dec.id, branchKey: 'A',
    });
    const del = await app.inject({ method: 'DELETE', url: `/api/steps/${dec.id}`, headers: auth(token) });
    expect(del.statusCode).toBe(200);
    const list = (
      await app.inject({ url: `/api/guides/${guideId}/steps`, headers: auth(token) })
    ).json();
    expect(list.branches.length).toBe(0);
    expect(list.steps.length).toBe(0);
  });
});
