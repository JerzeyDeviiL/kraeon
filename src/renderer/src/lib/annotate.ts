// Canvas renderer for annotated images — draws the image plus all annotation
// overlays, baking blur/redact permanently into the pixels. Used to produce the
// flattened variant uploaded for privacy-safe viewing/sharing, and later by
// export paths.
import {
  ANNOTATION_COLORS,
  type Annotation,
  type CropRect,
} from '../../../shared/annotations';
import { applyPrivacyRegions } from '../../../shared/redact';

export function renderAnnotatedImage(
  img: HTMLImageElement,
  annotations: Annotation[],
  crop?: CropRect | null,
): HTMLCanvasElement {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const canvas = document.createElement('canvas');
  // render the full original (crop stays a display concern, stored separately)
  canvas.width = iw;
  canvas.height = ih;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  void crop;
  // privacy regions are baked first via the shared pixel ops (same code the
  // node tests verify), then visual annotations draw on top
  if (annotations.some((a) => a.type === 'blur' || a.type === 'redact')) {
    const data = ctx.getImageData(0, 0, iw, ih);
    applyPrivacyRegions(
      { width: iw, height: ih, data: data.data },
      annotations.filter((a) => a.type === 'blur' || a.type === 'redact'),
    );
    ctx.putImageData(data, 0, 0);
  }
  for (const a of annotations) drawAnnotation(ctx, a, iw, ih);
  return canvas;
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  a: Annotation,
  iw: number,
  ih: number,
): void {
  const color = ANNOTATION_COLORS[a.color] ?? ANNOTATION_COLORS.red;
  const lw = Math.max(1.5, (a.strokeWidth ?? 0.004) * iw);
  ctx.save();
  switch (a.type) {
    case 'blur':
    case 'redact':
      break; // baked into pixels by applyPrivacyRegions before drawing
    case 'rect':
    case 'highlight': {
      const { x = 0, y = 0, w = 0, h = 0 } = a;
      if (a.type === 'highlight') {
        ctx.fillStyle = color + '44'; // translucent
        ctx.fillRect(x * iw, y * ih, w * iw, h * ih);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      if (a.type === 'rect') ctx.strokeRect(x * iw, y * ih, w * iw, h * ih);
      break;
    }
    case 'ellipse': {
      const { x = 0, y = 0, w = 0, h = 0 } = a;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse((x + w / 2) * iw, (y + h / 2) * ih, (w / 2) * iw, (h / 2) * ih, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'arrow': {
      const { x = 0, y = 0, x2 = 0, y2 = 0 } = a;
      const x1p = x * iw;
      const y1p = y * ih;
      const x2p = x2 * iw;
      const y2p = y2 * ih;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x1p, y1p);
      ctx.lineTo(x2p, y2p);
      ctx.stroke();
      const ang = Math.atan2(y2p - y1p, x2p - x1p);
      const head = lw * 5;
      ctx.beginPath();
      ctx.moveTo(x2p, y2p);
      ctx.lineTo(x2p - head * Math.cos(ang - 0.5), y2p - head * Math.sin(ang - 0.5));
      ctx.lineTo(x2p - head * Math.cos(ang + 0.5), y2p - head * Math.sin(ang + 0.5));
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'pen': {
      const pts = a.points ?? [];
      if (pts.length < 4) break;
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pts[0] * iw, pts[1] * ih);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i] * iw, pts[i + 1] * ih);
      ctx.stroke();
      break;
    }
    case 'text': {
      const { x = 0, y = 0, text = '' } = a;
      const fs = Math.max(8, (a.fontSize ?? 0.022) * ih);
      ctx.font = `600 ${fs}px 'Archivo Variable', system-ui, sans-serif`;
      ctx.fillStyle = color;
      ctx.fillText(text, x * iw, y * ih);
      break;
    }
    case 'callout': {
      const { x = 0, y = 0, number = 1 } = a;
      const r = Math.max(10, 0.016 * iw);
      const cx = x * iw;
      const cy = y * ih;
      ctx.fillStyle = '#F4F1EA';
      ctx.strokeStyle = ANNOTATION_COLORS.ink;
      ctx.lineWidth = Math.max(1.5, r * 0.09);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - r, cy + r * 0.28);
      ctx.lineTo(cx + r, cy + r * 0.28);
      ctx.stroke();
      ctx.fillStyle = ANNOTATION_COLORS.ink;
      ctx.textAlign = 'center';
      ctx.font = `700 ${r * 0.78}px 'Archivo Variable', system-ui, sans-serif`;
      ctx.fillText(String(number), cx, cy - r * 0.08);
      ctx.font = `700 ${r * 0.42}px 'JetBrains Mono', monospace`;
      ctx.fillText('-', cx, cy + r * 0.62);
      break;
    }
  }
  ctx.restore();
}
