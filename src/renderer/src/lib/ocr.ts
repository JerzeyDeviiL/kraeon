// Local-only OCR via tesseract.js — worker, wasm core and eng traineddata are
// bundled under /tess/ (src/renderer/public/tess), so no network is needed.
import { createWorker, OEM, type Worker } from 'tesseract.js';
import { detectPiiBoxes, wordsFromPage, type PiiBox } from '../../../shared/pii';
import { resolveBase } from '../api/client';

let workerPromise: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = (async () => {
      const base = await resolveBase();
      const tess = `${base}/tess`;
      return createWorker('eng', OEM.LSTM_ONLY, {
        workerPath: `${tess}/worker.min.js`,
        corePath: `${tess}/`,
        langPath: `${tess}/`,
        workerBlobURL: false,
        gzip: true,
        cacheMethod: 'none',
        logger: () => undefined,
      });
    })();
  }
  return workerPromise;
}

/** Run OCR on an image and return normalized PII boxes (0..1 of the image). */
export async function detectPiiInImage(img: HTMLImageElement): Promise<PiiBox[]> {
  const worker = await getWorker();
  const res = await worker.recognize(img, {}, { blocks: true });
  return detectPiiBoxes(wordsFromPage(res.data), img.naturalWidth, img.naturalHeight);
}

export async function terminateOcr(): Promise<void> {
  if (workerPromise) {
    const w = await workerPromise.catch(() => null);
    workerPromise = null;
    if (w) await w.terminate();
  }
}
