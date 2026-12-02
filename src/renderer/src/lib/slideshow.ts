// Guide slideshow video: baked step canvases + caption bar, encoded as MP4
// (WebCodecs VideoEncoder + mp4-muxer) when AVC is supported, else WebM via
// MediaRecorder on a canvas stream (reported so the caller can say which).
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

export interface SlideFrame {
  canvas: HTMLCanvasElement;
  caption: string;
}

const CAPTION_H = 48;
const FPS = 15;
const MAX_W = 1280;

function drawSlide(
  ctx: CanvasRenderingContext2D,
  frame: SlideFrame,
  w: number,
  h: number,
): void {
  ctx.fillStyle = '#F4F0E6';
  ctx.fillRect(0, 0, w, h);
  const iw = frame.canvas.width;
  const ih = frame.canvas.height;
  const scale = Math.min(w / iw, (h - CAPTION_H) / ih, 1);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(frame.canvas, (w - dw) / 2, CAPTION_H + (h - CAPTION_H - dh) / 2, dw, dh);
  // caption bar
  ctx.fillStyle = '#1E2A36';
  ctx.fillRect(0, 0, w, CAPTION_H);
  ctx.beginPath();
  ctx.arc(30, CAPTION_H / 2, 14, 0, Math.PI * 2);
  ctx.fillStyle = '#FCFAF4';
  ctx.fill();
  ctx.strokeStyle = '#C8372D';
  ctx.lineWidth = 2;
  ctx.stroke();
  const [num, ...rest] = frame.caption.split('·');
  ctx.fillStyle = '#C8372D';
  ctx.font = '700 15px Archivo, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(num.trim(), 30, CAPTION_H / 2 + 0.5);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#E9E4D8';
  ctx.font = '600 15px Archivo, system-ui, sans-serif';
  ctx.fillText(rest.join('·').trim() || frame.caption, 58, CAPTION_H / 2 + 0.5, w - 80);
}

export interface SlideshowResult {
  data: Uint8Array;
  ext: 'mp4' | 'webm';
  codec: string;
}

export async function encodeSlideshow(
  frames: SlideFrame[],
  secsPerStep: number,
  onProgress?: (f: number) => void,
  cancelled?: () => boolean,
): Promise<SlideshowResult> {
  const maxIw = Math.max(...frames.map((f) => f.canvas.width));
  const w = Math.min(MAX_W, maxIw) - (Math.min(MAX_W, maxIw) % 2);
  const maxIh = Math.max(...frames.map((f) => f.canvas.height));
  const h = Math.min(Math.round((w / maxIw) * maxIh) + CAPTION_H, 720) - ((Math.min(Math.round((w / maxIw) * maxIh) + CAPTION_H, 720)) % 2);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const totalFrames = Math.round(frames.length * Math.max(0.5, secsPerStep) * FPS);
  const codec = 'avc1.640028';
  let useMp4 = false;
  try {
    const support = await VideoEncoder.isConfigSupported({
      codec, width: w, height: h, framerate: FPS,
    });
    useMp4 = !!support.supported;
  } catch { useMp4 = false; }

  if (useMp4) {
    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: 'avc', width: w, height: h },
      fastStart: 'in-memory',
    });
    const enc = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: () => undefined,
    });
    enc.configure({ codec, width: w, height: h, framerate: FPS, bitrate: 4_000_000 });
    let t = 0;
    const frameDur = Math.max(0.5, secsPerStep) * FPS;
    for (let i = 0; i < frames.length; i++) {
      if (cancelled?.()) { enc.close(); throw new Error('Cancelled'); }
      drawSlide(ctx, frames[i], w, h);
      const n = Math.round(frameDur);
      for (let f = 0; f < n; f++) {
        const vf = new VideoFrame(canvas, { timestamp: t, duration: 1_000_000 / FPS });
        enc.encode(vf, { keyFrame: f === 0 });
        vf.close();
        t += 1_000_000 / FPS;
      }
      onProgress?.(Math.min(1, (i + 1) / frames.length));
    }
    await enc.flush();
    enc.close();
    muxer.finalize();
    const { buffer } = muxer.target as ArrayBufferTarget;
    return { data: new Uint8Array(buffer), ext: 'mp4', codec: 'h264' };
  }

  // WebM fallback: realtime capture of the canvas stream.
  const stream = canvas.captureStream(FPS);
  const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
    ? 'video/webm;codecs=vp9' : 'video/webm';
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 4_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise<void>((res) => { rec.onstop = () => res(); });
  rec.start(500);
  const stepMs = Math.max(0.5, secsPerStep) * 1000;
  for (let i = 0; i < frames.length; i++) {
    if (cancelled?.()) { rec.stop(); await done; throw new Error('Cancelled'); }
    drawSlide(ctx, frames[i], w, h);
    onProgress?.((i + 0.5) / frames.length);
    await new Promise((r) => setTimeout(r, stepMs));
  }
  rec.stop();
  await done;
  const buf = await new Blob(chunks, { type: 'video/webm' }).arrayBuffer();
  void totalFrames;
  return { data: new Uint8Array(buf), ext: 'webm', codec: 'vp9' };
}
