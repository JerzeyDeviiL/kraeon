// Shared message/state shapes for the extension.

export interface CapState {
  serverUrl: string;
  token: string;
  sessionId: string;
  guideId: string;
  state: 'recording' | 'paused';
  stepCount: number;
}

export const STATE_KEY = 'kraeon.capture';

export type BgMsg =
  | { kind: 'event'; event: unknown }
  | { kind: 'hud'; action: 'hide' | 'show' }
  | { kind: 'status'; count?: number; paused?: boolean }
  | { kind: 'control'; action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish' };

export async function getState(): Promise<CapState | null> {
  const s = await chrome.storage.local.get(STATE_KEY);
  return (s[STATE_KEY] as CapState) ?? null;
}

export async function setState(patch: Partial<CapState>): Promise<CapState> {
  const cur = (await getState()) ?? ({} as CapState);
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ [STATE_KEY]: next });
  return next;
}

export async function clearState(): Promise<void> {
  await chrome.storage.local.remove(STATE_KEY);
}
