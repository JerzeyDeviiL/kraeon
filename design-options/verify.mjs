/* eslint-disable */
// Verify the four design-direction mockups: DOM structure, fonts, overflow,
// contrast, marker placement, interactivity, and screenshot pixel stats.
// Usage: node design-options/verify.mjs   (run capture.mjs first for pixel stats)
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readdirSync, readFileSync, existsSync } from 'node:fs';

const DIR = resolve(import.meta.dirname);
const SHOTS = resolve(DIR, 'shots');

const OPTS = {
  'a-stationery': {
    fonts: ['Hanken Grotesk', 'Zen Kaku Gothic New', 'JetBrains Mono'],
    bg: { light: [245, 246, 243], dark: [20, 21, 24] },
    accent: { light: [35, 70, 184], dark: [126, 155, 255] },
    defaultTheme: 'light',
  },
  'b-assembly': {
    fonts: ['Schibsted Grotesk', 'JetBrains Mono'],
    bg: { light: [255, 255, 255], dark: [14, 14, 14] },
    accent: { light: [255, 212, 0], dark: [255, 212, 0] },
    defaultTheme: 'light',
  },
  'c-spectral': {
    fonts: ['Geist', 'Geist Mono'],
    bg: { light: [238, 238, 236], dark: [18, 19, 21] },
    accent: { light: [70, 82, 214], dark: [140, 155, 255] },
    defaultTheme: 'dark',
  },
  'd-standard': {
    fonts: ['Inter', 'JetBrains Mono'],
    bg: { light: [255, 255, 255], dark: [11, 11, 15] },
    accent: { light: [79, 70, 229], dark: [139, 133, 255] },
    defaultTheme: 'light',
  },
};

const problems = [];
const notes = [];
function fail(msg) { problems.push(msg); }
function note(msg) { notes.push(msg); }

const browser = await chromium.launch();

// ---------- DOM-side checks for one page state ----------
async function checkPage(opt, theme, screen, w, h) {
  const cfg = OPTS[opt];
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const url = pathToFileURL(resolve(DIR, `${opt}.html`)).href + `?theme=${theme}&screen=${screen}`;
  const tag = `${opt} ${screen} ${theme} @${w}`;
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    // force-load expected families so "unused on this screen" != "missing"
    await page.evaluate(async (families) => {
      await Promise.all(families.map(f => document.fonts.load('12px "' + f + '"').catch(() => null)));
    }, cfg.fonts);
    await page.waitForTimeout(300);

    const r = await page.evaluate(() => {
      const out = { fonts: [], bg: '', problems: [], contrast: [], overflow: [], marker: null, rail: null, counts: {} };

      // fonts actually loaded
      const loaded = new Set();
      document.fonts.forEach(f => { if (f.status === 'loaded') loaded.add(f.family.replace(/"/g, '')); });
      out.fonts = [...loaded];

      // theme applied?
      out.bg = getComputedStyle(document.body).backgroundColor;
      out.themeAttr = document.documentElement.getAttribute('data-theme');

      // horizontal overflow anywhere
      const de = document.documentElement;
      if (de.scrollWidth > window.innerWidth + 1) out.problems.push(`doc scrollWidth ${de.scrollWidth} > ${window.innerWidth}`);
      if (document.body.scrollWidth > window.innerWidth + 1) out.problems.push(`body scrollWidth ${document.body.scrollWidth}`);
      const main = document.querySelector('.main');
      if (main && main.scrollWidth > main.clientWidth + 1) out.problems.push(`.main h-overflow ${main.scrollWidth}>${main.clientWidth}`);

      // elements sticking out of viewport horizontally
      const vw = window.innerWidth;
  const offenders = [];
      document.querySelectorAll('body *').forEach(el => {
        if (el.closest('.marker') || el.closest('.sr')) return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return;
        if (rect.right > vw + 2 || rect.left < -2) {
          const cls = typeof el.className === 'string' ? el.className : '';
          offenders.push(`${el.tagName.toLowerCase()}.${cls.split(' ')[0]} L${Math.round(rect.left)} R${Math.round(rect.right)}`);
        }
      });
      out.overflow = offenders.slice(0, 8);

      // contrast of chrome text (skip fake screenshot internals + markers)
      function parseRGB(s) {
        const m = s.match(/[\d.]+/g); if (!m) return null;
        return [+m[0], +m[1], +m[2]];
      }
      function lum(c) {
        const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
      }
      // effective background: composite translucent layers over ancestors
      function effBg(el) {
        const layers = [];
        let n = el, base = null;
        while (n) {
          const bg = getComputedStyle(n).backgroundColor;
          const m = bg && bg.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/);
          if (m) {
            const r = +m[1], g = +m[2], b = +m[3], a = m[4] === undefined ? 1 : +m[4];
            if (a > 0) {
              if (a >= 1) { base = [r, g, b]; break; }
              layers.push([r, g, b, a]);
            }
          }
          if (n === document.body) break;
          n = n.parentElement;
        }
        if (!base) base = [255, 255, 255];
        let br = base[0], bg2 = base[1], bb = base[2];
        for (let i = layers.length - 1; i >= 0; i--) {
          const L = layers[i];
          br = L[0] * L[3] + br * (1 - L[3]);
          bg2 = L[1] * L[3] + bg2 * (1 - L[3]);
          bb = L[2] * L[3] + bb * (1 - L[3]);
        }
        return `rgb(${Math.round(br)}, ${Math.round(bg2)}, ${Math.round(bb)})`;
      }
      const seen = new Set();
      document.querySelectorAll('body *').forEach(el => {
        if (el.closest('.marker') || el.closest('.sr') || el.closest('.shot')) return;
        const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (!hasText) return;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return;
        const fg = parseRGB(cs.color), bg = parseRGB(effBg(el));
        if (!fg || !bg) return;
        const lf = lum(fg), lb = lum(bg);
        const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
        if (ratio < 4.5) {
          const cls = typeof el.className === 'string' ? el.className : el.tagName;
          const key = cls + '|' + cs.color + '|' + effBg(el);
          if (!seen.has(key)) {
            seen.add(key);
            out.contrast.push({ sel: `${el.tagName.toLowerCase()}.${String(cls).split(' ')[0]}`, text: el.textContent.trim().slice(0, 34), fg: cs.color, bg: effBg(el), ratio: +ratio.toFixed(2), fs: cs.fontSize });
          }
        }
      });
      out.contrast.sort((a, b) => a.ratio - b.ratio);
      out.contrast = out.contrast.slice(0, 15);

      // marker placement (editor only): marker box == button box; badges must clear text
      const mk = document.getElementById('marker');
      const tgt = document.querySelector('.fa-newreport');
      const shot = document.querySelector('.shot');
      if (mk && tgt && shot) {
        const m = mk.getBoundingClientRect(), t = tgt.getBoundingClientRect();
        const visible = t.width > 0 && m.width > 0;
        out.marker = visible ? {
          dx: +(m.left - t.left).toFixed(1), dy: +(m.top - t.top).toFixed(1),
          dw: +(m.width - t.width).toFixed(1), dh: +(m.height - t.height).toFixed(1),
        } : null;
        if (visible) {
          const rng = document.createRange();
          rng.selectNodeContents(tgt);
          const tr = rng.getBoundingClientRect();
          const hits = [];
          document.querySelectorAll('.mk-stamp,.mk-badge,.mk-tag').forEach(b => {
            const r = b.getBoundingClientRect();
            const hit = !(r.right <= tr.left || r.left >= tr.right || r.bottom <= tr.top || r.top >= tr.bottom);
            if (hit) hits.push(b.className);
          });
          // A's small edge ring must also clear the label (B/D rings enclose the button by design)
          const ring = mk.querySelector('.mk-ring');
          if (ring && ring.getBoundingClientRect().width <= 20) {
            const r = ring.getBoundingClientRect();
            const hit = !(r.right <= tr.left || r.left >= tr.right || r.bottom <= tr.top || r.top >= tr.bottom);
            if (hit) hits.push('mk-ring');
          }
          out.marker.badgeHits = hits;
          // badge/tag must sit fully inside the shot frame (not clipped by overflow:hidden)
          const s = shot.getBoundingClientRect();
          out.marker.badgeClipped = [...document.querySelectorAll('.mk-stamp,.mk-badge,.mk-tag')].filter(b => {
            const r = b.getBoundingClientRect();
            return r.left < s.left - 0.5 || r.right > s.right + 0.5 || r.top < s.top - 0.5 || r.bottom > s.bottom + 0.5;
          }).map(b => b.className);
          // C: crosshair lines must keep a gap around the button
          const cross = document.getElementById('mkCross');
          if (cross) {
            out.marker.crossHits = [...cross.querySelectorAll('line')].filter(l => {
              const r = l.getBoundingClientRect();
              return !(r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom);
            }).length;
          }
        }
      }

      // rail (spectral): selected accent tick must not overlap the title text
      const rail = document.querySelector('svg.rail-svg');
      if (rail) {
        out.rail = { lines: rail.querySelectorAll('line').length, w: rail.getAttribute('width'), h: rail.getAttribute('height') };
        const selTitle = document.querySelector('.step.selected .stitle');
        if (selTitle) {
          const tr2 = document.createRange(); tr2.selectNodeContents(selTitle);
          const textR = tr2.getBoundingClientRect();
          out.rail.tickHits = [...rail.querySelectorAll('line')].filter(l => {
            const r = l.getBoundingClientRect();
            return !(r.right <= textR.left || r.left >= textR.right || r.bottom <= textR.top || r.top >= textR.bottom);
          }).map(l => ({ sw: l.getAttribute('stroke-width'), x1: l.getAttribute('x1'), x2: l.getAttribute('x2'), y1: l.getAttribute('y1'), y2: l.getAttribute('y2') }));
        }
      }

      // step titles: max 2 lines each (count distinct line tops, not inline fragments)
      out.stepLines = [...document.querySelectorAll('.steps .step .stitle, #stepsList .step .stitle')].map(el => {
        const rg = document.createRange(); rg.selectNodeContents(el);
        const tops = [...rg.getClientRects()].map(r => Math.round(r.top)).sort((a, b) => a - b);
        let lines = 0, last = -999;
        tops.forEach(t => { if (t - last > 3) { lines++; last = t; } });
        return lines;
      });
      // nav footer note: single line
      const ln = document.querySelector('.local-note');
      if (ln) {
        const rg3 = document.createRange(); rg3.selectNodeContents(ln);
        out.localNoteLines = rg3.getClientRects().length;
      }

      // counts
      out.counts.rows = document.querySelectorAll('.tbl tbody tr').length;
      out.counts.steps = document.querySelectorAll('#stepsList .step, .steps .step').length;
      out.counts.navItems = document.querySelectorAll('.nav-item').length;

      // actions cell must be a real table cell spanning to the table's right edge
      const actsTd = document.querySelector('.tbl tbody tr .acts');
      const tbl = document.querySelector('.tbl');
      if (actsTd && tbl) {
        const ar = actsTd.getBoundingClientRect(), tr3 = tbl.getBoundingClientRect();
        out.actsSpan = +(tr3.right - ar.right).toFixed(1);
        out.actsBorder = getComputedStyle(actsTd).borderBottomWidth;
      }
      return out;
    });

    // report
    const expBg = cfg.bg[theme];
    const gotBg = r.bg.match(/[\d.]+/g)?.map(Number) || [];
    const bgOK = expBg.every((v, i) => Math.abs(gotBg[i] - v) < 3);
    if (!bgOK) fail(`${tag}: body bg ${r.bg} != expected ~${expBg}`);
    if (r.themeAttr !== theme) fail(`${tag}: data-theme=${r.themeAttr} != ${theme}`);

    for (const f of cfg.fonts) {
      const want = f.toLowerCase().replace(/\s+/g, ' ').trim();
      const ok = r.fonts.some(x => x.toLowerCase().replace(/\s+/g, ' ').trim() === want);
      if (!ok) fail(`${tag}: font "${f}" not loaded (loaded: ${r.fonts.join(', ')})`);
    }
    for (const p of r.problems) fail(`${tag}: ${p}`);
    for (const o of r.overflow) fail(`${tag}: element overflows viewport: ${o}`);
    for (const c of r.contrast) fail(`${tag}: contrast ${c.ratio}:1 "${c.text}" (${c.sel}, ${c.fg} on ${c.bg}, ${c.fs})`);
    if (screen === 'editor' && r.marker) {
      const m = r.marker;
      if (!m || Math.abs(m.dx) > 2 || Math.abs(m.dy) > 2 || Math.abs(m.dw) > 2 || Math.abs(m.dh) > 2) {
        fail(`${tag}: marker box != button box ${JSON.stringify(m)}`);
      } else if (m.badgeHits && m.badgeHits.length) {
        fail(`${tag}: marker badge covers button text: ${m.badgeHits.join(',')}`);
      } else if (m.crossHits) {
        fail(`${tag}: crosshair crosses button on ${m.crossHits} line(s)`);
      } else if (m.badgeClipped && m.badgeClipped.length) {
        fail(`${tag}: marker badge clipped by shot edge: ${m.badgeClipped.join(',')}`);
      }
    }
    if (opt === 'c-spectral' && screen === 'editor') {
      if (!r.rail || r.rail.lines < 10) fail(`${tag}: rail missing/thin ${JSON.stringify(r.rail)}`);
      if (r.rail && r.rail.tickHits && r.rail.tickHits.length) fail(`${tag}: rail tick overlaps title text ${JSON.stringify(r.rail.tickHits)}`);
    }
    if (screen === 'editor' && r.stepLines && r.stepLines.some(n => n > 2)) {
      fail(`${tag}: step title wraps >2 lines: ${JSON.stringify(r.stepLines)}`);
    }
    if (r.localNoteLines && r.localNoteLines > 1) fail(`${tag}: local-note wraps to ${r.localNoteLines} lines`);
    if (screen === 'library' && r.counts.rows !== 8) fail(`${tag}: ${r.counts.rows} table rows != 8`);
    if (screen === 'library' && r.actsSpan !== undefined && (r.actsSpan > 10 || parseFloat(r.actsBorder) === 0)) {
      fail(`${tag}: actions cell not spanning table (gap ${r.actsSpan}px, border ${r.actsBorder})`);
    }
    if (screen === 'editor' && r.counts.steps !== 9) fail(`${tag}: ${r.counts.steps} steps != 9`);
    if (r.counts.navItems < 4) fail(`${tag}: ${r.counts.navItems} nav items < 4`);
  } catch (e) {
    fail(`${tag}: EXCEPTION ${e.message}`);
  }
  await page.close();
}

// ---------- interactivity spot check (one per option) ----------
async function checkInteractive(opt) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const tag = `${opt} interactive`;
  try {
    await page.goto(pathToFileURL(resolve(DIR, `${opt}.html`)).href + '?theme=light', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);

    // library -> editor via first guide row
    await page.click('[data-goto-editor]');
    await page.waitForTimeout(120);
    const ed = await page.evaluate(() => {
      const sec = document.querySelector('[data-screen-view="editor"]');
      const lib = document.querySelector('[data-screen-view="library"]');
      const mk = document.getElementById('marker');
      const tgt = document.querySelector('.fa-newreport');
      const shot = document.querySelector('.shot');
      const m = mk.getBoundingClientRect(), t = tgt.getBoundingClientRect();
      return {
        editorVisible: sec && !sec.hidden,
        libraryHidden: lib && lib.hidden,
        boxDiff: [+(m.left - t.left).toFixed(1), +(m.top - t.top).toFixed(1), +(m.width - t.width).toFixed(1), +(m.height - t.height).toFixed(1)],
        mkPos: [Math.round(m.left), Math.round(m.top)],
        btnPos: [Math.round(t.left), Math.round(t.top)],
      };
    });
    if (!ed.editorVisible || !ed.libraryHidden) fail(`${tag}: screen switch failed ${JSON.stringify(ed)}`);
    if (ed.boxDiff.some(d => Math.abs(d) > 2)) fail(`${tag}: marker after nav off button box ${JSON.stringify(ed.boxDiff)}`);

    // back to library via nav
    await page.click('[data-nav-screen="library"]');
    await page.waitForTimeout(80);
    const libVisible = await page.evaluate(() => !document.querySelector('[data-screen-view="library"]').hidden);
    if (!libVisible) fail(`${tag}: nav back to library failed`);

    // theme toggle
    await page.click('#themeToggle');
    await page.waitForTimeout(80);
    const th = await page.evaluate(() => ({
      attr: document.documentElement.getAttribute('data-theme'),
      pressed: document.getElementById('themeToggle').getAttribute('aria-pressed'),
    }));
    if (th.attr !== 'dark' || th.pressed !== 'true') fail(`${tag}: theme toggle -> ${JSON.stringify(th)}`);
  } catch (e) {
    fail(`${tag}: EXCEPTION ${e.message}`);
  }
  await page.close();
}

// ---------- pixel stats for captured PNGs ----------
async function pixelStats() {
  const files = readdirSync(SHOTS).filter(f => f.endsWith('.png'));
  if (!files.length) { note('no PNGs in shots/ — run capture.mjs first'); return; }
  for (const f of files.sort()) {
    const opt = f.replace(/-(library|editor)-(light|dark)(-1280)?\.png$/, '');
    const theme = f.includes('-dark') ? 'dark' : 'light';
    const cfg = OPTS[opt];
    if (!cfg) { note(`pixel ${f}: unknown opt`); continue; }
    const b64 = readFileSync(resolve(SHOTS, f)).toString('base64');
    const pg = await browser.newPage();
    await pg.goto('about:blank');
    const st = await pg.evaluate(async ({ data, accent }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let lumSum = 0, n = 0; const colors = new Set(); let accentN = 0;
      for (let i = 0; i < d.length; i += 16) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        lumSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; n++;
        colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
        if (Math.abs(r - accent[0]) < 60 && Math.abs(g - accent[1]) < 60 && Math.abs(b - accent[2]) < 60) accentN++;
      }
      return { w: img.width, h: img.height, lum: +(lumSum / n).toFixed(3), colors: colors.size, accent: accentN };
    }, { data: b64, accent: cfg.accent[theme] });
    const wantLum = theme === 'dark' ? st.lum < 0.35 : st.lum > 0.55;
    const dimOk = f.includes('-1280') ? (st.w === 1280 && st.h === 800) : (st.w === 1440 && st.h === 900);
    if (!dimOk) fail(`pixel ${f}: dims ${st.w}x${st.h}`);
    if (!wantLum) fail(`pixel ${f}: luminance ${st.lum} looks wrong for ${theme}`);
    if (st.colors < 30) fail(`pixel ${f}: only ${st.colors} distinct colors — possibly blank/broken`);
    if (st.accent < 30) note(`pixel ${f}: only ${st.accent} accent-ish px (expected some)`);
    console.log(`  px ${f}: ${st.w}x${st.h} lum=${st.lum} colors=${st.colors} accentPx=${st.accent}`);
    await pg.close();
  }
}

// ---------- run ----------
for (const opt of Object.keys(OPTS)) {
  for (const theme of ['light', 'dark']) {
    for (const screen of ['library', 'editor']) {
      await checkPage(opt, theme, screen, 1440, 900);
    }
    await checkPage(opt, theme, 'library', 1280, 800);
    await checkPage(opt, theme, 'editor', 1280, 800);
  }
  await checkInteractive(opt);
}
await pixelStats();
await browser.close();

console.log('\n===== NOTES =====');
notes.forEach(n => console.log('  ~', n));
console.log('===== PROBLEMS =====');
if (!problems.length) console.log('  none');
problems.forEach(p => console.log('  ✗', p));
console.log(`\n${problems.length} problem(s), ${notes.length} note(s)`);
process.exit(problems.length ? 1 : 0);
