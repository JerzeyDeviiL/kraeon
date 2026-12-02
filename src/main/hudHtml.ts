// Shared pill HUD used by the video recorder and the desktop capture HUD.
// Frameless transparent window; the pill is a rounded --rail surface with a
// soft shadow. No scrollbars ever (html,body overflow:hidden, transparent bg).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { screen } from 'electron';
import type { BrowserWindow } from 'electron';

const SVG = (inner: string) =>
  `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

const ICONS = {
  pause: SVG('<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>'),
  play: SVG('<polygon points="6 3 20 12 6 21 6 3"/>'),
  restart: SVG('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'),
  discard: SVG('<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>'),
  finish: SVG('<rect width="18" height="18" x="3" y="3" rx="2"/>'),
};

// HUD windows load data: URLs, so the app's bundled fonts are unavailable.
// Embed the latin variable woff2 from the built renderer assets once.
let fontCssCache: string | null = null;
export function hudFontCss(): string {
  if (fontCssCache !== null) return fontCssCache;
  try {
    const assetsDir = join(__dirname, '../renderer/assets');
    const file = readdirSync(assetsDir).find(
      (f) => f.startsWith('archivo-latin-wght-normal-') && f.endsWith('.woff2'),
    );
    if (!file) throw new Error('font not found');
    const b64 = readFileSync(join(assetsDir, file)).toString('base64');
    fontCssCache = `@font-face{font-family:'Archivo Variable';font-weight:100 900;font-style:normal;font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2')}`;
  } catch {
    fontCssCache = '';
  }
  return fontCssCache;
}

export function hudHtml(opts: { steps?: boolean; action?: string; fontCss?: string }): string {
  const steps = opts.steps
    ? '<span id="n" class="steps">0 steps</span>'
    : '';
  return `<!doctype html><html><head><style>
${opts.fontCss ?? ''}
html,body{margin:0;padding:0;overflow:hidden;background:transparent;height:100%}
body{font-family:'Archivo Variable',system-ui,sans-serif;display:flex;align-items:center;justify-content:center}
.pill{display:flex;align-items:center;gap:8px;height:34px;padding:0 8px 0 12px;background:#1E2A36;color:#E9E4D8;border-radius:999px;box-shadow:3px 3px 0 rgba(8,12,18,.4);user-select:none;-webkit-app-region:drag;font-size:12px;font-weight:600;white-space:nowrap}
.dot{width:9px;height:9px;border-radius:50%;background:#C8372D;flex:none;animation:pulse 1.6s ease-in-out infinite}
.dot.paused{background:#B7791F;animation:none}
@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.8)}}
@media (prefers-reduced-motion:reduce){.dot{animation:none}}
#t{font-variant-numeric:tabular-nums;letter-spacing:.02em}
.steps{color:#B9B2A2;font-weight:500}
.div{width:1px;height:18px;background:rgba(233,228,216,.22);flex:none}
button{display:flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;background:none;border:none;color:inherit;border-radius:999px;cursor:pointer;-webkit-app-region:no-drag;transition:background .12s ease-out}
button:hover{background:rgba(233,228,216,.12)}
button.danger:hover{background:rgba(200,55,45,.25);color:#F0A79F}
</style></head><body>
<div class="pill">
  <span class="dot" id="dot"></span>
  <span id="t">0:00</span>${steps}
  <span class="div"></span>
  <button id="pauseBtn" data-a="pause" title="Pause" aria-label="Pause">${ICONS.pause}</button>
  <button data-a="restart" title="Restart" aria-label="Restart">${ICONS.restart}</button>
  <button class="danger" data-a="discard" title="Discard" aria-label="Discard">${ICONS.discard}</button>
  <button data-a="finish" title="Finish" aria-label="Finish">${ICONS.finish}</button>
</div>
<script>
  const PAUSE='${ICONS.pause}', PLAY='${ICONS.play}';
  const ACT='${opts.action ?? 'hudAction'}';
  document.getElementById('pauseBtn').innerHTML=PAUSE;
  for (const b of document.querySelectorAll('button')) b.onclick = () => window.kraeon[ACT](b.dataset.a);
  window.kraeon.onHudUpdate((d) => {
    document.getElementById('t').textContent = d.time;
    document.getElementById('dot').className = 'dot' + (d.paused ? ' paused' : '');
    const pb = document.getElementById('pauseBtn');
    pb.innerHTML = d.paused ? PLAY : PAUSE;
    const lbl = d.paused ? 'Resume' : 'Pause';
    pb.title = lbl;
    pb.setAttribute('aria-label', lbl);
    const n = document.getElementById('n');
    if (n) n.textContent = (d.steps ?? 0) + ' steps';
  });
</script></body></html>`;
}

// Create a frameless HUD window sized to the pill; called after load to
// measure and shrink the window so nothing clips (shadow margin included).
export async function fitHudWindow(win: BrowserWindow, pad = 8): Promise<void> {
  try {
    const size = await win.webContents.executeJavaScript(
      `({w:document.querySelector('.pill').offsetWidth,h:document.querySelector('.pill').offsetHeight})`,
    );
    if (size && size.w > 0 && size.h > 0) win.setContentSize(size.w + pad, size.h + pad);
  } catch { /* keep default size */ }
}

// Anchor a HUD window to the top-right of the primary display's work area.
export function placeHudTopRight(win: BrowserWindow, yOffset: number): void {
  const { workArea } = screen.getPrimaryDisplay();
  const b = win.getBounds();
  win.setPosition(workArea.x + workArea.width - b.width - 16, workArea.y + yOffset);
}
