// Bundles the Chrome MV3 extension -> extension/dist
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'node:fs';

mkdirSync('extension/dist', { recursive: true });

for (const [entry, out] of [
  ['extension/src/background.ts', 'background.js'],
  ['extension/src/content.ts', 'content.js'],
  ['extension/src/guideme.ts', 'guideme.js'],
  ['extension/src/popup.ts', 'popup.js'],
]) {
  await build({
    entryPoints: [entry],
    outfile: `extension/dist/${out}`,
    bundle: true,
    format: 'iife',
    target: 'chrome110',
    logLevel: 'warning',
  });
}

cpSync('extension/manifest.json', 'extension/dist/manifest.json');
cpSync('extension/popup.html', 'extension/dist/popup.html');
console.log('extension/dist built');

if (existsSync('extension/icons')) {
  cpSync('extension/icons', 'extension/dist/icons', { recursive: true });
}
