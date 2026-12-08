export interface KraeonApi {
  platform: string;
  serverUrl: () => Promise<string>;
  versions: () => Promise<{ electron: string; node: string; chrome: string }>;
  openExternal: (url: string) => Promise<void>;
  soloSession?: () => Promise<string>;
  capture: {
    start: (input: { sessionId: string; token: string; serverUrl: string }) => Promise<{
      ok: boolean;
      error?: string;
    }>;
    stop: () => Promise<void>;
    status: () => Promise<{
      active: boolean;
      sessionId?: string;
      guideId?: string;
      stepCount?: number;
      paused?: boolean;
    }>;
    control: (action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish') => Promise<unknown>;
  };
  video: {
    sources: () => Promise<
      { id: string; name: string; kind: 'screen' | 'window'; thumb: string; icon: string | null }[]
    >;
    pick: (sourceId: string, audio: boolean) => Promise<void>;
    countdown: (seconds: number) => Promise<{ ok: boolean; cancelled?: boolean }>;
    onCountdownTick: (cb: (d: { n: number }) => void) => void;
    hudOpen: () => Promise<void>;
    hudClose: () => Promise<void>;
    hudUpdate: (d: { time: string; paused: boolean }) => Promise<void>;
    onControl: (cb: (action: string) => void) => () => void;
  };
  exportPdf: (
    html: string,
    suggestedName: string,
    pageSize?: string,
    destPath?: string,
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string }>;
  saveFile: (
    suggestedName: string,
    data: Uint8Array,
    filterName: string,
    ext: string,
    destPath?: string,
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string }>;
  teamInfo: () => Promise<{ enabled: boolean; lanUrls: string[]; port: number }>;
  integrationSave: (provider: string, blob: Record<string, string>) => Promise<{ ok: boolean; error?: string }>;
  integrationLoad: (provider: string) => Promise<Record<string, string> | null>;
  integrationPush: (guideId: string, provider: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
  publishFolder: (workspaceId: string, destDir?: string) => Promise<{ ok: boolean; cancelled?: boolean; dir?: string; pages?: number; images?: number }>;
  extensionDir: () => Promise<string | null>;
  openExtensionDir: () => Promise<{ ok: boolean; error?: string }>;
  clipboardWrite: (html: string, text: string) => Promise<void>;
  clipboardRead: () => Promise<{ html: string; text: string }>;
  videoHudAction: (action: string) => void;
  hudAction: (action: string) => void;
  onHudUpdate: (cb: (data: { time: string; steps: number; paused: boolean }) => void) => void;
}

declare global {
  interface Window {
    kraeon?: KraeonApi;
  }
}
