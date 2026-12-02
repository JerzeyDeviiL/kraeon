// Renders build/icon.svg -> build/icon-*.png, build/icon.ico, extension/icons/*
// The .ico uses BMP/DIB entries (resedit-compatible; PNG ICOs are not).
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';

const svg = readFileSync('build/icon.svg', 'utf8');
const b64 = Buffer.from(svg).toString('base64');
const browser = await chromium.launch();
const page = await browser.newPage();

async function renderPng(size) {
  return Buffer.from(await page.evaluate(async ([b64, size]) => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = size;
    c.getContext('2d').drawImage(img, 0, 0, size, size);
    return c.toDataURL('image/png').split(',')[1];
  }, [b64, size]), 'base64');
}

async function renderPixels(size) {
  return Buffer.from(await page.evaluate(async ([b64, size]) => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    const d = g.getImageData(0, 0, size, size).data;
    return Array.from(d);
  }, [b64, size]));
}

function dibIcon(size, rgba) {
  const maskRow = Math.ceil(size / 32) * 4;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);      // XOR + AND height
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 20);
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcRow = (size - 1 - y) * size * 4; // bottom-up
    for (let x = 0; x < size; x++) {
      const s = srcRow + x * 4, d = (y * size + x) * 4;
      xor[d] = rgba[s + 2]; xor[d + 1] = rgba[s + 1]; xor[d + 2] = rgba[s]; xor[d + 3] = rgba[s + 3];
    }
  }
  const and = Buffer.alloc(maskRow * size, 0);
  // fully transparent pixels -> AND bit 1
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (rgba[(size - 1 - y) * size * 4 + x * 4 + 3] < 128) {
        and[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, and]);
}

mkdirSync('build', { recursive: true });
mkdirSync('extension/icons', { recursive: true });

for (const s of [16, 32, 48, 128, 256, 512]) {
  writeFileSync(`build/icon-${s}.png`, await renderPng(s));
  if ([16, 32, 48, 128].includes(s)) writeFileSync(`extension/icons/icon${s}.png`, await renderPng(s));
}

const icoSizes = [16, 24, 32, 48, 64, 128, 256];
const images = [];
for (const s of icoSizes) images.push(dibIcon(s, await renderPixels(s)));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(icoSizes.length, 4);
let off = 6 + 16 * icoSizes.length;
const entries = icoSizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(s >= 256 ? 0 : s, 0); e.writeUInt8(s >= 256 ? 0 : s, 1);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(images[i].length, 8); e.writeUInt32LE(off, 12);
  off += images[i].length;
  return e;
});
writeFileSync('build/icon.ico', Buffer.concat([header, ...entries, ...images]));
await browser.close();
console.log('icons rendered');
