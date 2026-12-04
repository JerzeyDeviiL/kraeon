// Shared geometry for the red click-target outline. One projection path used
// by every renderer (editor/reader DOM, share/embed/export SVG, GIF/MP4
// frames) so the outline lands in exactly the same place everywhere.
import type { ClickData } from './types';
import type { ZoomCrop } from './zoom';

export interface HighlightRect {
  /** fractions (0..1) of the displayed area */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HighlightBadge {
  /** badge anchor as fractions of the displayed area */
  x: number;
  y: number;
  /** which corner the badge hugs: outside the rect's top-left or bottom-right */
  corner: 'tl' | 'br';
}

/**
 * Project the click target rect into the displayed area. Returns null when
 * the click has no target rect (rx/ry absent — old steps) or the highlight
 * is toggled off. `crop` is the image-px crop currently displayed (auto-zoom,
 * manual crop, or null/undefined for the full image).
 */
export function highlightRect(
  click: ClickData,
  imgW: number,
  imgH: number,
  crop?: ZoomCrop | null,
): HighlightRect | null {
  if (click.highlight === false) return null;
  if (click.rx == null || click.ry == null || !click.vw || !click.vh) return null;
  if (imgW <= 0 || imgH <= 0) return null;
  // viewport fraction -> image px -> crop space -> displayed fraction
  const toImgX = (vx: number) => (vx / click.vw) * imgW;
  const toImgY = (vy: number) => (vy / click.vh) * imgH;
  const x0 = toImgX(click.rx);
  const y0 = toImgY(click.ry);
  const x1 = toImgX(click.rx + (click.w || 0));
  const y1 = toImgY(click.ry + (click.h || 0));
  const cx = crop && crop.w > 0 ? crop.x : 0;
  const cy = crop && crop.h > 0 ? crop.y : 0;
  const cw = crop && crop.w > 0 ? crop.w : imgW;
  const ch = crop && crop.h > 0 ? crop.h : imgH;
  const fx = (imgX: number) => (imgX - cx) / cw;
  const fy = (imgY: number) => (imgY - cy) / ch;
  return {
    x: fx(x0),
    y: fy(y0),
    w: (x1 - x0) / cw,
    h: (y1 - y0) / ch,
  };
}

/**
 * Where the step-number badge goes: just outside the outline's top-left
 * corner, flipping to bottom-right when top-left would leave the visible
 * area (small targets near the top/left edge).
 */
export function highlightBadge(rect: HighlightRect): HighlightBadge {
  // ~5% margin approximates the badge size without knowing display px
  if (rect.x < 0.06 || rect.y < 0.06) {
    return { x: rect.x + rect.w, y: rect.y + rect.h, corner: 'br' };
  }
  return { x: rect.x, y: rect.y, corner: 'tl' };
}

/**
 * Mouse-pointer glyph drawn at the click point (screen captures never include
 * the real cursor). Classic arrow, tip at (0,0), in a 12x19 unit box — every
 * renderer scales it to CURSOR_HEIGHT_FRAC of the displayed height.
 */
export const CURSOR_PATH = 'M0,0 L0,16 L4.2,12.3 L7,18.6 L9.6,17.5 L6.9,11.3 L12,11.3 Z';
export const CURSOR_BOX = { w: 12, h: 19 };
/** cursor height as a fraction of the displayed image height (min px applied by callers) */
export const CURSOR_HEIGHT_FRAC = 0.045;
