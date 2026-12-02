// Scene-change detection over downscaled grayscale frames — pure functions
// so they are unit-testable on synthetic frames.

/** Downscale RGBA frame to grayscale tw×th (box sample). */
export function grayDownscale(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  tw = 80,
  th = 45,
): Uint8Array {
  const out = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const sx = Math.floor((x / tw) * w);
      const sy = Math.floor((y / th) * h);
      const i = (sy * w + sx) * 4;
      out[y * tw + x] = (rgba[i] * 30 + rgba[i + 1] * 59 + rgba[i + 2] * 11) / 100;
    }
  }
  return out;
}

/** Mean absolute difference between two equal-size grayscale frames, 0..255. */
export function frameDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export interface SceneCut {
  /** index into the frames array where a cut is detected */
  index: number;
  /** diff score at the cut */
  score: number;
}

/**
 * Indices where a cut occurs: frameDiff(frame[i-1], frame[i]) >= threshold
 * (0..255 scale) and at least minGap frames since the previous cut.
 */
export function findCuts(diffs: number[], threshold: number, minGap: number): SceneCut[] {
  const cuts: SceneCut[] = [];
  let last = -Infinity;
  for (let i = 0; i < diffs.length; i++) {
    if (diffs[i] >= threshold && i + 1 - last >= minGap) {
      cuts.push({ index: i + 1, score: diffs[i] });
      last = i + 1;
    }
  }
  return cuts;
}
