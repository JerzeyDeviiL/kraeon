import { describe, expect, it } from 'vitest';
import { clickFraction, clickImagePoint, clickInCrop, computeZoom, markerPos } from '../src/shared/zoom.js';

describe('computeZoom', () => {
  // point-only (no target): crop = 1/3 of the image in each dimension (~3x),
  // centered on the click/target-center point, clamped to bounds
  it('crops a third of the image centered on the point', () => {
    const z = computeZoom(2000, 1000, 1000, 500);
    expect(z.w).toBe(667);
    expect(z.h).toBe(333);
    // crop coords are integer px — center can drift <1px from rounding
    expect(Math.abs(z.x + z.w / 2 - 1000)).toBeLessThan(1);
    expect(Math.abs(z.y + z.h / 2 - 500)).toBeLessThan(1);
  });
  it('clamps at the edges', () => {
    expect(computeZoom(2000, 1000, 0, 0)).toMatchObject({ x: 0, y: 0 });
    const z = computeZoom(2000, 1000, 2000, 1000);
    expect(z.x + z.w).toBe(2000);
    expect(z.y + z.h).toBe(1000);
  });
  it('keeps the click inside the crop', () => {
    const z = computeZoom(800, 600, 30, 590);
    expect(z.x).toBeLessThanOrEqual(30);
    expect(z.x + z.w).toBeGreaterThanOrEqual(30);
    expect(z.y).toBeLessThanOrEqual(590);
    expect(z.y + z.h).toBeGreaterThanOrEqual(590);
  });
});

describe('computeZoom target framing', () => {
  // target+8%-margin box around a target centered at (cx,cy), clamped to the
  // image — margin outside the image can't be shown anyway
  const marginBox = (
    cx: number, cy: number, tw: number, th: number, imgW: number, imgH: number,
  ) => {
    const x1 = Math.max(0, cx - (tw * 1.16) / 2);
    const y1 = Math.max(0, cy - (th * 1.16) / 2);
    const x2 = Math.min(imgW, cx + (tw * 1.16) / 2);
    const y2 = Math.min(imgH, cy + (th * 1.16) / 2);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  };
  const contains = (crop: { x: number; y: number; w: number; h: number }, r: { x: number; y: number; w: number; h: number }) =>
    crop.x <= r.x + 0.51 && crop.y <= r.y + 0.51 &&
    crop.x + crop.w >= r.x + r.w - 0.51 && crop.y + crop.h >= r.y + r.h - 0.51;

  it('full-HD desktop + small button: ~3x crop contains target + 8% margin', () => {
    // 1920x1080 screenshot, 80x30px button at center
    const z = computeZoom(1920, 1080, 960, 540, 80, 30);
    expect(z.w).toBe(640); // imgW/3 -> 3x magnification
    expect(z.h).toBe(360);
    expect(Math.abs(z.w / z.h - 1920 / 1080)).toBeLessThan(0.01); // image aspect
    expect(contains(z, marginBox(960, 540, 80, 30, 1920, 1080))).toBe(true);
  });

  it('medium target widens the crop to keep 4x-of-target context', () => {
    // 400px target on 1920 wide: targetW*4/imgW = 0.83 -> capped at 0.6
    const z = computeZoom(1920, 1080, 960, 540, 400, 60);
    expect(z.w).toBe(1152);
    expect(contains(z, marginBox(960, 540, 400, 60, 1920, 1080))).toBe(true);
  });

  it('huge target is never cut off (crop grows past the 0.6 cap)', () => {
    // target covers most of a 1920x1080 image
    const z = computeZoom(1920, 1080, 960, 540, 1500, 900);
    expect(z.w).toBeGreaterThanOrEqual(1500 * 1.16);
    expect(z.h).toBeGreaterThanOrEqual(900 * 1.16);
    expect(contains(z, marginBox(960, 540, 1500, 900, 1920, 1080))).toBe(true);
  });

  it('target near the corner: crop clamps to bounds and still contains it', () => {
    const z = computeZoom(1920, 1080, 100, 60, 200, 80);
    expect(z.x).toBe(0);
    expect(z.y).toBe(0);
    expect(contains(z, marginBox(100, 60, 200, 80, 1920, 1080))).toBe(true);
  });

  it('zero-size target behaves like a point click', () => {
    const a = computeZoom(2000, 1000, 1000, 500, 0, 0);
    const b = computeZoom(2000, 1000, 1000, 500);
    expect(a).toEqual(b);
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

    it(`lands on the click at dpr ${dpr} (zoomed)`, () => {
      const ip = clickImagePoint(click, imgW, imgH);
      const crop = computeZoom(imgW, imgH, ip.x, ip.y, 2);
      const p = markerPos(click, imgW, imgH, crop);
      // integer-px crop rounding can shift the marker fraction by <0.2%
      expect(p.x).toBeCloseTo(0.5, 2);
      expect(p.y).toBeCloseTo(0.5, 2);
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
    expect(p.x).toBeCloseTo(0.5, 2);
    expect(p.y).toBeCloseTo(0.5, 2);
  });
});
