import { BrowserWindow, desktopCapturer, globalShortcut, screen } from 'electron';
import { ipcHandle, ipcOn, registerAuxSender } from '../ipcGuard.js';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import type { CaptureSession } from '../../shared/types.js';
import type { DB } from '../db/index.js';
import { getSetting } from '../db/repo/settings.js';
import { fitHudWindow, hudFontCss, hudHtml, placeHudTopRight } from '../hudHtml.js';
import type { CaptureEvent } from '../../shared/types.js';
import { startUiTarget, stopUiTarget, targetRectAt } from './uiTarget.js';
import { grabFeedFrame, startScreenFeed, stopScreenFeed } from './screenFeed.js';
import { fallbackTargetRect, plausibleTargetRect, type ViewportRect } from '../../shared/targetRect.js';

// resolve from this bundle, not the working directory: the installed app is
// started with an unrelated cwd, so a cwd-based require never found
// get-windows and steps lost their window title
const req = createRequire(__filename);

interface ActiveCapture {
  sessionId: string;
  guideId: string;
  token: string;
  serverUrl: string;
  paused: boolean;
  stepCount: number;
  hud: BrowserWindow | null;
  timerStart: number;
  typedText: string;
  typingTimer: NodeJS.Timeout | null;
  hudTimer: NodeJS.Timeout | null;
}

let active: ActiveCapture | null = null;
let hooksRunning = false;
let mainWindowRef: BrowserWindow | null = null;
let currentDb: DB | null = null;

// ---------- window title (best effort; get-windows ships prebuilt binaries) ----------

interface ActiveWin {
  title: string;
  owner?: { name?: string };
}

async function activeWindowTitle(): Promise<{ title: string; app: string } | null> {
  try {
    const mod = req('get-windows') as { activeWindow(): Promise<ActiveWin | undefined> };
    const w = await mod.activeWindow();
    if (!w?.title) return null;
    return { title: w.title, app: w.owner?.name ?? '' };
  } catch {
    return null;
  }
}

// ---------- screenshots ----------

async function grabDisplay(display: Electron.Display): Promise<Buffer | null> {
  try {
    // physical resolution so the zoomed view stays sharp (a DIP-sized grab on
    // a 150% display is upscaled 4-5x by the auto-zoom and looks blurry);
    // all click math is fraction-based, so image size is free to differ.
    const width = Math.round(display.size.width * display.scaleFactor);
    const height = Math.round(display.size.height * display.scaleFactor);
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width, height },
    });
    const match = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    const thumb = match?.thumbnail;
    if (!thumb || thumb.isEmpty()) return null;
    return thumb.toPNG();
  } catch {
    return null;
  }
}

// ---------- HUD ----------

function openHud(cap: ActiveCapture): void {
  const hud = new BrowserWindow({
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
  hud.setContentProtection(true); // excluded from screenshots
  hud.setAlwaysOnTop(true, 'screen-saver');
  placeHudTopRight(hud, 16);
  cap.hud = hud;
  registerAuxSender(hud);
  void (async () => {
    try {
      await hud.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(hudHtml({ steps: true, action: 'hudAction', fontCss: hudFontCss() }))}`,
      );
      if (hud.isDestroyed()) return;
      await fitHudWindow(hud);
      placeHudTopRight(hud, 16);
    } catch { /* window closed mid-load */ }
  })();
}

function updateHud(): void {
  if (!active?.hud || active.hud.isDestroyed()) return;
  const secs = Math.floor((Date.now() - active.timerStart) / 1000);
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  active.hud.webContents.send('hud:update', {
    time,
    steps: active.stepCount,
    paused: active.paused,
  });
}

// ---------- step posting ----------

async function postStep(cap: ActiveCapture, event: CaptureEvent, png: Buffer | null): Promise<void> {
  const fd = new FormData();
  fd.set('event', JSON.stringify(event));
  fd.set('file', new Blob([png ?? new Uint8Array(0)], { type: 'image/png' }), 'shot.png');
  const res = await fetch(`${cap.serverUrl}/api/capture/sessions/${cap.sessionId}/steps`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cap.token}` },
    body: fd,
  });
  if (res.ok) {
    cap.stepCount++;
    updateHud();
  }
}

function insideOwnWindow(x: number, y: number): boolean {
  // includes the HUD: clicking Pause/Finish must not become a guide step
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || !w.isVisible() || w.isMinimized()) continue;
    const b = w.getBounds();
    if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) return true;
  }
  return false;
}

// ---------- hook handlers ----------

let clickInFlight = false;

/** uiohook point (physical px on Windows) -> Electron DIP screen point. */
function hookPointToDip(p: { x: number; y: number }): { x: number; y: number } {
  return process.platform === 'win32' ? screen.screenToDipPoint(p) : p;
}

// UIA ControlType -> the role words stepTitle understands
const UIA_ROLES: Record<string, string> = {
  Button: 'button',
  SplitButton: 'button',
  Hyperlink: 'link',
  TabItem: 'tab',
  CheckBox: 'checkbox',
  MenuItem: 'menuitem',
  RadioButton: 'radio',
  ListItem: 'option',
  Edit: 'field',
};

function uiaRole(type: string | undefined): string | undefined {
  return type ? UIA_ROLES[type] : undefined;
}

// a Window/Pane name is just the window title (or "Chrome Legacy Window") —
// stepTitle already falls back to `Click in "<window>"` for those
const UNNAMED_TYPES = new Set(['Window', 'Pane']);

function uiaLabel(uia: { name?: string; type?: string } | null): string {
  if (!uia?.name || (uia.type && UNNAMED_TYPES.has(uia.type))) return '';
  return uia.name;
}

/** Pre-click frame from the live feed; slow desktopCapturer grab as fallback. */
async function shotNow(display: Electron.Display): Promise<{ png: Buffer | null; cursorInImage: boolean }> {
  const frame = await grabFeedFrame(display.id);
  if (frame) return { png: frame, cursorInImage: true };
  return { png: await grabDisplay(display), cursorInImage: false };
}

async function onMouseDown(e: { x: number; y: number; button: unknown }): Promise<void> {
  if (!active || active.paused || clickInFlight || Number(e.button) !== 1) return;
  // uiohook reports PHYSICAL screen px on Windows (verified: a click at DIP
  // 400,400 on a 150% display arrives as 600,600); Electron windows, displays
  // and viewport math are DIP. Treating raw hook coords as DIP put every
  // click/outline/zoom 1.5x too far right/down on scaled displays.
  const phys = { x: e.x, y: e.y };
  const pt = hookPointToDip(phys);
  if (insideOwnWindow(pt.x, pt.y)) return;
  clickInFlight = true;
  // ask UIA right away: the clicked app gets busy reacting to the press
  // (opening a menu, navigating) and answers slower the longer we wait
  const uiaQuery = targetRectAt(phys.x, phys.y);
  const display = screen.getDisplayNearestPoint(pt);
  // screenshot + window title start before anything else is awaited: the
  // low-level hook fires before the clicked app sees the press
  const shotQuery = shotNow(display);
  const winQuery = activeWindowTitle();
  try {
    // a pending "Type text" step must be posted before this click's step
    await flushTyping();
    const [{ png, cursorInImage }, uia, win] = await Promise.all([shotQuery, uiaQuery, winQuery]);
    const vx = pt.x - display.bounds.x;
    const vy = pt.y - display.bounds.y;
    const vw = display.size.width;
    const vh = display.size.height;
    // physical rect -> viewport DIP rect (per-corner conversion handles
    // per-display scaling); implausible answers fall back to a button-sized box
    let target: ViewportRect | null = null;
    if (uia) {
      const p1 = screen.screenToDipPoint({ x: uia.x, y: uia.y });
      const p2 = screen.screenToDipPoint({ x: uia.x + uia.w, y: uia.y + uia.h });
      const cand = {
        x: p1.x - display.bounds.x,
        y: p1.y - display.bounds.y,
        w: p2.x - p1.x,
        h: p2.y - p1.y,
      };
      target = plausibleTargetRect(cand, vx, vy, vw, vh);
    }
    const rect = target ?? fallbackTargetRect(vx, vy, vw, vh);
    const event: CaptureEvent = {
      type: 'click',
      x: vx,
      y: vy,
      vw,
      vh,
      dpr: display.scaleFactor,
      rect,
      rectSource: target ? 'uia' : 'fallback',
      windowTitle: win?.title,
      appName: win?.app,
      // element name from UIA (kept even if its rect failed the plausibility
      // check) so the step title says what was clicked, not just the window
      label: uiaLabel(uia),
      role: uiaRole(uia?.type),
      cursorInImage,
      ts: new Date().toISOString(),
    };
    await postStep(active!, event, png);
  } finally {
    clickInFlight = false;
  }
}

const KEY_NAME_BY_CODE = new Map<number, string>(
  Object.entries(UiohookKey).map(([name, code]) => [code as number, name]),
);

function keyName(keycode: number): string {
  const name = KEY_NAME_BY_CODE.get(keycode) ?? '';
  if (name.length === 1) return name;
  if (name === 'Space') return ' ';
  if (name === 'Period') return '.';
  if (name === 'Comma') return ',';
  return '';
}

// keys that mean "typing happened" even though keyName() has no text for them
const EDIT_KEYS = new Set(['Backspace', 'Delete', 'Enter', 'Tab']);

function onKeyDown(e: { keycode: number }): void {
  if (!active || active.paused) return;
  // Esc, arrows, modifiers, F-keys etc. are not typing — no "Type text" step
  const name = KEY_NAME_BY_CODE.get(e.keycode) ?? '';
  if (!keyName(e.keycode) && !EDIT_KEYS.has(name)) return;
  const cap = active;
  const includeText = currentDb
    ? getSetting(currentDb, 'capture.desktopIncludeText') === '1'
    : false;
  if (includeText) cap.typedText += keyName(e.keycode);
  if (cap.typingTimer) clearTimeout(cap.typingTimer);
  cap.typingTimer = setTimeout(() => void flushTyping(), 1500);
}

async function flushTyping(): Promise<void> {
  if (!active || !active.typingTimer) return;
  const cap = active;
  const typed = cap.typedText;
  cap.typedText = '';
  const timer = cap.typingTimer;
  cap.typingTimer = null;
  if (timer) clearTimeout(timer);
  const includeText = currentDb
    ? getSetting(currentDb, 'capture.desktopIncludeText') === '1'
    : false;
  const win = await activeWindowTitle();
  const event: CaptureEvent = {
    type: 'input',
    x: 0,
    y: 0,
    vw: screen.getPrimaryDisplay().size.width,
    vh: screen.getPrimaryDisplay().size.height,
    dpr: screen.getPrimaryDisplay().scaleFactor,
    windowTitle: win?.title ?? 'window',
    appName: win?.app,
    label: win?.title ?? 'window',
    value: includeText && typed ? typed : undefined,
    sensitive: !(includeText && typed),
    ts: new Date().toISOString(),
  };
  await postStep(cap, event, null);
}

// ---------- session lifecycle ----------

async function apiAction(cap: ActiveCapture, action: string): Promise<void> {
  await fetch(`${cap.serverUrl}/api/capture/sessions/${cap.sessionId}/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cap.token}` },
  });
}

async function control(action: string): Promise<{ ok: boolean; state?: string }> {
  if (!active) return { ok: false };
  const cap = active;
  if (action === 'pause' || action === 'resume') {
    cap.paused = action === 'pause';
    await apiAction(cap, action);
    updateHud();
    return { ok: true, state: cap.paused ? 'paused' : 'recording' };
  }
  if (action === 'restart') {
    await apiAction(cap, 'restart');
    cap.stepCount = 0;
    cap.paused = false;
    updateHud();
    return { ok: true, state: 'recording' };
  }
  if (action === 'discard') {
    await apiAction(cap, 'discard');
    await stopCapture();
    return { ok: true, state: 'discarded' };
  }
  if (action === 'finish') {
    await apiAction(cap, 'finish');
    const { guideId, serverUrl } = cap;
    await stopCapture();
    if (mainWindowRef && !mainWindowRef.isDestroyed()) {
      mainWindowRef.focus();
      await mainWindowRef.loadURL(`${serverUrl}/#/guides/${guideId}/edit`);
    }
    return { ok: true, state: 'finished' };
  }
  return { ok: false };
}

export async function startCapture(
  input: { sessionId: string; token: string; serverUrl: string },
  db: DB,
  mainWindow: BrowserWindow,
): Promise<{ ok: boolean; error?: string }> {
  if (active) return { ok: false, error: 'A capture is already running.' };
  currentDb = db;
  mainWindowRef = mainWindow;
  const res = await fetch(`${input.serverUrl}/api/capture/sessions/${input.sessionId}`, {
    headers: { Authorization: `Bearer ${input.token}` },
  });
  const body = (await res.json()) as { session?: CaptureSession };
  if (!body.session) return { ok: false, error: 'Session not found.' };

  active = {
    sessionId: input.sessionId,
    guideId: body.session.guide_id,
    token: input.token,
    serverUrl: input.serverUrl,
    paused: false,
    stepCount: 0,
    hud: null,
    timerStart: Date.now(),
    typedText: '',
    typingTimer: null,
    hudTimer: setInterval(updateHud, 1000),
  };

  if (!hooksRunning) {
    startUiTarget();
    // dev: the vite renderer server; packaged: the app server's static files
    const rendererUrl = process.env.ELECTRON_RENDERER_URL;
    void startScreenFeed(new URL('capture-feed.html', rendererUrl ? `${rendererUrl}/` : `${input.serverUrl}/`).toString());
    uIOhook.on('mousedown', (e) => void onMouseDown(e));
    uIOhook.on('keydown', (e) => onKeyDown(e));
    uIOhook.start();
    hooksRunning = true;
  }

  openHud(active);
  updateHud();
  globalShortcut.register('CommandOrControl+Alt+P', () => {
    void control(active?.paused ? 'resume' : 'pause');
  });
  return { ok: true };
}

export async function stopCapture(): Promise<void> {
  if (!active) return;
  if (active.hudTimer) clearInterval(active.hudTimer);
  if (active.typingTimer) clearTimeout(active.typingTimer);
  if (hooksRunning) {
    try {
      uIOhook.stop();
      uIOhook.removeAllListeners();
    } catch {
      /* already stopped */
    }
    hooksRunning = false;
  }
  stopUiTarget();
  stopScreenFeed();
  globalShortcut.unregister('CommandOrControl+Alt+P');
  active.hud?.destroy();
  active = null;
}

export function captureStatus(): {
  active: boolean;
  sessionId?: string;
  guideId?: string;
  stepCount?: number;
  paused?: boolean;
} {
  return active
    ? {
        active: true,
        sessionId: active.sessionId,
        guideId: active.guideId,
        stepCount: active.stepCount,
        paused: active.paused,
      }
    : { active: false };
}

export function registerCaptureIpc(db: DB, getWindow: () => BrowserWindow | null): void {
  ipcHandle('capture:start', (_e, input) => {
    const w = getWindow();
    if (!w) return { ok: false, error: 'No window.' };
    return startCapture(input, db, w);
  });
  ipcHandle('capture:stop', () => stopCapture());
  ipcHandle('capture:status', () => captureStatus());
  ipcHandle('capture:control', (_e, action: string) => control(action));
  ipcOn('hud:action', (_e, action: string) => void control(action));
}
