// GIF export via gifenc in a web worker (OffscreenCanvas). Baked canvases
// are transferred as ImageBitmaps; a caption bar is drawn in the worker.
export interface GifFrame {
  canvas: HTMLCanvasElement;
  caption: string;
}

export const GIF_MAX_W = 1280;

export function buildGif(
  frames: GifFrame[],
  opts: { secsPerFrame: number },
  onProgress?: (f: number) => void,
  cancelled?: () => boolean,
): Promise<Uint8Array> {
  return new Promise(async (resolve, reject) => {
    try {
      const worker = new Worker(new URL('./gifWorker.ts', import.meta.url), { type: 'module' });
      const bitmaps = await Promise.all(frames.map((f) => createImageBitmap(f.canvas)));
      const cancelCheck = setInterval(() => {
        if (cancelled?.()) {
          clearInterval(cancelCheck);
          worker.terminate();
          reject(new Error('Cancelled'));
        }
      }, 200);
      worker.onmessage = (e) => {
        const d = e.data as { type: string; fraction?: number; data?: Uint8Array; message?: string };
        if (d.type === 'progress') onProgress?.(d.fraction ?? 0);
        else if (d.type === 'done') {
          clearInterval(cancelCheck);
          worker.terminate();
          resolve(d.data!);
        } else if (d.type === 'error') {
          clearInterval(cancelCheck);
          worker.terminate();
          reject(new Error(d.message));
        }
      };
      worker.onerror = (e) => {
        clearInterval(cancelCheck);
        worker.terminate();
        reject(new Error(e.message));
      };
      worker.postMessage(
        {
          bitmaps,
          captions: frames.map((f) => f.caption),
          secsPerFrame: opts.secsPerFrame,
          maxW: GIF_MAX_W,
        },
        bitmaps,
      );
    } catch (e) {
      reject(e);
    }
  });
}
