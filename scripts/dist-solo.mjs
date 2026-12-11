// Builds the Solo (single-user) edition installer.
// Same appId/productName/install dir as Team — installing one replaces the
// other and keeps the shared data folder. KRAEON_EDITION is baked into the
// main bundle by electron.vite.config.ts at build time.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const isWin = process.platform === 'win32';
const env = { ...process.env, KRAEON_EDITION: 'solo' };

const run = (cmd) => {
  const r = spawnSync(cmd, { shell: true, stdio: 'inherit', env });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// ${version}/${ext} are electron-builder macros — keep them literal for the
// shell (single quotes on POSIX, double quotes on cmd.exe).
const artifactArg = isWin
  ? '-c.nsis.artifactName="Kraeon Solo Setup ${version}.${ext}"'
  : "-c.nsis.artifactName='Kraeon Solo Setup ${version}.${ext}'";

run('npm run notices');
run('npm run build'); // typecheck + electron-vite build (picks up KRAEON_EDITION)
run('npm run build:extension');
run(`electron-builder --win ${artifactArg}`);
console.log(`Solo installer: release/Kraeon Solo Setup ${version}.exe`);
