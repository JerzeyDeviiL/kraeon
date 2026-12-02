import { getState, setState, clearState, type BgMsg } from './shared.js';

// Drop capture state left over from a finished/discarded/deleted session
// (e.g. after a browser restart) — validate it against the server.
void (async () => {
  const s = await getState();
  if (!s?.sessionId) return;
  try {
    const res = await fetch(`${s.serverUrl}/api/capture/sessions/${s.sessionId}`, {
      headers: { Authorization: `Bearer ${s.token}` },
    });
    if (!res.ok) {
      await clearState();
      return;
    }
    const { session } = (await res.json()) as { session?: { state?: string } };
    if (!session || session.state === 'finished' || session.state === 'discarded') await clearState();
  } catch {
    /* server unreachable — keep state */
  }
})();

// Screenshot queue — Chrome rate-limits captureVisibleTab (~2/s).
let queue: Promise<void> = Promise.resolve();
let lastCapture = 0;
function enqueue(job: () => Promise<void>): void {
  queue = queue.then(job).catch(() => undefined);
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  const s = await getState();
  return fetch(`${s!.serverUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${s!.token}`, ...(init?.headers ?? {}) },
  });
}

async function hideHud(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { kind: 'hud', action: 'hide' } satisfies BgMsg);
    await new Promise((r) => setTimeout(r, 40));
  } catch {
    /* tab may not have the content script */
  }
}
async function showHud(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { kind: 'hud', action: 'show' } satisfies BgMsg);
  } catch {
    /* noop */
  }
}

async function recordEvent(tabId: number, event: Record<string, unknown>): Promise<void> {
  const s = await getState();
  if (!s || s.state !== 'recording') return;
  enqueue(async () => {
    const cur = await getState();
    if (!cur || cur.state !== 'recording') return;
    await hideHud(tabId);
    let blob: Blob | null = null;
    try {
      // chrome.tabs.captureVisibleTab is rate-limited (~2 calls/sec)
      const gap = Date.now() - lastCapture;
      if (gap < 550) await new Promise((r) => setTimeout(r, 550 - gap));
      lastCapture = Date.now();
      const tab = await chrome.tabs.get(tabId);
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      blob = await (await fetch(dataUrl)).blob();
    } catch {
      blob = null; // capture failed (chrome:// pages etc.) — still record the step
    } finally {
      await showHud(tabId);
    }
    const fd = new FormData();
    fd.set('event', JSON.stringify(event));
    if (blob) fd.set('file', blob, 'shot.png');
    else fd.set('file', new Blob([new Uint8Array(0)]), 'empty.png');
    const res = await api(`/api/capture/sessions/${cur.sessionId}/steps`, {
      method: 'POST',
      body: fd,
    });
    if (res.ok) {
      const next = await setState({ stepCount: cur.stepCount + 1 });
      try {
        await chrome.tabs.sendMessage(tabId, { kind: 'status', count: next.stepCount });
      } catch {
        /* noop */
      }
    }
  });
}

// Content scripts report capture events over a long-lived port — one-shot
// sendMessage from content scripts can be dropped while the worker spins up.
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'kraeon-events') return;
  const tabId = p.sender?.tab?.id;
  p.onMessage.addListener((msg: BgMsg) => {
    if (msg.kind === 'event' && tabId !== undefined) {
      void recordEvent(tabId, msg.event as Record<string, unknown>);
    } else if (msg.kind === 'control') {
      void handleControl(msg.action);
    }
  });
});

async function handleControl(action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish'): Promise<boolean> {
  const s = await getState();
  if (!s) return false;
  if (action === 'discard') {
    await api(`/api/capture/sessions/${s.sessionId}/discard`, { method: 'POST' });
    await clearState();
  } else {
    await api(`/api/capture/sessions/${s.sessionId}/${action}`, { method: 'POST' });
    if (action === 'finish') await clearState();
    else await setState({ state: action === 'pause' ? 'paused' : 'recording', ...(action === 'restart' ? { stepCount: 0 } : {}) });
  }
  // tell every tab to refresh HUD/listeners
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.id) {
      try {
        await chrome.tabs.sendMessage(t.id, {
          kind: 'status',
          paused: action === 'pause' ? true : action === 'resume' ? false : undefined,
        });
      } catch {
        /* no content script */
      }
    }
  }
  return true;
}

// Proxy API calls for content scripts (page fetch is CORS-blocked; the
// service worker isn't). Used by Guide Me, pins, and run-for-me.
async function extApi(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const s = await chrome.storage.local.get('kraeon.server');
  const creds = s['kraeon.server'] as { serverUrl: string; token: string } | undefined;
  if (!creds) return { ok: false, status: 0, data: { error: 'not paired' } };
  try {
    const res = await fetch(`${creds.serverUrl}${path}`, {
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch (e) {
    return { ok: false, status: 0, data: { error: String(e) } };
  }
}

chrome.runtime.onMessage.addListener((msg: BgMsg & { count?: number; path?: string } | { kind: 'api'; path: string }, sender, sendResponse) => {
  if ((msg as { kind: string }).kind === 'api' && (msg as { path?: string }).path) {
    void extApi((msg as { path: string }).path).then(sendResponse);
    return true;
  }
  if ((msg as { kind?: string }).kind === 'pins-badge') {
    const tabId = sender.tab?.id;
    if (tabId !== undefined) {
      const n = (msg as { count?: number }).count ?? 0;
      void chrome.action.setBadgeText({ tabId, text: n > 0 ? String(n) : '' });
      void chrome.action.setBadgeBackgroundColor({ tabId, color: '#2450ff' });
    }
    sendResponse({ ok: true });
    return;
  }
  (async () => {
    if (msg.kind === 'event') {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) await recordEvent(tabId, msg.event as Record<string, unknown>);
      sendResponse({ ok: true });
      return;
    }
    if (msg.kind === 'control') {
      sendResponse({ ok: await handleControl(msg.action) });
    }
  })();
  return true; // async sendResponse
});
