import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/main/db/index.js';
import { createServer } from '../src/main/server/index.js';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

describe('legal routes', () => {
  it('serves LICENSE, THIRD_PARTY_NOTICES.txt and TRADEMARKS.md as text/plain, unauthenticated', async () => {
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: mkdtempSync(join(tmpdir(), 'kraeon-test-')), legalDir: REPO });
    await app.ready();
    for (const [route, file, needle] of [
      ['/legal/license', 'LICENSE', 'GNU AFFERO GENERAL PUBLIC LICENSE'],
      ['/legal/notices', 'THIRD_PARTY_NOTICES.txt', 'third-party software'],
      ['/legal/trademarks', 'TRADEMARKS.md', 'Wolfloop Technology'],
    ] as const) {
      const res = await app.inject({ method: 'GET', url: route });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/plain');
      expect(res.body).toContain(needle);
      expect(res.body.length).toBeGreaterThan(100);
      void file;
    }
    await app.close();
  });

  it('returns 404 when the legal files are missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kraeon-legal-empty-'));
    writeFileSync(join(dir, '.keep'), '');
    const db = openDatabase(':memory:');
    const app = await createServer({ db, dataDir: dir, legalDir: dir });
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/legal/license' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
