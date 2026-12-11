import { BrowserWindow, ClipboardItem, clipboard, desktopCapturer, dialog, globalShortcut, screen, session } from 'electron';
import { writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { ipcHandle, ipcOn, registerAuxSender } from './ipcGuard.js';
import type { DB } from './db/index.js';
import { getSetting } from './db/repo/settings.js';
import { fitHudWindow, hudFontCss, hudHtml, placeHudTopRight } from './hudHtml.js';

// Video recording support: capture-source listing, a content-protected HUD
// window (same pattern as desktop capture), Ctrl+Alt+P pause toggle, a
// per-display countdown overlay, PDF export via printToPDF, save dialogs.

let videoHud: BrowserWindow | null = null;
let mainWin: (() => BrowserWindow | null) | null = null;
let pendingSourceId: string | null = null;
let pendingAudio = false;
let countdownWins: BrowserWindow[] = [];
let countdownActive = false;

export async function openVideoHud(): Promise<void> {
  if (videoHud && !videoHud.isDestroyed()) return;
  videoHud = new BrowserWindow({
    width: 240,
    height: 52,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    focusable: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  registerAuxSender(videoHud);
  videoHud.setContentProtection(true);
  videoHud.setAlwaysOnTop(true, 'screen-saver');
  placeHudTopRight(videoHud, 60);
  try {
    await videoHud.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(hudHtml({ action: 'videoHudAction', fontCss: hudFontCss() }))}`,
    );
    if (videoHud.isDestroyed()) return;
    await fitHudWindow(videoHud);
    placeHudTopRight(videoHud, 60);
  } catch { /* window closed mid-load */ }
  videoHud.on('closed', () => { videoHud = null; });
  globalShortcut.register('Control+Alt+P', () => sendControl('pause'));
}

function restoreMainWindow(): void {
  const w = mainWin?.();
  if (w && !w.isDestroyed()) {
    if (w.isMinimized()) w.restore();
    w.focus();
  }
}

export function closeVideoHud(): void {
  if (videoHud && !videoHud.isDestroyed()) videoHud.destroy();
  videoHud = null;
  try { globalShortcut.unregister('Control+Alt+P'); } catch { /* noop */ }
  restoreMainWindow();
}

export function updateVideoHud(time: string, paused: boolean): void {
  if (videoHud && !videoHud.isDestroyed()) {
    videoHud.webContents.send('hud:update', { time, steps: 0, paused });
  }
}

function sendControl(action: string): void {
  const w = mainWin?.();
  if (w && !w.isDestroyed()) w.webContents.send('video:control', action);
}

export function isVideoHudOpen(): boolean {
  return !!(videoHud && !videoHud.isDestroyed());
}

// ---------- countdown overlay ----------

function countdownHtml(seconds: number, fontCss: string): string {
  return `<!doctype html><html><head><style>
${fontCss}
html,body{margin:0;padding:0;height:100%;overflow:hidden;background:transparent}
#bg{position:fixed;inset:0;background:rgba(16,20,26,.55);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font-family:'Archivo Variable',system-ui,sans-serif}
#n{font-size:180px;font-weight:650;line-height:1;color:#F6F3EC;font-variant-numeric:tabular-nums}
.cap{font-size:15px;font-weight:600;color:rgba(246,243,236,.85)}
.hint{font-size:12px;font-weight:500;color:rgba(246,243,236,.55);letter-spacing:.04em}
</style></head><body>
<div id="bg"><div id="n">${seconds}</div><div class="cap">Recording starts in…</div><div class="hint">Esc to cancel</div></div>
<script>
  const el = document.getElementById('n');
  window.kraeon.video.onCountdownTick(({ n }) => {
    el.textContent = String(n);
    el.animate(
      [{ transform: 'scale(1.18)', opacity: 0.35 }, { transform: 'scale(1)', opacity: 1 }],
      { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1)' },
    );
  });
</script></body></html>`;
}

// Minimize the main window and cover every display with a dimmed countdown.
// Resolves {ok:true} when counting finished, {ok:false,cancelled:true} on Esc.
function runCountdown(seconds: number): Promise<{ ok: boolean; cancelled?: boolean }> {
  if (countdownActive) return Promise.resolve({ ok: false, cancelled: true });
  countdownActive = true;
  const win = mainWin?.();
  if (win && !win.isDestroyed() && !win.isMinimized()) win.minimize();

  const html = countdownHtml(seconds, hudFontCss());
  countdownWins = screen.getAllDisplays().map((d) => {
    const w = new BrowserWindow({
      x: d.bounds.x,
      y: d.bounds.y,
      width: d.bounds.width,
      height: d.bounds.height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        sandbox: true,
      },
    });
    w.setContentProtection(true);
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setIgnoreMouseEvents(true);
    void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    w.on('closed', () => { countdownWins = countdownWins.filter((x) => x !== w); });
    return w;
  });

  return new Promise((resolve) => {
    let remaining = seconds;
    let settled = false;
    const sendTick = (n: number) => {
      for (const w of countdownWins) {
        if (!w.isDestroyed()) w.webContents.send('video:countdown-tick', { n });
      }
    };
    const finish = (cancelled: boolean) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      try { globalShortcut.unregister('Escape'); } catch { /* noop */ }
      for (const w of countdownWins) if (!w.isDestroyed()) w.destroy();
      countdownWins = [];
      countdownActive = false;
      if (cancelled) {
        restoreMainWindow();
        resolve({ ok: false, cancelled: true });
      } else {
        // let the overlays fully leave the screen before recording starts
        setTimeout(() => resolve({ ok: true }), 150);
      }
    };
    const timer = setInterval(() => {
      remaining -= 1;
      if (remaining < 1) finish(false);
      else sendTick(remaining);
    }, 1000);
    // first tick after the pages have had a moment to attach their listener
    setTimeout(() => sendTick(seconds), 60);
    try {
      globalShortcut.register('Escape', () => finish(true));
    } catch { /* Esc unavailable — countdown still completes */ }
  });
}

export function registerVideoIpc(_db: DB, getWindow: () => BrowserWindow | null): void {
  mainWin = getWindow;

  // getDisplayMedia requests resolve against the source chosen in the picker.
  session.defaultSession.setDisplayMediaRequestHandler((_req, callback) => {
    void desktopCapturer
      .getSources({ types: ['screen', 'window'] })
      .then((srcs) => {
        const s = srcs.find((x) => x.id === pendingSourceId) ?? srcs[0];
        if (pendingAudio && process.platform === 'win32') {
          try {
            callback({ video: s, audio: 'loopback' });
            return;
          } catch { /* fall through */ }
        }
        callback({ video: s });
      })
      .catch(() => callback({}));
  });

  ipcHandle('video:pick', (_e, sourceId: string, audio: boolean) => {
    pendingSourceId = sourceId;
    pendingAudio = !!audio;
  });

  ipcHandle('video:countdown', (_e, seconds: number) => runCountdown(seconds));

  ipcHandle('video:sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 200 },
      fetchWindowIcons: true,
    });
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen') ? 'screen' : 'window',
      thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
    }));
  });

  ipcHandle('video:hudOpen', () => openVideoHud());
  ipcHandle('video:hudClose', () => closeVideoHud());
  ipcHandle('video:hudUpdate', (_e, d: { time: string; paused: boolean }) =>
    updateVideoHud(d.time, d.paused));
  ipcOn('video-hud:action', (_e, action: string) => sendControl(action));

  // PDF export: render print-mode HTML in a hidden window, printToPDF.
  ipcHandle(
    'export:pdf',
    async (_e, html: string, suggestedName: string, pageSize?: string) => {
      const win = new BrowserWindow({
        show: false,
        webPreferences: { offscreen: true, javascript: false, sandbox: true },
      });
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const pdf = await win.webContents.printToPDF({
          pageSize: pageSize === 'Letter' ? 'Letter' : 'A4',
          printBackground: true,
          margins: { top: 0.5, bottom: 0.6, left: 0.5, right: 0.5 },
          displayHeaderFooter: true,
          headerTemplate: '<div/>',
          footerTemplate:
            '<div style="font-size:8px;width:100%;text-align:center;color:#999"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
        });
        // E2E hook: main-process env var only — never a renderer-supplied path
        const e2eDir = process.env.KRAEON_E2E_OUTDIR;
        if (e2eDir) {
          const p = join(e2eDir, basename(suggestedName));
          await mkdir(e2eDir, { recursive: true });
          await writeFile(p, pdf);
          return { ok: true, path: p };
        }
        const w = getWindow();
        const res = await dialog.showSaveDialog(w ?? BrowserWindow.getAllWindows()[0], {
          defaultPath: suggestedName,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
        await writeFile(res.filePath, pdf);
        return { ok: true, path: res.filePath };
      } finally {
        win.destroy();
      }
    },
  );

  // Generic save dialog for binary blobs produced in the renderer.
  ipcHandle(
    'export:saveFile',
    async (_e, suggestedName: string, data: Uint8Array, filterName: string, ext: string) => {
      const e2eDir = process.env.KRAEON_E2E_OUTDIR;
      if (e2eDir) {
        const p = join(e2eDir, basename(suggestedName));
        await mkdir(e2eDir, { recursive: true });
        await writeFile(p, Buffer.from(data));
        return { ok: true, path: p };
      }
      const w = getWindow();
      const res = await dialog.showSaveDialog(w ?? BrowserWindow.getAllWindows()[0], {
        defaultPath: suggestedName,
        filters: [{ name: filterName, extensions: [ext] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
      await mkdir(join(res.filePath, '..'), { recursive: true }).catch(() => undefined);
      await writeFile(res.filePath, Buffer.from(data));
      return { ok: true, path: res.filePath };
    },
  );

  ipcHandle('clipboard:write', (_e, html: string, text: string) =>
    clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': text })]),
  );

  // settings readable over IPC must never include secrets
  ipcHandle('export:setting', (_e, key: string) =>
    Promise.resolve(/^(scim\.|integrations\.|sso\.google\.clientSecret)/.test(key) ? null : getSetting(_db, key)));
}
