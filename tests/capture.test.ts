import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CaptureSession, Guide, Step } from '../src/shared/types.js';
import { auth, doSetup, makeApp } from './helpers.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function stepPayload(sessionId: string, event: object) {
  const boundary = '----captest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="event"\r\n\r\n${JSON.stringify(event)}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="s.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { boundary, payload };
}

const clickEvent = {
  type: 'click',
  x: 0.5,
  y: 0.5,
  vw: 1,
  vh: 1,
  dpr: 1,
  label: 'Save',
  role: 'button',
  selector: '#save',
  url: 'https://app.local',
  ts: new Date().toISOString(),
};

async function setup() {
  const { app, db, dataDir } = await makeApp();
  const token = await doSetup(app);
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  const wid = me.json().workspaces[0].id as string;
  return { app, db, dataDir, token, wid };
}

async function pairToken(app: FastifyInstance, token: string): Promise<string> {
  const code = (
    await app.inject({ method: 'POST', url: '/api/capture/pairing-code', headers: auth(token) })
  ).json().code as string;
  const res = await app.inject({
    method: 'POST',
    url: '/api/capture/pair',
    payload: { code, name: 'Test ext' },
  });
  expect(res.statusCode).toBe(200);
  return res.json().token as string;
}

describe('capture pairing', () => {
  it('issues a code, pairs to a token, listable + revocable; single use', async () => {
    const { app, token } = await setup();
    const cap = await pairToken(app, token);

    // token authenticates as the user
    const me = await app.inject({ url: '/api/me', headers: auth(cap) });
    expect(me.statusCode).toBe(200);

    // listed
    const list = await app.inject({ url: '/api/capture/tokens', headers: auth(token) });
    expect(list.json().tokens).toHaveLength(1);
    const tid = list.json().tokens[0].id;

    // revoke -> token dies
    await app.inject({
      method: 'DELETE',
      url: `/api/capture/tokens/${tid}`,
      headers: auth(token),
    });
    const dead = await app.inject({ url: '/api/me', headers: auth(cap) });
    expect(dead.statusCode).toBe(401);
  });

  it('codes are single-use and 6-digit validated', async () => {
    const { app, token } = await setup();
    const code = (
      await app.inject({ method: 'POST', url: '/api/capture/pairing-code', headers: auth(token) })
    ).json().code as string;
    expect(code).toMatch(/^\d{6}$/);

    const first = await app.inject({ method: 'POST', url: '/api/capture/pair', payload: { code } });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({ method: 'POST', url: '/api/capture/pair', payload: { code } });
    expect(second.statusCode).toBe(401);

    const bad = await app.inject({
      method: 'POST',
      url: '/api/capture/pair',
      payload: { code: 'nope' },
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('capture sessions + steps', () => {
  it('create (new guide), post steps (session token), pause rejects, finish', async () => {
    const { app, token, wid } = await setup();
    const cap = await pairToken(app, token);

    const res = await app.inject({
      method: 'POST',
      url: '/api/capture/sessions',
      headers: auth(cap),
      payload: { workspaceId: wid, title: 'Captured guide', source: 'browser' },
    });
    expect(res.statusCode).toBe(201);
    const session = res.json().session as CaptureSession;
    expect(res.json().guide.title).toBe('Captured guide');

    const sp = stepPayload(session.id, clickEvent);
    const step = await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/steps`,
      headers: { ...auth(cap), 'content-type': `multipart/form-data; boundary=${sp.boundary}` },
      payload: sp.payload,
    });
    expect(step.statusCode).toBe(201);
    const s = step.json().step as Step;
    expect(s.title).toBe('Click button "Save"');
    expect(s.image_id).toBeTruthy();
    const click = JSON.parse(s.click_json!);
    expect(click.x).toBe(0.5);
    expect(click.dpr).toBe(1);

    // pause rejects steps
    await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/pause`,
      headers: auth(cap),
    });
    const rejected = await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/steps`,
      headers: { ...auth(cap), 'content-type': `multipart/form-data; boundary=${sp.boundary}` },
      payload: sp.payload,
    });
    expect(rejected.statusCode).toBe(409);

    // resume + finish
    await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/resume`,
      headers: auth(cap),
    });
    const fin = await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/finish`,
      headers: auth(cap),
    });
    expect(fin.json().session.state).toBe('finished');
  });

  it('inserts into an existing guide after an anchor step; restart deletes session steps', async () => {
    const { app, token, wid } = await setup();
    const g = (
      await app.inject({
        method: 'POST',
        url: '/api/guides',
        headers: auth(token),
        payload: { workspaceId: wid, title: 'Existing' },
      })
    ).json().guide as Guide;
    const sA = (
      await app.inject({
        method: 'POST',
        url: `/api/guides/${g.id}/steps`,
        headers: auth(token),
        payload: { title: 'A' },
      })
    ).json().step as Step;
    await app.inject({
      method: 'POST',
      url: `/api/guides/${g.id}/steps`,
      headers: auth(token),
      payload: { title: 'Z' },
    });

    const session = (
      await app.inject({
        method: 'POST',
        url: '/api/capture/sessions',
        headers: auth(token),
        payload: { workspaceId: wid, guideId: g.id, insertAfterStepId: sA.id, source: 'browser' },
      })
    ).json().session as CaptureSession;

    for (const label of ['One', 'Two']) {
      const sp = stepPayload(session.id, { ...clickEvent, label });
      await app.inject({
        method: 'POST',
        url: `/api/capture/sessions/${session.id}/steps`,
        headers: { ...auth(token), 'content-type': `multipart/form-data; boundary=${sp.boundary}` },
        payload: sp.payload,
      });
    }
    let steps = (
      await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(token) })
    ).json().steps as Step[];
    expect(steps.map((s) => s.title)).toEqual([
      'A',
      'Click button "One"',
      'Click button "Two"',
      'Z',
    ]);

    // restart removes the session's steps and keeps the session + guide
    const rs = await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/restart`,
      headers: auth(token),
    });
    expect(rs.statusCode).toBe(200);
    steps = (
      await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(token) })
    ).json().steps as Step[];
    expect(steps.map((s) => s.title)).toEqual(['A', 'Z']);
  });

  it('discard removes steps and the session-created guide', async () => {
    const { app, token, wid } = await setup();
    const session = (
      await app.inject({
        method: 'POST',
        url: '/api/capture/sessions',
        headers: auth(token),
        payload: { workspaceId: wid, title: 'Throwaway', source: 'browser' },
      })
    ).json().session as CaptureSession;
    const sp = stepPayload(session.id, clickEvent);
    await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/steps`,
      headers: { ...auth(token), 'content-type': `multipart/form-data; boundary=${sp.boundary}` },
      payload: sp.payload,
    });
    const d = await app.inject({
      method: 'POST',
      url: `/api/capture/sessions/${session.id}/discard`,
      headers: auth(token),
    });
    expect(d.statusCode).toBe(200);
    const gone = await app.inject({ url: `/api/guides/${session.guide_id}`, headers: auth(token) });
    expect(gone.statusCode).toBe(404);
    const sGone = await app.inject({
      url: `/api/capture/sessions/${session.id}`,
      headers: auth(token),
    });
    expect(sGone.statusCode).toBe(404);
  });
});
