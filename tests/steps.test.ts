import { describe, expect, it } from 'vitest';
import type { Guide, Step } from '../src/shared/types.js';
import { auth, doSetup, makeApp } from './helpers.js';

describe('steps', () => {
  it('add/insert/edit(bumps revision)/reorder/delete', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(token) });
    const wid = me.json().workspaces[0].id as string;
    const g = (
      await app.inject({
        method: 'POST',
        url: '/api/guides',
        headers: auth(token),
        payload: { workspaceId: wid, title: 'G' },
      })
    ).json().guide as Guide;

    const mk = async (title: string) =>
      (
        await app.inject({
          method: 'POST',
          url: `/api/guides/${g.id}/steps`,
          headers: auth(token),
          payload: { title },
        })
      ).json().step as Step;

    const a = await mk('A');
    const b = await mk('B');
    // insert between A and B
    const mid = (
      await app.inject({
        method: 'POST',
        url: `/api/guides/${g.id}/steps`,
        headers: auth(token),
        payload: { title: 'M', index: 1 },
      })
    ).json().step as Step;
    expect(mid.position).toBe(1);

    let steps = (
      await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(token) })
    ).json().steps as Step[];
    expect(steps.map((s) => s.title)).toEqual(['A', 'M', 'B']);

    // edits during the initial draft do NOT bump revision (one bump max per
    // guide revision; steps start with revised_in_guide_rev = current rev)
    expect(a.revision).toBe(1);
    const edited = (
      await app.inject({
        method: 'PATCH',
        url: `/api/steps/${a.id}`,
        headers: auth(token),
        payload: { title: 'A2', body_html: '<p>hi</p>' },
      })
    ).json().step as Step;
    expect(edited.revision).toBe(1);

    // after publish (guide rev -> 2), first edit bumps; second edit does not
    await app.inject({
      method: 'PATCH',
      url: `/api/guides/${g.id}`,
      headers: auth(token),
      payload: { status: 'published' },
    });
    const rev2 = (
      await app.inject({
        method: 'PATCH',
        url: `/api/steps/${a.id}`,
        headers: auth(token),
        payload: { title: 'A3' },
      })
    ).json().step as Step;
    expect(rev2.revision).toBe(2);
    const again = (
      await app.inject({
        method: 'PATCH',
        url: `/api/steps/${a.id}`,
        headers: auth(token),
        payload: { title: 'A4' },
      })
    ).json().step as Step;
    expect(again.revision).toBe(2);

    // reorder
    const reordered = (
      await app.inject({
        method: 'PUT',
        url: `/api/guides/${g.id}/steps/order`,
        headers: auth(token),
        payload: { ids: [b.id, a.id, mid.id] },
      })
    ).json().steps as Step[];
    expect(reordered.map((s) => s.title)).toEqual(['B', 'A4', 'M']);
    expect(reordered.map((s) => s.position)).toEqual([0, 1, 2]);

    // delete closes the gap
    await app.inject({ method: 'DELETE', url: `/api/steps/${a.id}`, headers: auth(token) });
    steps = (
      await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(token) })
    ).json().steps as Step[];
    expect(steps.map((s) => s.title)).toEqual(['B', 'M']);
    expect(steps[1].position).toBe(1);
  });
});
