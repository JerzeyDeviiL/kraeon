/// <reference lib="webworker" />
// GIF encoder worker: draws each bitmap + caption bar onto an
// OffscreenCanvas, quantizes with gifenc, streams progress back.
import { GIFEncoder, quantize, applyPalette } from 'gifenc';

const CAPTION_H = 40;

function captionBar(ctx: OffscreenCanvasRenderingContext2D, w: number, text: string): void {
  ctx.fillStyle = '#1E2A36';
  ctx.fillRect(0, 0, w, CAPTION_H);
  ctx.beginPath();
  ctx.arc(CAPTION_H / 2 + 6, CAPTION_H / 2, 12, 0, Math.PI * 2);
  ctx.fillStyle = '#FCFAF4';
  ctx.fill();
  ctx.strokeStyle = '#C8372D';
  ctx.lineWidth = 2;
  ctx.stroke();
  const [num, ...rest] = text.split('·');
  ctx.fillStyle = '#C8372D';
  ctx.font = '700 13px Archivo, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(num.trim(), CAPTION_H / 2 + 6, CAPTION_H / 2 + 0.5);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#E9E4D8';
  ctx.font = '600 13px Archivo, system-ui, sans-serif';
  ctx.fillText(rest.join('·').trim() || text, CAPTION_H + 10, CAPTION_H / 2 + 0.5, w - CAPTION_H - 20);
}

self.onmessage = (e: MessageEvent) => {
  try {
    const { bitmaps, captions, secsPerFrame, maxW } = e.data as {
      bitmaps: ImageBitmap[];
      captions: string[];
      secsPerFrame: number;
      maxW: number;
    };
    const gif = GIFEncoder();
    const delay = Math.max(0.5, secsPerFrame) * 1000;
    const w = Math.min(maxW, Math.max(...bitmaps.map((b) => b.width)));
    for (let i = 0; i < bitmaps.length; i++) {
      const bmp = bitmaps[i];
      const scale = Math.min(1, w / bmp.width);
      const h = Math.round(bmp.height * scale);
      const frame = new OffscreenCanvas(w, h + CAPTION_H);
      const ctx = frame.getContext('2d')!;
      ctx.fillStyle = '#F4F0E6';
      ctx.fillRect(0, 0, frame.width, frame.height);
      ctx.drawImage(bmp, 0, CAPTION_H, w, h);
      captionBar(ctx, w, captions[i] ?? '');
      const { data } = ctx.getImageData(0, 0, frame.width, frame.height);
      const palette = quantize(data, 256);
      const indexed = applyPalette(data, palette);
      gif.writeFrame(indexed, frame.width, frame.height, { palette, delay });
      (self as unknown as Worker).postMessage({ type: 'progress', fraction: (i + 1) / bitmaps.length });
    }
    gif.finish();
    (self as unknown as Worker).postMessage({ type: 'done', data: gif.bytes() });
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: 'error', message: String(err) });
  }
};
