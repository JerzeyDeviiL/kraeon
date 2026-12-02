/* eslint-disable */
// Capture screenshots of the four design-direction mockups.
// Usage: node design-options/capture.mjs   (from repo root)
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const DIR = resolve(import.meta.dirname);
const OUT = resolve(DIR, 'shots');
const OPTS = ['a-stationery', 'b-assembly', 'c-spectral', 'd-standard'];

const browser = await chromium.launch();

async function shot(file, params, w, h, name) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const url = pathToFileURL(resolve(DIR, file)).href + '?' + params;
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350); // let marker/rail JS settle
  await page.screenshot({ path: resolve(OUT, name) });
  await page.close();
  console.log('saved', name);
}

for (const opt of OPTS) {
  for (const theme of ['light', 'dark']) {
    for (const screen of ['library', 'editor']) {
      await shot(`${opt}.html`, `theme=${theme}&screen=${screen}`, 1440, 900, `${opt}-${screen}-${theme}.png`);
    }
  }
  await shot(`${opt}.html`, 'theme=light&screen=library', 1280, 800, `${opt}-library-light-1280.png`);
}

await browser.close();
console.log('DONE');
