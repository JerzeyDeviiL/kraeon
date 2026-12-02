// Bakes a step into a single canvas for image-based exports (GIF, video,
// markdown/screenshot zips, PDF-free contexts): flattened-or-original image,
// crop/zoom applied, all annotations baked, click marker + number drawn.
import type { Step, ClickData } from '../../../shared/types';
import { imageUrl } from '../api/client';
import { renderAnnotatedImage } from './annotate';

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('image load failed'));
    img.src = src;
  });
}

export function stepCropRect(
  step: Step,
  imgW: number,
  imgH: number,
): { x: number; y: number; w: number; h: number } {
  if (step.crop_json) {
    try {
      const c = JSON.parse(step.crop_json) as { x: number; y: number; w: number; h: number };
      return { x: c.x * imgW, y: c.y * imgH, w: c.w * imgW, h: c.h * imgH };
    } catch { /* fall through */ }
  }
  if (step.zoom_json) {
    try {
      const z = JSON.parse(step.zoom_json) as { x: number; y: number; w: number; h: number };
      return { x: z.x, y: z.y, w: z.w, h: z.h };
    } catch { /* fall through */ }
  }
  return { x: 0, y: 0, w: imgW, h: imgH };
}

export async function composeStepImage(
  step: Step,
  numberLabel: string,
  maxW = 1280,
): Promise<HTMLCanvasElement | null> {
  if (!step.image_id) return null;
  const img = await loadImage(imageUrl(step.image_id, 'flattened'));
  const annotated = renderAnnotatedImage(img, step.annotations_json ? (JSON.parse(step.annotations_json) as import('../../../shared/annotations').Annotation[]) : []);
  const crop = stepCropRect(step, annotated.width, annotated.height);
  const scale = crop.w > maxW ? maxW / crop.w : 1;
  const out = document.createElement('canvas');
  out.width = Math.round(crop.w * scale);
  out.height = Math.round(crop.h * scale);
  const ctx = out.getContext('2d')!;
  ctx.drawImage(annotated, crop.x, crop.y, crop.w, crop.h, 0, 0, out.width, out.height);

  // click marker: dot + leader + numbered callout
  if (step.click_json) {
    try {
      const c = JSON.parse(step.click_json) as ClickData;
      if (c.vw && c.vh) {
        const cx = ((c.x / c.vw) * annotated.width - crop.x) * scale;
        const cy = ((c.y / c.vh) * annotated.height - crop.y) * scale;
        const r = Math.max(4, out.height * 0.008);
        const off = Math.max(24, out.height * 0.06);
        const left = cx > out.width / 2;
        const bx = Math.min(Math.max(left ? cx - off * 2.4 : cx + off * 2.4, off), out.width - off);
        const by = cy > out.height * 0.5 ? cy - off * 2.2 : cy + off * 2.2;
        const byC = Math.min(Math.max(by, off), out.height - off);
        ctx.strokeStyle = '#C8372D';
        ctx.lineWidth = Math.max(1.5, r * 0.35);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(bx, byC); ctx.stroke();
        ctx.fillStyle = '#C8372D';
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(bx, byC, r * 2.6, 0, Math.PI * 2);
        ctx.fillStyle = '#fff'; ctx.fill();
        ctx.lineWidth = Math.max(2, r * 0.5);
        ctx.stroke();
        ctx.fillStyle = '#C8372D';
        ctx.font = `700 ${Math.round(r * 2.6)}px Archivo, system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(numberLabel, bx, byC + r * 0.1);
      }
    } catch { /* noop */ }
  }
  return out;
}
