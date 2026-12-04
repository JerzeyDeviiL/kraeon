// IPC sender validation: every ipcMain.handle/on registration goes through
// ipcHandle/ipcOn so a compromised renderer (XSS) cannot drive native APIs
// from a foreign origin. The app window must present the app origin
// (serverUrl in prod, ELECTRON_RENDERER_URL in dev); HUD/countdown windows
// load data: URLs and are allowed only on their own registered senders.
import { ipcMain } from 'electron';
import type {
  BrowserWindow,
  IpcMainInvokeEvent,
  IpcMainEvent,
  WebContents,
} from 'electron';

let appOrigin = '';
const auxSenders = new Set<WebContents>();

export function setIpcAppOrigin(url: string): void {
  appOrigin = url;
}

/** Register an auxiliary window (HUD, countdown) allowed to send IPC. */
export function registerAuxSender(win: BrowserWindow): void {
  const wc = win.webContents;
  auxSenders.add(wc);
  wc.once('destroyed', () => auxSenders.delete(wc));
}

function senderAllowed(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const frameUrl = e.senderFrame?.url ?? '';
  if (appOrigin) {
    try {
      if (new URL(frameUrl).origin === new URL(appOrigin).origin) return true;
    } catch {
      /* data:/file: URLs have no usable origin — fall through to aux check */
    }
  }
  return auxSenders.has(e.sender);
}

export function ipcHandle(
  channel: string,
  fn: (e: IpcMainInvokeEvent, ...args: never[]) => unknown,
): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!senderAllowed(e)) return Promise.reject(new Error('IPC sender not allowed'));
    return fn(e, ...(args as never[]));
  });
}

/** Only web + mail links may be handed to the OS (blocks file:, javascript:, custom schemes). */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    const p = new URL(url).protocol;
    return p === 'https:' || p === 'http:' || p === 'mailto:';
  } catch {
    return false;
  }
}

export function ipcOn(
  channel: string,
  fn: (e: IpcMainEvent, ...args: never[]) => void,
): void {
  ipcMain.on(channel, (e, ...args) => {
    if (senderAllowed(e)) fn(e, ...(args as never[]));
  });
}
