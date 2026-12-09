import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CaptureSession, ClickData, Step } from '../src/shared/types.js';
import { highlightRect, highlightBadge } from '../src/shared/highlight.js';
import { fallbackTargetRect, plausibleTargetRect } from '../src/shared/targetRect.js';
import { parseTargetResponse, targetRectAt } from '../src/main/capture/uiTarget.js';
import { auth, doSetup, makeApp } from './helpers.js';
import { encodePng } from './helpers/png.js';

// real 480x270 image so zoom math has real dimensions to work with
const PNG = encodePng({
  width: 480, height: 270,
  data: new Uint8ClampedArray(480 * 270 * 4).fill(200),
});

// 1920x1080 viewport click at center; target rect 120x40 viewport px around it
const baseClick: ClickData = {
  x: 960, y: 540, w: 120, h: 40, vw: 1920, vh: 1080, dpr: 1,
  rx: 900, ry: 520, rectSource: 'uia',
};

describe('highlightRect projection', () => {
  it('unzoomed: viewport fractions map onto the full image', () => {
    const hl = highlightRect(baseClick, 1920, 1080, null)!;
    expect(hl.x).toBeCloseTo(900 / 1920, 6);
    expect(hl.y).toBeCloseTo(520 / 1080, 6);
    expect(hl.w).toBeCloseTo(120 / 1920, 6);
    expect(hl.h).toBeCloseTo(40 / 1080, 6);
  });

  it('zoomed: rect re-projects into the crop view', () => {
    // crop = left half of the image
    const hl = highlightRect(baseClick, 1920, 1080, { x: 0, y: 0, w: 960, h: 1080 })!;
    expect(hl.x).toBeCloseTo(900 / 960, 6);
    expect(hl.w).toBeCloseTo(120 / 960, 6);
  });

  it('dpr-independent: same fractions at any image scale', () => {
    const a = highlightRect(baseClick, 1920, 1080, null)!;
    const b = highlightRect(baseClick, 2560, 1440, null)!;
    expect(a.x).toBeCloseTo(b.x, 6);
    expect(a.w).toBeCloseTo(b.w, 6);
  });

  it('returns null without rx/ry (old steps keep the point marker)', () => {
    const { rx: _r, ry: _y, ...old } = baseClick;
    expect(highlightRect(old as ClickData, 1920, 1080, null)).toBeNull();
  });

  it('returns null when highlight is toggled off', () => {
    expect(highlightRect({ ...baseClick, highlight: false }, 1920, 1080, null)).toBeNull();
  });
});

describe('highlightBadge', () => {
  it('top-left corner by default', () => {
    expect(highlightBadge({ x: 0.4, y: 0.4, w: 0.1, h: 0.05 }).corner).toBe('tl');
  });
  it('flips to bottom-right near the top/left edge', () => {
    const b = highlightBadge({ x: 0.01, y: 0.5, w: 0.1, h: 0.05 });
    expect(b.corner).toBe('br');
    expect(b.x).toBeCloseTo(0.11, 6);
  });
});

describe('targetRect helpers', () => {
  it('fallback box is a 48px square centered on the click', () => {
    const r = fallbackTargetRect(960, 540, 1920, 1080);
    expect(r).toEqual({ x: 936, y: 516, w: 48, h: 48 });
  });
  it('fallback clamps at screen edges', () => {
    expect(fallbackTargetRect(2, 3, 1920, 1080)).toMatchObject({ x: 0, y: 0 });
    const r = fallbackTargetRect(1919, 1079, 1920, 1080);
    expect(r.x + r.w).toBe(1920);
    expect(r.y + r.h).toBe(1080);
  });
  it('plausibleTargetRect rejects off-point, tiny, and huge rects', () => {
    const vw = 1920, vh = 1080;
    expect(plausibleTargetRect({ x: 100, y: 100, w: 50, h: 20 }, 200, 200, vw, vh)).toBeNull(); // no contain
    expect(plausibleTargetRect({ x: 900, y: 520, w: 2, h: 40 }, 960, 540, vw, vh)).toBeNull(); // <4px
    expect(plausibleTargetRect({ x: 0, y: 0, w: 1920, h: 1080 }, 960, 540, vw, vh)).toBeNull(); // whole screen
    // panes/text blocks: too much area, too wide, or too tall
    expect(plausibleTargetRect({ x: 500, y: 250, w: 1000, h: 300 }, 960, 540, vw, vh)).toBeNull();
    expect(plausibleTargetRect({ x: 0, y: 520, w: 1300, h: 40 }, 960, 540, vw, vh)).toBeNull();
    expect(plausibleTargetRect({ x: 940, y: 0, w: 60, h: 700 }, 960, 540, vw, vh)).toBeNull();
    expect(plausibleTargetRect({ x: 900, y: 520, w: 120, h: 40 }, 960, 540, vw, vh)).not.toBeNull();
  });
});

describe('uiTarget output parsing', () => {
  it('parses "seq {json}" lines', () => {
    expect(parseTargetResponse('7 {"x":10,"y":20,"w":30,"h":40}')).toEqual({ x: 10, y: 20, w: 30, h: 40 });
  });
  it('empty object and garbage -> null', () => {
    expect(parseTargetResponse('3 {}')).toBeNull();
    expect(parseTargetResponse('not a line')).toBeNull();
    expect(parseTargetResponse('4 {"x":1}')).toBeNull();
  });
  it('keeps element name/type, trims whitespace, ignores non-strings', () => {
    expect(
      parseTargetResponse('5 {"x":1,"y":2,"w":3,"h":4,"name":"  Save\\n changes ","type":"Button"}'),
    ).toEqual({ x: 1, y: 2, w: 3, h: 4, name: 'Save changes', type: 'Button' });
    expect(parseTargetResponse('6 {"x":1,"y":2,"w":3,"h":4,"name":42,"type":""}')).toEqual({
      x: 1,
      y: 2,
      w: 3,
      h: 4,
    });
    const long = parseTargetResponse(`8 {"x":1,"y":2,"w":3,"h":4,"name":"${'a'.repeat(300)}"}`);
    expect(long?.name?.length).toBe(120);
  });
  it('targetRectAt resolves null with no helper running (non-Windows/mock)', async () => {
    await expect(targetRectAt(100, 100, 50)).resolves.toBeNull();
  });
});

// ---- capture route: rect -> click_json rx/ry/rectSource --------------------

function stepPayload(sessionId: string, event: object, png: Buffer = PNG) {
  const boundary = '----hltest';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="event"\r\n\r\n${JSON.stringify(event)}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="s.png"\r\nContent-Type: image/png\r\n\r\n`,
    ),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { boundary, payload };
}

async function setupWithSession(app: FastifyInstance, token: string) {
  const me = await app.inject({ url: '/api/me', headers: auth(token) });
  const wid = me.json().workspaces[0].id as string;
  const code = (
    await app.inject({ method: 'POST', url: '/api/capture/pairing-code', headers: auth(token) })
  ).json().code as string;
  const cap = (
    await app.inject({ method: 'POST', url: '/api/capture/pair', payload: { code, name: 't' } })
  ).json().token as string;
  const res = await app.inject({
    method: 'POST',
    url: '/api/capture/sessions',
    headers: auth(cap),
    payload: { workspaceId: wid, title: 'HL guide', source: 'desktop' },
  });
  expect(res.statusCode).toBe(201);
  return { cap, session: res.json().session as CaptureSession };
}

async function postStep(
  app: FastifyInstance,
  cap: string,
  sessionId: string,
  event: object,
  png?: Buffer,
): Promise<Step> {
  const sp = stepPayload(sessionId, event, png);
  const res = await app.inject({
    method: 'POST',
    url: `/api/capture/sessions/${sessionId}/steps`,
    headers: { ...auth(cap), 'content-type': `multipart/form-data; boundary=${sp.boundary}` },
    payload: sp.payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json().step as Step;
}

describe('capture route stores target rect', () => {
  it('desktop-style event (uia rect) -> rx/ry/rectSource + framed zoom', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const { cap, session } = await setupWithSession(app, token);
    const step = await postStep(app, cap, session.id, {
      type: 'click', x: 960, y: 540, vw: 1920, vh: 1080, dpr: 1,
      rect: { x: 900, y: 520, w: 120, h: 40 }, rectSource: 'uia', cursorInImage: true,
      ts: new Date().toISOString(),
    });
    const click = JSON.parse(step.click_json!) as ClickData;
    expect(click.rx).toBe(900);
    expect(click.ry).toBe(520);
    expect(click.w).toBe(120);
    expect(click.rectSource).toBe('uia');
    expect(click.cursorInImage).toBe(true);
    // zoom framed on the target center: image is 480x270 for a 1920x1080
    // viewport -> target 30x10 img px -> 1/3 crop = 160x90 around (240,135)
    const zoom = JSON.parse(step.zoom_json!) as { x: number; y: number; w: number; h: number };
    expect(zoom.w).toBe(160);
    expect(zoom.h).toBe(90);
    expect(zoom.x).toBeLessThanOrEqual(240);
    expect(zoom.x + zoom.w).toBeGreaterThanOrEqual(240);
    expect(zoom.y).toBeLessThanOrEqual(135);
    expect(zoom.y + zoom.h).toBeGreaterThanOrEqual(135);
  });

  it('keyboard step with an empty upload stores no image (export is not blocked)', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const { cap, session } = await setupWithSession(app, token);
    const step = await postStep(
      app, cap, session.id,
      { type: 'input', x: 0, y: 0, vw: 1920, vh: 1080, dpr: 1, windowTitle: 'Notepad', ts: new Date().toISOString() },
      Buffer.alloc(0),
    );
    expect(step.image_id).toBeNull();
    expect(step.pii_status).toBe('clean');
    expect(step.zoom_json).toBeNull();
  });

  it('extension-style event (element rect, no rectSource) -> element', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const { cap, session } = await setupWithSession(app, token);
    const step = await postStep(app, cap, session.id, {
      type: 'click', x: 500, y: 300, vw: 1280, vh: 720, dpr: 1,
      rect: { x: 480, y: 280, w: 200, h: 44 },
      ts: new Date().toISOString(),
    });
    const click = JSON.parse(step.click_json!) as ClickData;
    expect(click.rx).toBe(480);
    expect(click.ry).toBe(280);
    expect(click.rectSource).toBe('element');
    expect(click.cursorInImage).toBeUndefined();
  });

  it('stores real image dimensions on upload (share/export overlays need them)', async () => {
    const { app, db } = await makeApp();
    const token = await doSetup(app);
    const { cap, session } = await setupWithSession(app, token);
    const step = await postStep(app, cap, session.id, {
      type: 'click', x: 240, y: 135, vw: 480, vh: 270, dpr: 1,
      ts: new Date().toISOString(),
    });
    const img = db.prepare('SELECT width, height FROM images WHERE id = ?').get(step.image_id!) as { width: number; height: number };
    expect(img.width).toBe(480);
    expect(img.height).toBe(270);
  });

  it('event without rect -> no rx/ry (point-marker steps still work)', async () => {
    const { app } = await makeApp();
    const token = await doSetup(app);
    const { cap, session } = await setupWithSession(app, token);
    const step = await postStep(app, cap, session.id, {
      type: 'click', x: 640, y: 360, vw: 1280, vh: 720, dpr: 1,
      ts: new Date().toISOString(),
    });
    const click = JSON.parse(step.click_json!) as ClickData;
    expect(click.rx).toBeUndefined();
    expect(click.rectSource).toBeUndefined();
  });
});
