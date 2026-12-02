import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorker, OEM } from 'tesseract.js';
import { applyPrivacyRegions } from '../src/shared/redact.js';
import { detectPiiBoxes, findPii, wordsFromPage } from '../src/shared/pii.js';
import { decodePng, encodePng } from './helpers/png.js';
import type { Annotation } from '../src/shared/annotations.js';

const FIXTURE = resolve('tests/fixtures/pii.png');

async function ocrWords(worker: Awaited<ReturnType<typeof createWorker>>, input: string | Buffer) {
  const res = await worker.recognize(input, {}, { blocks: true });
  return wordsFromPage(res.data);
}

describe('flattened variant privacy', () => {
  it(
    'blur/redact makes PII unrecoverable: OCR finds nothing on the flattened image',
    async () => {
      const worker = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: resolve('src/renderer/public/tess'),
        gzip: true,
        cacheMethod: 'none',
        logger: () => undefined,
      });
      try {
        const decoded = decodePng(readFileSync(FIXTURE));
        expect(decoded.width).toBe(800);

        // original is detected (sanity)
        const origWords = await ocrWords(worker, FIXTURE);
        const origBoxes = detectPiiBoxes(origWords, decoded.width, decoded.height);
        expect(origBoxes.map((b) => b.type)).toEqual(
          expect.arrayContaining(['email', 'card', 'ipv4']),
        );

        // bake the detected regions as blur, plus an explicit redact over the card
        const annotations: Annotation[] = [
          ...origBoxes.map((b, i) => ({
            id: `b${i}`,
            type: 'blur' as const,
            color: 'ink' as const,
            x: b.rect.x,
            y: b.rect.y,
            w: b.rect.w,
            h: b.rect.h,
          })),
        ];
        const cardBox = origBoxes.find((b) => b.type === 'card')!;
        annotations.push({
          id: 'r1',
          type: 'redact',
          color: 'ink',
          ...cardBox.rect,
        });
        const flat = { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) };
        applyPrivacyRegions(flat, annotations);

        // pixels in each region differ substantially from the original
        for (const b of origBoxes) {
          const rx = Math.floor(b.rect.x * flat.width);
          const ry = Math.floor(b.rect.y * flat.height);
          const rw = Math.floor(b.rect.w * flat.width);
          const rh = Math.floor(b.rect.h * flat.height);
          let changed = 0;
          let total = 0;
          for (let y = ry; y < ry + rh; y += 2) {
            for (let x = rx; x < rx + rw; x += 2) {
              const i = (y * flat.width + x) * 4;
              total++;
              if (
                Math.abs(flat.data[i] - decoded.data[i]) > 24 ||
                Math.abs(flat.data[i + 1] - decoded.data[i + 1]) > 24
              )
                changed++;
            }
          }
          expect(changed / total).toBeGreaterThan(0.5);
        }

        // OCR over the flattened PNG finds no PII
        const flatBuf = encodePng(flat);
        const flatWords = await ocrWords(worker, flatBuf);
        const flatBoxes = detectPiiBoxes(flatWords, flat.width, flat.height);
        expect(flatBoxes).toHaveLength(0);
        const flatText = flatWords.map((w) => w.text).join(' ');
        expect(findPii(flatText)).toHaveLength(0);
      } finally {
        await worker.terminate();
      }
    },
    120_000,
  );
});
