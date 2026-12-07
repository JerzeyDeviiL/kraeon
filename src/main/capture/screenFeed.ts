// Live screen feed for desktop capture. desktopCapturer.getSources takes
// ~1s at physical resolution, so a screenshot requested on mousedown shows
// the screen AFTER the click landed (menu open, window minimized). Instead a
// hidden window keeps a desktop video stream per display and holds its latest
// frame; the grab is requested the moment the mouse press is hooked (before
// the clicked app reacts) and copies that frame synchronously, so the step
// shows the screen the user clicked on. Only ONE VideoFrame may be held:
// holding two stalls the capture stream (verified, Electron 35).
// Frames only arrive when the screen changes, so idle cost is low.
// The stream includes the real mouse pointer (cursorInImage on the step).
import { BrowserWindow, desktopCapturer, screen } from 'electron';

// runs in the hidden page (secure context needed for mediaDevices)
const FEED_SCRIPT = `
const latest = {};
const tracks = [];
window.__feedStart = async (key, id, w, h) => {
  const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
    chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: w, maxHeight: h, maxFrameRate: 30 } } });
  const track = s.getVideoTracks()[0];
  tracks.push(track);
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const prev = latest[key];
      latest[key] = value;
      if (prev) prev.close();
    }
  })();
  return true;
};
window.__feedGrab = async (key) => {
  const f = latest[key];
  if (!f) return null;
  // synchronous copy: the read loop may close this frame right after
  const c = new OffscreenCanvas(f.displayWidth, f.displayHeight);
  c.getContext('2d').drawImage(f, 0, 0);
  const b = await c.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await b.arrayBuffer());
};
window.__feedStop = () => { for (const t of tracks) t.stop(); };
0`;

let win: BrowserWindow | null = null;
const started = new Set<string>();

/**
 * Start streaming every display. pageUrl must be an http(s)://localhost or
 * file: page (getUserMedia needs a secure context; data: URLs are not one).
 * Never throws: on failure grabs return null and the caller falls back.
 */
export async function startScreenFeed(pageUrl: string): Promise<void> {
  if (win) return;
  const w = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  win = w;
  try {
    await w.loadURL(pageUrl);
    await w.webContents.executeJavaScript(FEED_SCRIPT);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    for (const d of screen.getAllDisplays()) {
      const src = sources.find((s) => s.display_id === String(d.id)) ?? (sources.length === 1 ? sources[0] : undefined);
      if (!src || w.isDestroyed()) continue;
      const pw = Math.round(d.size.width * d.scaleFactor);
      const ph = Math.round(d.size.height * d.scaleFactor);
      await w.webContents.executeJavaScript(
        `__feedStart(${JSON.stringify(String(d.id))}, ${JSON.stringify(src.id)}, ${pw}, ${ph})`,
      );
      started.add(String(d.id));
    }
  } catch {
    /* no feed: grabFeedFrame returns null and capture uses desktopCapturer */
  }
}

/** PNG of this display's current frame. Call it as soon as the press is hooked. */
export async function grabFeedFrame(displayId: number): Promise<Buffer | null> {
  const w = win;
  if (!w || w.isDestroyed() || !started.has(String(displayId))) return null;
  try {
    const bytes = (await w.webContents.executeJavaScript(
      `__feedGrab(${JSON.stringify(String(displayId))})`,
    )) as Uint8Array | null;
    return bytes && bytes.length ? Buffer.from(bytes) : null;
  } catch {
    return null;
  }
}

export function stopScreenFeed(): void {
  const w = win;
  win = null;
  started.clear();
  if (!w || w.isDestroyed()) return;
  void w.webContents.executeJavaScript('__feedStop()').catch(() => undefined).finally(() => {
    if (!w.isDestroyed()) w.destroy();
  });
}
