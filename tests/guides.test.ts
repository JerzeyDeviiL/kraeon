import { describe, expect, it } from 'vitest';
import type { Guide } from '../src/shared/types.js';
import { auth, doSetup, makeApp } from './helpers.js';

async function wsId(app: Parameters<typeof doSetup>[0], token: string): Promise<string> {
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  return me.json().workspaces[0].id as string;
}

describe('guides', () => {
  it('CRUD: create, list/search/filter, rename, publish bumps revision, duplicate, delete', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const wid = await wsId(app, token);

    const created = await app.inject({
      method: 'POST',
      url: '/api/guides',
      headers: auth(token),
      payload: { workspaceId: wid, title: 'Deploy the app' },
    });
    expect(created.statusCode).toBe(201);
    const guide = created.json().guide as Guide;

    // list + search
    const list = await app.inject({
      url: `/api/guides?workspace_id=${wid}&q=deploy`,
      headers: auth(token),
    });
    expect(list.json().guides).toHaveLength(1);
    const miss = await app.inject({
      url: `/api/guides?workspace_id=${wid}&q=nomatch`,
      headers: auth(token),
    });
    expect(miss.json().guides).toHaveLength(0);

    // rename + description
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/guides/${guide.id}`,
      headers: auth(token),
      payload: { title: 'Deploy v2', description: 'How to deploy' },
    });
    expect(patched.json().guide.title).toBe('Deploy v2');
    expect(patched.json().guide.revision).toBe(1);

    // publish increments revision
    const pub = await app.inject({
      method: 'PATCH',
      url: `/api/guides/${guide.id}`,
      headers: auth(token),
      payload: { status: 'published' },
    });
    expect(pub.json().guide.status).toBe('published');
    expect(pub.json().guide.revision).toBe(2);

    // status filter
    const pubOnly = await app.inject({
      url: `/api/guides?workspace_id=${wid}&status=published`,
      headers: auth(token),
    });
    expect(pubOnly.json().guides).toHaveLength(1);
    const draftOnly = await app.inject({
      url: `/api/guides?workspace_id=${wid}&status=draft`,
      headers: auth(token),
    });
    expect(draftOnly.json().guides).toHaveLength(0);

    // duplicate
    const dup = await app.inject({
      method: 'POST',
      url: `/api/guides/${guide.id}/duplicate`,
      headers: auth(token),
    });
    expect(dup.statusCode).toBe(201);
    expect(dup.json().guide.title).toContain('(copy)');

    // delete
    const del = await app.inject({
      method: 'DELETE',
      url: `/api/guides/${guide.id}`,
      headers: auth(token),
    });
    expect(del.statusCode).toBe(200);
    const gone = await app.inject({ url: `/api/guides/${guide.id}`, headers: auth(token) });
    expect(gone.statusCode).toBe(404);
  });
});
