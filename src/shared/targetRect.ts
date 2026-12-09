// Pure geometry for click-target rects, in VIEWPORT space (the same space as
// ClickData.x/y — display-relative, pre-image). No Electron imports so the
// logic is unit-testable; capture/index.ts does the physical<->DIP conversion.

export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Fallback target box when the real element rect is unavailable: a small
 * icon-sized square centered on the click, clamped inside the viewport. It
 * marks the click spot only — a wider box (it used to be 120x44) spans the
 * neighbouring toolbar icons and reads as "these were all clicked".
 */
export function fallbackTargetRect(
  clickX: number,
  clickY: number,
  vw: number,
  vh: number,
): ViewportRect {
  const w = Math.min(48, vw);
  const h = Math.min(48, vh);
  return {
    x: clamp(clickX - w / 2, 0, vw - w),
    y: clamp(clickY - h / 2, 0, vh - h),
    w,
    h,
  };
}

/**
 * Accept a candidate target rect only if it plausibly describes the clicked
 * element: contains the click point, is at least 4px in both dimensions, and
 * is control-sized: at most 12% of the viewport area, 60% of its width and
 * 50% of its height. Bigger answers are panes/groups/text blocks — framing
 * the zoom on them "zooms into the app" instead of onto what was clicked.
 */
export function plausibleTargetRect(
  rect: ViewportRect,
  clickX: number,
  clickY: number,
  vw: number,
  vh: number,
): ViewportRect | null {
  if (rect.w < 4 || rect.h < 4) return null;
  if (rect.x > clickX || rect.y > clickY) return null;
  if (rect.x + rect.w < clickX || rect.y + rect.h < clickY) return null;
  if (vw > 0 && vh > 0) {
    if ((rect.w * rect.h) / (vw * vh) > 0.12) return null;
    if (rect.w > vw * 0.6 || rect.h > vh * 0.5) return null;
  }
  return rect;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
