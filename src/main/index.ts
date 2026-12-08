import { app, BrowserWindow, shell, safeStorage } from 'electron';
import { networkInterfaces } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase } from './db/index.js';
import { createServer, listen } from './server/index.js';
import { getSetting, setSetting } from './db/repo/settings.js';
import { registerVideoIpc } from './video.js';
import { registerCaptureIpc, stopCapture } from './capture/index.js';
import { saveIntegrationToken, loadIntegrationToken, pushToNotion, pushToConfluence } from './integrations.js';
import { registerPublishIpc } from './publish.js';
import { ipcHandle, setIpcAppOrigin, isAllowedExternalUrl } from './ipcGuard.js';
import { ensureSoloProfile } from './solo.js';
import { createSession } from './db/repo/sessions.js';
import type { Edition } from '../shared/edition.js';

const DEFAULT_PORT = 47821;
// Baked by electron-vite `define`; 'team' unless built with KRAEON_EDITION=solo.
const EDITION: Edition = typeof __KRAEON_EDITION__ === 'undefined' ? 'team' : __KRAEON_EDITION__;

let serverUrl = '';

async function bootstrap(): Promise<void> {
  // Test/CI override: `--kraeon-user-data=<dir>` or KRAEON_USER_DATA keeps the
  // installed app away from the real profile.
  const udArg = process.argv.find((a) => a.startsWith('--kraeon-user-data='))?.split('=')[1];
  const udDir = udArg || process.env.KRAEON_USER_DATA;
  if (udDir) {
    app.setPath('userData', udDir);
    console.log('[kraeon] userData overridden to', udDir);
  }
  console.log(`[kraeon] Electron ${process.versions.electron} / bundled Node ${process.versions.node}`);
  if (Number(process.versions.node.split('.')[0]) < 22) {
    console.warn('[kraeon] WARNING: bundled Node < 22; node:sqlite may not be available.');
  }

  const userData = app.getPath('userData');
  const dataDir = join(userData, 'data');
  mkdirSync(join(dataDir, 'images'), { recursive: true });
  mkdirSync(join(dataDir, 'videos'), { recursive: true });
  mkdirSync(join(dataDir, 'exports'), { recursive: true });

  const db = openDatabase(join(userData, 'kraeon.db'));
  console.log('[kraeon] database opened at', join(userData, 'kraeon.db'));

  const isDev = !!process.env.ELECTRON_RENDERER_URL;
  // Solo is always single-user/local: team.* settings are ignored entirely.
  const teamEnabledEarly = EDITION === 'team' && getSetting(db, 'team.enabled') === '1';
  let httpsOpts: { key: string; cert: string } | undefined;
  if (teamEnabledEarly && getSetting(db, 'team.https') === '1') {
    const certDir = join(userData, 'certs');
    mkdirSync(certDir, { recursive: true });
    const keyPath = join(certDir, 'key.pem');
    const certPath = join(certDir, 'cert.pem');
    if (!existsSync(keyPath) || !existsSync(certPath)) {
      const selfsigned = (await import('selfsigned')).default;
      const pair = await (selfsigned.generate as (a: { name: string; value: string }[], o: { days: number }) => Promise<{ private: string; cert: string }>)([{ name: 'commonName', value: 'kraeon.local' }], { days: 825 });
      writeFileSync(keyPath, pair.private);
      writeFileSync(certPath, pair.cert);
      console.log('[kraeon] generated self-signed certificate for Team mode HTTPS');
    }
    httpsOpts = { key: readFileSync(keyPath, 'utf-8'), cert: readFileSync(certPath, 'utf-8') };
  }
  const server = await createServer({
    db,
    dataDir,
    https: httpsOpts,
    staticDir: join(__dirname, '../renderer'),
    extensionDir: app.isPackaged
      ? join(process.resourcesPath, 'extension')
      : join(__dirname, '../../extension/dist'),
    legalDir: app.isPackaged
      ? join(process.resourcesPath, 'legal')
      : join(__dirname, '../..'),
    appVersion: app.isPackaged
      ? app.getVersion()
      : (JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string }).version,
    corsOrigins: isDev
      ? ['http://localhost:5173', 'http://127.0.0.1:5173', process.env.ELECTRON_RENDERER_URL!]
      : [], // prod loads same-origin; no CORS needed
    edition: EDITION,
  });

  // Solo runs as a local profile with no sign-in; sessions are minted here.
  let soloUserId: string | null = null;
  if (EDITION === 'solo') soloUserId = ensureSoloProfile(db);

  const preferred = Number(getSetting(db, 'server.port')) || DEFAULT_PORT;
  const teamMode = EDITION === 'team' && getSetting(db, 'team.enabled') === '1';
  const { port } = await listen(server, preferred, teamMode ? '0.0.0.0' : '127.0.0.1');
  if (port !== preferred) setSetting(db, 'server.port', String(port));
  serverUrl = `http://127.0.0.1:${port}`; // window always loads loopback, even in Team mode
  console.log(`[kraeon] server listening at ${serverUrl}${teamMode ? ' (Team mode: LAN reachable)' : ''}`);

  const lanUrls = () => {
    if (!teamMode) return [];
    const urls: string[] = [];
    for (const addrs of Object.values(networkInterfaces()))
      for (const a of addrs ?? [])
        if (a.family === 'IPv4' && !a.internal) urls.push(`${httpsOpts ? 'https' : 'http'}://${a.address}:${port}`);
    return urls;
  };
  ipcHandle('team:info', () => ({ enabled: EDITION === 'team' && teamMode, lanUrls: lanUrls(), port }));

  // Solo only: the renderer asks for a session token over IPC — there is no
  // unauthenticated HTTP endpoint that hands one out.
  if (EDITION === 'solo' && soloUserId) {
    ipcHandle('kraeon:soloSession', () => createSession(db, soloUserId!));
  }

  // Integrations: tokens encrypted with safeStorage; push uses mocked-testable HTTP.
  const decryptToken = (t: string) => {
    try {
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(t, 'base64')) : null;
    } catch {
      return null;
    }
  };
  ipcHandle('integrations:save', (_e, provider: 'notion' | 'confluence', blob: Record<string, string>) => {
    // blank token keeps the stored one (the UI only ever sees it masked)
    if (!blob.token) {
      const existing = loadIntegrationToken(db, provider, decryptToken);
      if (existing?.token) blob = { ...blob, token: existing.token };
    }
    return saveIntegrationToken(db, provider, blob, (t) =>
      safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t).toString('base64') : null,
    );
  });
  ipcHandle('integrations:load', (_e, provider: 'notion' | 'confluence') => {
    const creds = loadIntegrationToken(db, provider, decryptToken);
    if (!creds) return null;
    // never hand decrypted secrets to the renderer: non-secret fields pass
    // through, the token comes back masked (last 4 chars only)
    const { token, ...rest } = creds;
    return {
      connected: true,
      ...rest,
      token_masked: token ? `••••${String(token).slice(-4)}` : undefined,
    };
  });
  ipcHandle('integrations:push', async (_e, guideId: string, provider: 'notion' | 'confluence') => {
    const creds = loadIntegrationToken(db, provider, decryptToken);
    if (!creds) return { ok: false, error: 'Not connected — add the token in Settings → Integrations' };
    try {
      const r = provider === 'notion'
        ? await pushToNotion(db, dataDir, guideId, creds as never)
        : await pushToConfluence(db, dataDir, guideId, creds as never);
      return { ok: true, url: r.url };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  const extDir = app.isPackaged
    ? join(process.resourcesPath, 'extension')
    : join(__dirname, '../../extension/dist');
  ipcHandle('kraeon:extensionDir', () => (existsSync(extDir) ? extDir : null));
  ipcHandle('kraeon:openExtensionDir', async () => {
    if (!existsSync(extDir)) return { ok: false, error: 'Extension files not found.' };
    const err = await shell.openPath(extDir);
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcHandle('kraeon:openExternal', (_e, url: string) => {
    if (!isAllowedExternalUrl(url)) return { ok: false, error: 'URL scheme not allowed' };
    return shell.openExternal(url).then(() => ({ ok: true })).catch((err) => ({ ok: false, error: String(err) }));
  });

  ipcHandle('kraeon:serverUrl', () => serverUrl);
  ipcHandle('kraeon:versions', () => ({
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  }));

  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#141518',
    title: 'Kraeon',
    icon: join(__dirname, '../../build/icon-256.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  // Only http(s)/mailto may leave the app; anything else is refused.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isAllowedExternalUrl(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });

  // Navigation guard: the main window may only stay on the app origin.
  // External links go to the OS browser via the validated openExternal path.
  const appOrigin = isDev
    ? new URL(process.env.ELECTRON_RENDERER_URL!).origin
    : new URL(serverUrl).origin;
  const guardNav = (e: Electron.Event, url: string) => {
    try {
      if (new URL(url).origin === appOrigin) return;
    } catch {
      /* unparseable → block */
    }
    e.preventDefault();
    if (isAllowedExternalUrl(url)) void shell.openExternal(url);
  };
  win.webContents.on('will-navigate', guardNav);
  win.webContents.on('will-redirect', guardNav);
  setIpcAppOrigin(isDev ? process.env.ELECTRON_RENDERER_URL! : serverUrl);

  // Both dev and prod load the SPA; prod is served by our own server so
  // images/cookies work same-origin and a browser can use the same URL.
  registerCaptureIpc(db, () => win);
  registerVideoIpc(db, () => win);
  registerPublishIpc(db, dataDir, () => win);
  win.on('closed', () => void stopCapture());

  await win.loadURL(isDev ? process.env.ELECTRON_RENDERER_URL! : serverUrl);
}

app.whenReady().then(() => {
  void bootstrap();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void bootstrap();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
