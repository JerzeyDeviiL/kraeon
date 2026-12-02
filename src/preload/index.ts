import { contextBridge, ipcRenderer, shell } from 'electron';

// window.kraeon exposes ONLY native capabilities. The renderer must remain
// fully functional in a plain browser where this is undefined.
const api = {
  platform: process.platform,
  serverUrl: (): Promise<string> => ipcRenderer.invoke('kraeon:serverUrl'),
  versions: (): Promise<{ electron: string; node: string; chrome: string }> =>
    ipcRenderer.invoke('kraeon:versions'),
  openExternal: (url: string): Promise<void> => shell.openExternal(url),

  // Desktop capture (native only)
  capture: {
    start: (input: { sessionId: string; token: string; serverUrl: string }): Promise<{
      ok: boolean;
      error?: string;
    }> => ipcRenderer.invoke('capture:start', input),
    stop: (): Promise<void> => ipcRenderer.invoke('capture:stop'),
    status: (): Promise<{
      active: boolean;
      sessionId?: string;
      guideId?: string;
      stepCount?: number;
      paused?: boolean;
    }> => ipcRenderer.invoke('capture:status'),
    control: (action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish') =>
      ipcRenderer.invoke('capture:control', action),
  },

  // Video recording / export (native only)
  video: {
    sources: (): Promise<
      { id: string; name: string; kind: 'screen' | 'window'; thumb: string; icon: string | null }[]
    > => ipcRenderer.invoke('video:sources'),
    pick: (sourceId: string, audio: boolean): Promise<void> =>
      ipcRenderer.invoke('video:pick', sourceId, audio),
    countdown: (seconds: number): Promise<{ ok: boolean; cancelled?: boolean }> =>
      ipcRenderer.invoke('video:countdown', seconds),
    onCountdownTick: (cb: (d: { n: number }) => void): void => {
      ipcRenderer.on('video:countdown-tick', (_e, d) => cb(d));
    },
    hudOpen: (): Promise<void> => ipcRenderer.invoke('video:hudOpen'),
    hudClose: (): Promise<void> => ipcRenderer.invoke('video:hudClose'),
    hudUpdate: (d: { time: string; paused: boolean }): Promise<void> =>
      ipcRenderer.invoke('video:hudUpdate', d),
    onControl: (cb: (action: string) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, a: string) => cb(a);
      ipcRenderer.on('video:control', listener);
      return () => ipcRenderer.removeListener('video:control', listener);
    },
  },
  exportPdf: (
    html: string,
    suggestedName: string,
    pageSize?: string,
    destPath?: string,
  ): Promise<{ ok: boolean; cancelled?: boolean; path?: string }> =>
    ipcRenderer.invoke('export:pdf', html, suggestedName, pageSize, destPath),
  saveFile: (
    suggestedName: string,
    data: Uint8Array,
    filterName: string,
    ext: string,
    destPath?: string,
  ): Promise<{ ok: boolean; cancelled?: boolean; path?: string }> =>
    ipcRenderer.invoke('export:saveFile', suggestedName, data, filterName, ext, destPath),

  teamInfo: (): Promise<{ enabled: boolean; lanUrls: string[]; port: number }> =>
    ipcRenderer.invoke('team:info'),
  integrationSave: (provider: string, blob: Record<string, string>): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('integrations:save', provider, blob),
  integrationLoad: (provider: string): Promise<Record<string, string> | null> =>
    ipcRenderer.invoke('integrations:load', provider),
  integrationPush: (guideId: string, provider: string): Promise<{ ok: boolean; url?: string; error?: string }> =>
    ipcRenderer.invoke('integrations:push', guideId, provider),
  publishFolder: (workspaceId: string, destDir?: string): Promise<{ ok: boolean; cancelled?: boolean; dir?: string; pages?: number; images?: number }> =>
    ipcRenderer.invoke('publish:folder', workspaceId, destDir),

  extensionDir: (): Promise<string | null> => ipcRenderer.invoke('kraeon:extensionDir'),
  openExtensionDir: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('kraeon:openExtensionDir'),

  clipboardWrite: (html: string, text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:write', html, text),
  clipboardRead: (): Promise<{ html: string; text: string }> =>
    ipcRenderer.invoke('clipboard:read'),

  videoHudAction: (action: string): void => {
    ipcRenderer.send('video-hud:action', action);
  },

  // HUD window channel
  hudAction: (action: string): void => {
    ipcRenderer.send('hud:action', action);
  },
  onHudUpdate: (
    cb: (data: { time: string; steps: number; paused: boolean }) => void,
  ): void => {
    ipcRenderer.on('hud:update', (_e, d) => cb(d));
  },
};

contextBridge.exposeInMainWorld('kraeon', api);

export type KraeonApi = typeof api;
