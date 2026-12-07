// Bakes a step into a single canvas for image-based exports (GIF, video,
// markdown/screenshot zips, PDF-free contexts): flattened-or-original image,
// crop/zoom applied, all annotations baked, click marker + number drawn.
import type { Step, ClickData } from '../../../shared/types';
import { imageUrl } from '../api/client';
import { renderAnnotatedImage } from './annotate';
import {
  highlightRect,
  highlightBadge,
  CURSOR_PATH,
  CURSOR_BOX,
  CURSOR_HEIGHT_FRAC,
} from '../../../shared/highlight';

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
        const hl = highlightRect(c, annotated.width, annotated.height, crop);
        if (hl) {
          // red target outline + badge (canvas output px = display scale)
          const pad = 4 * scale;
          const hx = hl.x * out.width - pad;
          const hy = hl.y * out.height - pad;
          const hw = hl.w * out.width + pad * 2;
          const hh = hl.h * out.height + pad * 2;
          const rr = 6;
          const rrRect = (x: number, y: number, w: number, h: number, rad: number) => {
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, rad);
          };
          for (const [color, lw] of [['#fff', 4.5], ['#E5322D', 2.5]] as const) {
            ctx.strokeStyle = color;
            ctx.lineWidth = lw;
            rrRect(hx, hy, hw, hh, rr);
            ctx.stroke();
          }
          const bg = highlightBadge(hl);
          const dir = bg.corner === 'tl' ? -1 : 1;
          const bxp = (bg.corner === 'tl' ? hl.x : hl.x + hl.w) * out.width;
          const byp = (bg.corner === 'tl' ? hl.y : hl.y + hl.h) * out.height;
          const rb = Math.max(10, out.height * 0.02);
          const bcx = bxp + dir * (pad + rb + 3);
          const bcy = byp + dir * (pad + rb + 3);
          ctx.fillStyle = '#1E2A36';
          rrRect(bcx - rb, bcy - rb, rb * 2, rb * 2, rb * 0.35);
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = '#fff';
          ctx.font = `700 ${Math.round(rb * 1.15)}px Archivo, system-ui, sans-serif`;
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText(numberLabel, bcx, bcy + rb * 0.36);
          // mouse pointer, tip on the click point (unless the capture has the real one)
          if (!c.cursorInImage) {
            const cx = ((c.x / c.vw) * annotated.width - crop.x) * scale;
            const cy = ((c.y / c.vh) * annotated.height - crop.y) * scale;
            const cs = Math.max(14, out.height * CURSOR_HEIGHT_FRAC) / CURSOR_BOX.h;
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(cs, cs);
            const cursor = new Path2D(CURSOR_PATH);
            ctx.lineJoin = 'round';
            ctx.lineWidth = 1.3;
            ctx.strokeStyle = '#fff';
            ctx.fillStyle = '#111';
            ctx.fill(cursor);
            ctx.stroke(cursor);
            ctx.restore();
          }
        } else {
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
      }
    } catch { /* noop */ }
  }
  return out;
}
