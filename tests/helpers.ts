import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { openDatabase, type DB } from '../src/main/db/index.js';
import { createServer } from '../src/main/server/index.js';

export interface TestApp {
  app: FastifyInstance;
  db: DB;
  dataDir: string;
}

export async function makeApp(): Promise<TestApp> {
  const dir = mkdtempSync(join(tmpdir(), 'kraeon-test-'));
  const db = openDatabase(':memory:');
  const app = await createServer({ db, dataDir: dir });
  await app.ready();
  return { app, db, dataDir: dir };
}

export async function doSetup(app: FastifyInstance): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: { name: 'Owner', email: 'owner@test.dev', password: 'password123', workspaceName: 'WS' },
  });
  if (res.statusCode !== 200) throw new Error(`setup failed: ${res.body}`);
  return (res.json() as { token: string }).token;
}

export function auth(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}
