// Pixel-level privacy ops shared by the canvas renderer (annotate.ts) and
// node tests. Operates on a raw RGBA buffer so the same code path produces the
// flattened variant and is directly verifiable in vitest.
import type { Annotation } from './annotations';

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Bake blur + redact regions into the pixel buffer, in place.
 * Blur = pixelate with blocks >= max(12px, region height/2) in image px, then a
 * translucent ink wash so even coarse structure can't be read back.
 * Redact = opaque ink fill.
 */
export function applyPrivacyRegions(img: RgbaImage, annotations: Annotation[]): void {
  for (const a of annotations) {
    if (a.type !== 'blur' && a.type !== 'redact') continue;
    const rx = Math.round((a.x ?? 0) * img.width);
    const ry = Math.round((a.y ?? 0) * img.height);
    const rw = Math.round((a.w ?? 0) * img.width);
    const rh = Math.round((a.h ?? 0) * img.height);
    if (rw < 1 || rh < 1) continue;
    if (a.type === 'redact') {
      fillRect(img, rx, ry, rw, rh, 0x1f, 0x23, 0x28, 0xff);
    } else {
      pixelate(img, rx, ry, rw, rh, Math.max(12, Math.ceil(rh / 2)));
      fillRect(img, rx, ry, rw, rh, 0x1f, 0x23, 0x28, 0x30);
    }
  }
}

/** Nearest-neighbour pixelation of a rect: block size `block` image px. */
export function pixelate(img: RgbaImage, rx: number, ry: number, rw: number, rh: number, block: number): void {
  const { data, width } = img;
  const x1 = Math.min(rx + rw, width);
  const y1 = Math.min(ry + rh, img.height);
  for (let by = ry; by < y1; by += block) {
    const bh = Math.min(block, y1 - by);
    for (let bx = rx; bx < x1; bx += block) {
      const bw = Math.min(block, x1 - bx);
      // average the block
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = by; y < by + bh; y++) {
        for (let x = bx; x < bx + bw; x++) {
          const i = (y * width + x) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      for (let y = by; y < by + bh; y++) {
        for (let x = bx; x < bx + bw; x++) {
          const i = (y * width + x) * 4;
          data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
        }
      }
    }
  }
}

export function fillRect(
  img: RgbaImage, rx: number, ry: number, rw: number, rh: number,
  r: number, g: number, b: number, a: number,
): void {
  const { data, width } = img;
  const x1 = Math.min(rx + rw, width);
  const y1 = Math.min(ry + rh, img.height);
  const alpha = a / 255;
  for (let y = ry; y < y1; y++) {
    for (let x = rx; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (a >= 255) {
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      } else {
        data[i] = Math.round(r * alpha + data[i] * (1 - alpha));
        data[i + 1] = Math.round(g * alpha + data[i + 1] * (1 - alpha));
        data[i + 2] = Math.round(b * alpha + data[i + 2] * (1 - alpha));
      }
    }
  }
}
