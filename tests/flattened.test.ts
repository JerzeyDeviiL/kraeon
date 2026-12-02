import { describe, expect, it } from 'vitest';
import type { Guide, Image, Step } from '../src/shared/types.js';
import { createUser } from '../src/main/db/repo/users.js';
import { createSession } from '../src/main/db/repo/sessions.js';
import { hashPassword } from '../src/main/security.js';
import { addMember } from '../src/main/db/repo/workspaces.js';
import { auth, doSetup, makeApp } from './helpers.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function uploadMultipart(
  app: Awaited<ReturnType<typeof makeApp>>['app'],
  token: string,
  fields: Record<string, string>,
  filename: string,
) {
  const boundary = '----vitestboundary';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return app.inject({
    method: 'POST',
    url: '/api/images',
    headers: { ...auth(token), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(parts),
  });
}

describe('flattened image variant', () => {
  it('viewers get the flattened variant and cannot fetch the original; editors can', async () => {
    const { app, db } = await makeApp();
    const token = await doSetup(app);
    const me = await app.inject({ url: '/api/me', headers: auth(token) });
    const wid = me.json().workspaces[0].id as string;

    // viewer user in the same workspace
    const viewer = createUser(db, {
      email: 'viewer@test.dev',
      name: 'V',
      passwordHash: hashPassword('password123'),
      orgRole: 'member',
    });
    addMember(db, wid, viewer.id, 'viewer');
    const vToken = createSession(db, viewer.id);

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

    const up = await uploadMultipart(app, token, { stepId: step.id }, 'shot.png');
    expect(up.statusCode).toBe(201);
    const original = up.json().image as Image;

    // create the flattened derived variant (what the editor uploads after blur/redact)
    const flat = await uploadMultipart(app, token, { originalImageId: original.id }, 'flat.png');
    expect(flat.statusCode).toBe(201);
    const flattened = flat.json().image as Image;
    expect(flattened.original_image_id).toBe(original.id);

    // editor can fetch the original
    const origEditor = await app.inject({
      url: `/api/images/${original.id}`,
      headers: auth(token),
    });
    expect(origEditor.statusCode).toBe(200);

    // viewer cannot fetch the original but gets the flattened variant
    const origViewer = await app.inject({
      url: `/api/images/${original.id}`,
      headers: auth(vToken),
    });
    expect(origViewer.statusCode).toBe(403);
    const flatViewer = await app.inject({
      url: `/api/images/${original.id}?variant=flattened`,
      headers: auth(vToken),
    });
    expect(flatViewer.statusCode).toBe(200);

    // viewer may not upload a derived variant either
    const flatByViewer = await uploadMultipart(app, vToken, { originalImageId: original.id }, 'x.png');
    expect(flatByViewer.statusCode).toBe(403);
  });
});
