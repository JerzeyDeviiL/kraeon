// Auto-zoom crop: a rect in IMAGE pixel coords centered on the click,
// default 2x (crop covers half the image in each dimension), clamped to the
// image bounds. Rendering is non-destructive — the crop is stored, not baked.

export interface ZoomCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function computeZoom(
  imgW: number,
  imgH: number,
  clickX: number,
  clickY: number,
  zoom = 2,
): ZoomCrop {
  if (imgW <= 0 || imgH <= 0) return { x: 0, y: 0, w: 0, h: 0 };
  const w = Math.min(imgW, imgW / zoom);
  const h = Math.min(imgH, imgH / zoom);
  const x = clamp(clickX - w / 2, 0, imgW - w);
  const y = clamp(clickY - h / 2, 0, imgH - h);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** Re-project a click point (image px) into the zoomed crop view as a fraction 0-1. */
export function clickInCrop(crop: ZoomCrop, clickX: number, clickY: number): { x: number; y: number } {
  return {
    x: crop.w === 0 ? 0 : (clickX - crop.x) / crop.w,
    y: crop.h === 0 ? 0 : (clickY - crop.y) / crop.h,
  };
}

/**
 * Click position as a fraction of the captured viewport (0..1).
 * Robust for any display scale: the captured image always covers exactly the
 * reported viewport, so fractions are dpr-independent (dpr is unreliable under
 * OS display scaling — the screenshot is taken at physical pixels).
 */
export function clickFraction(click: { x: number; y: number; vw: number; vh: number }): {
  x: number;
  y: number;
} {
  return {
    x: click.vw > 0 ? clamp(click.x / click.vw, 0, 1) : 0,
    y: click.vh > 0 ? clamp(click.y / click.vh, 0, 1) : 0,
  };
}

/** Click position in actual image pixels for a given image size. */
export function clickImagePoint(
  click: { x: number; y: number; vw: number; vh: number },
  imgW: number,
  imgH: number,
): { x: number; y: number } {
  const f = clickFraction(click);
  return { x: f.x * imgW, y: f.y * imgH };
}

/**
 * Marker position as a fraction of the displayed area — optionally inside a
 * zoom/crop rect (image px). Works for unzoomed (crop = undefined) and zoomed.
 */
export function markerPos(
  click: { x: number; y: number; vw: number; vh: number },
  imgW: number,
  imgH: number,
  crop?: ZoomCrop | null,
): { x: number; y: number } {
  const p = clickImagePoint(click, imgW, imgH);
  if (!crop || crop.w <= 0 || crop.h <= 0) {
    return { x: imgW > 0 ? p.x / imgW : 0, y: imgH > 0 ? p.y / imgH : 0 };
  }
  return clickInCrop(crop, p.x, p.y);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
