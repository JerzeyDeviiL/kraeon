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
import { fallbackTargetRect, plausibleTargetRect, type ViewportRect } from '../../shared/targetRect.js';

const req = createRequire(process.cwd() + '/');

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
    const { width, height } = display.size;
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
  for (const w of BrowserWindow.getAllWindows()) {
    if (w === active?.hud) continue;
    const b = w.getBounds();
    if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) return true;
  }
  return false;
}

// ---------- hook handlers ----------

let clickInFlight = false;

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

async function onMouseDown(e: { x: number; y: number; button: unknown }): Promise<void> {
  if (!active || active.paused || clickInFlight || Number(e.button) !== 1) return;
  if (insideOwnWindow(e.x, e.y)) return;
  clickInFlight = true;
  try {
    await flushTyping();
    const display = screen.getDisplayNearestPoint({ x: e.x, y: e.y });
    const win = await activeWindowTitle();
    // UIA lookup runs in parallel with the screenshot grab; it answers in
    // physical screen px while uiohook/Electron work in DIP.
    const phys = screen.dipToScreenPoint({ x: e.x, y: e.y });
    const [png, uia] = await Promise.all([
      grabDisplay(display),
      targetRectAt(phys.x, phys.y),
    ]);
    const vx = e.x - display.bounds.x;
    const vy = e.y - display.bounds.y;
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
      label: uia?.name ?? '',
      role: uiaRole(uia?.type),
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

function onKeyDown(e: { keycode: number }): void {
  if (!active || active.paused) return;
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
