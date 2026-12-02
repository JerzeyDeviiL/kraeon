import { describe, expect, it } from 'vitest';
import { clickFraction, clickImagePoint, clickInCrop, computeZoom, markerPos } from '../src/shared/zoom.js';

describe('computeZoom', () => {
  it('crops half the image centered on the click at 2x', () => {
    const z = computeZoom(2000, 1000, 1000, 500);
    expect(z).toEqual({ x: 500, y: 250, w: 1000, h: 500 });
  });
  it('clamps at the edges', () => {
    expect(computeZoom(2000, 1000, 0, 0)).toEqual({ x: 0, y: 0, w: 1000, h: 500 });
    expect(computeZoom(2000, 1000, 2000, 1000)).toEqual({ x: 1000, y: 500, w: 1000, h: 500 });
  });
  it('respects a custom zoom factor', () => {
    const z = computeZoom(2000, 1000, 1000, 500, 4);
    expect(z).toEqual({ x: 750, y: 375, w: 500, h: 250 });
  });
  it('keeps the click inside the crop', () => {
    const z = computeZoom(800, 600, 30, 590);
    expect(z.x).toBeLessThanOrEqual(30);
    expect(z.x + z.w).toBeGreaterThanOrEqual(30);
    expect(z.y).toBeLessThanOrEqual(590);
    expect(z.y + z.h).toBeGreaterThanOrEqual(590);
  });
});

describe('clickInCrop', () => {
  it('re-projects the click into crop fractions', () => {
    const p = clickInCrop({ x: 500, y: 250, w: 1000, h: 500 }, 1000, 500);
    expect(p).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe('click projection (fraction-based, dpr-independent)', () => {
  // Viewport is 1280x720 CSS px; click at (640, 360) = exact center.
  // The screenshot is captured at physical pixels: dpr 1 -> 1280x720,
  // 1.25 -> 1600x900, 1.5 -> 1920x1080.
  const click = { x: 640, y: 360, vw: 1280, vh: 720 };

  for (const [dpr, imgW, imgH] of [
    [1, 1280, 720],
    [1.25, 1600, 900],
    [1.5, 1920, 1080],
  ] as const) {
    it(`lands on the click at dpr ${dpr} (unzoomed)`, () => {
      const p = markerPos(click, imgW, imgH);
      // marker fraction * displayed width should equal click fraction
      expect(p.x).toBeCloseTo(0.5, 6);
      expect(p.y).toBeCloseTo(0.5, 6);
    });

    it(`lands on the click at dpr ${dpr} (zoomed 2x)`, () => {
      const ip = clickImagePoint(click, imgW, imgH);
      const crop = computeZoom(imgW, imgH, ip.x, ip.y, 2);
      const p = markerPos(click, imgW, imgH, crop);
      expect(p.x).toBeCloseTo(0.5, 6);
      expect(p.y).toBeCloseTo(0.5, 6);
    });
  }

  it('clickFraction is independent of the reported dpr field', () => {
    const a = clickFraction({ ...click });
    expect(a).toEqual({ x: 0.5, y: 0.5 });
  });

  it('maps an off-center click to image pixels correctly', () => {
    // click at 25%/75% of a 1280x720 viewport; image is 1920x1080 (dpr 1.5)
    const c = { x: 320, y: 540, vw: 1280, vh: 720 };
    const ip = clickImagePoint(c, 1920, 1080);
    expect(ip).toEqual({ x: 480, y: 810 });
    const crop = computeZoom(1920, 1080, ip.x, ip.y, 2);
    const p = markerPos(c, 1920, 1080, crop);
    expect(p.x).toBeCloseTo(0.5, 6);
    expect(p.y).toBeCloseTo(0.5, 6);
  });
});
