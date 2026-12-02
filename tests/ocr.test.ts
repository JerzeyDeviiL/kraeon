import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorker, OEM } from 'tesseract.js';
import { detectPiiBoxes, wordsFromPage } from '../src/shared/pii.js';

// Real OCR against a generated image (tests/fixtures/pii.png) using only the
// locally bundled eng traineddata — no network.
describe('OCR + PII detection', () => {
  it(
    'finds an email and a credit card on a generated image',
    async () => {
      const worker = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: resolve('src/renderer/public/tess'),
        gzip: true,
        cacheMethod: 'none',
        logger: () => undefined,
      });
      try {
        const res = await worker.recognize(resolve('tests/fixtures/pii.png'), {}, { blocks: true });
        const words = wordsFromPage(res.data);
        expect(words.length).toBeGreaterThan(8);
        // fixture is 800x300
        const boxes = detectPiiBoxes(words, 800, 300);
        const types = boxes.map((b) => b.type);
        expect(types).toContain('email');
        expect(types).toContain('card');
        expect(types).toContain('ipv4');
        const email = boxes.find((b) => b.type === 'email')!;
        expect(email.text).toContain('ada.lovelace@example.com');
        // top third of the image, plausible normalized rect
        expect(email.rect.y).toBeGreaterThan(0);
        expect(email.rect.y).toBeLessThan(0.35);
        expect(email.rect.w).toBeGreaterThan(0.2);
      } finally {
        await worker.terminate();
      }
    },
    120_000,
  );
});
