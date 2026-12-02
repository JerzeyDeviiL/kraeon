import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Guide, Image, Step } from '../src/shared/types.js';
import { getImage } from '../src/main/db/repo/images.js';
import { auth, doSetup, makeApp } from './helpers.js';

// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('images', () => {
  it('uploads multipart to dataDir/images, attaches to step, serves authenticated, removes', async () => {
    const { app, db, dataDir } = await makeApp();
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
    const step = (
      await app.inject({
        method: 'POST',
        url: `/api/guides/${g.id}/steps`,
        headers: auth(token),
        payload: { title: 'S' },
      })
    ).json().step as Step;

    // multipart upload with stepId
    const boundary = '----vitestboundary';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="stepId"\r\n\r\n${step.id}\r\n` +
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shot.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      PNG,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await app.inject({
      method: 'POST',
      url: '/api/images',
      headers: { ...auth(token), 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(up.statusCode).toBe(201);
    const img = up.json().image as Image;
    expect(existsSync(join(dataDir, img.path))).toBe(true);

    // step now references the image
    const steps = (
      await app.inject({ url: `/api/guides/${g.id}/steps`, headers: auth(token) })
    ).json().steps as Step[];
    expect(steps[0].image_id).toBe(img.id);

    // unauthenticated fetch rejected; authed fetch returns bytes
    const noAuth = await app.inject({ url: `/api/images/${img.id}` });
    expect(noAuth.statusCode).toBe(401);
    const got = await app.inject({ url: `/api/images/${img.id}`, headers: auth(token) });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    // ?token= path used by <img> tags
    const viaQuery = await app.inject({ url: `/api/images/${img.id}?token=${token}` });
    expect(viaQuery.statusCode).toBe(200);

    // remove from step
    const rm = await app.inject({
      method: 'DELETE',
      url: `/api/steps/${step.id}/image`,
      headers: auth(token),
    });
    expect(rm.json().step.image_id).toBeNull();
    expect(getImage(db, img.id)).not.toBeNull(); // row kept for lineage
  });
});
