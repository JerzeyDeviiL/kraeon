// Dev-only: run the app server without Electron (for extension/E2E testing).
// Usage: npx vite-node scripts/serve.ts [dbPath]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from '../src/main/db/index.js';
import { createServer, listen } from '../src/main/server/index.js';
import { getSetting, setSetting } from '../src/main/db/repo/settings.js';

const root = process.argv[2] ?? join(process.cwd(), '.artifacts', 'devdata');
mkdirSync(join(root, 'images'), { recursive: true });
const db = openDatabase(join(root, 'kraeon-dev.db'));
const app = await createServer({
  db,
  dataDir: join(root, 'data'),
  staticDir: join(process.cwd(), 'out', 'renderer'),
  corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
});
const preferred = Number(getSetting(db, 'server.port')) || 47821;
const { port, url } = await listen(app, preferred);
if (port !== preferred) setSetting(db, 'server.port', String(port));
console.log(`[serve] ${url} (db: ${join(root, 'kraeon-dev.db')})`);
