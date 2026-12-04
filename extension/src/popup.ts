import { getState, setState, clearState, type CapState } from './shared.js';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const input = (id: string) => $(id) as HTMLInputElement;
const select = (id: string) => $(id) as HTMLSelectElement;

interface Workspace {
  id: string;
  name: string;
}
interface Guide {
  id: string;
  title: string;
}
interface Step {
  id: string;
  title: string;
}

// Build <option> nodes with textContent — server data must never be parsed as HTML.
function fillOptions(sel: HTMLSelectElement, opts: { value: string; label: string }[]): void {
  sel.textContent = '';
  for (const o of opts) {
    const el = document.createElement('option');
    el.value = o.value;
    el.textContent = o.label;
    sel.appendChild(el);
  }
}

let serverUrl = localStorage.getItem('kraeon.serverUrl') ?? 'http://127.0.0.1:47821';
let token = localStorage.getItem('kraeon.token') ?? '';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${serverUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? `Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

function show(view: 'pair-view' | 'idle-view' | 'rec-view'): void {
  for (const v of ['pair-view', 'idle-view', 'rec-view']) $(v).classList.toggle('hidden', v !== view);
}

async function render(): Promise<void> {
  const s = await getState();
  if (s?.sessionId && (s.state === 'recording' || s.state === 'paused')) {
    show('rec-view');
    $('rec-label').textContent = s.state === 'recording' ? 'Recording' : 'Paused';
    $('rec-dot').classList.toggle('paused', s.state === 'paused');
    $('rec-count').textContent = `${s.stepCount} step${s.stepCount === 1 ? '' : 's'}`;
    ($('pause-btn') as HTMLButtonElement).textContent = s.state === 'paused' ? 'Resume' : 'Pause';
    return;
  }
  if (!token) {
    show('pair-view');
    return;
  }
  show('idle-view');
  try {
    const me = await api<{ workspaces: Workspace[] }>('/api/me');
    fillOptions(select('ws'), me.workspaces.map((w) => ({ value: w.id, label: w.name })));
    await loadGuides();
  } catch {
    // server unreachable or token revoked -> re-pair
    token = '';
    localStorage.removeItem('kraeon.token');
    show('pair-view');
    $('pair-err').textContent = 'Connection failed or pairing expired — pair again.';
    $('pair-err').classList.remove('hidden');
  }
}

async function loadGuides(): Promise<void> {
  const wid = select('ws').value;
  const { guides } = await api<{ guides: Guide[] }>(`/api/guides?workspace_id=${wid}`);
  fillOptions(select('guide'), guides.map((g) => ({ value: g.id, label: g.title })));
  await loadInsertPositions();
  await renderGuideMe(guides);
}

// ---- Guide me: guides matching the current page first ----
function globToRegex(glob: string): RegExp {
  return new RegExp('^' + glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

async function renderGuideMe(guides: Guide[]): Promise<void> {
  const list = $('gm-list');
  if (!list) return;
  let tabUrl = '';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabUrl = tab?.url ?? '';
  } catch { /* ignore */ }
  let pinned = new Set<string>();
  try {
    const { pins } = await api<{ pins: { guide_id: string; page_url: string }[] }>('/api/pins');
    for (const p of pins) {
      try {
        if (tabUrl && globToRegex(p.page_url).test(tabUrl)) pinned.add(p.guide_id);
      } catch { /* bad glob */ }
    }
  } catch { /* pins unavailable */ }
  const ordered = [...guides].sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)));
  list.innerHTML = '';
  for (const g of ordered) {
    const row = document.createElement('div');
    row.className = 'gm-row';
    const t = document.createElement('span');
    t.className = 'gm-title';
    t.textContent = (pinned.has(g.id) ? '📌 ' : '') + g.title;
    const walk = document.createElement('button');
    walk.className = 'gm-btn';
    walk.textContent = 'Guide me';
    walk.addEventListener('click', () => void launchTour(g.id, 'walk'));
    const run = document.createElement('button');
    run.className = 'gm-btn';
    run.textContent = 'Run';
    run.title = 'Run for me — Kraeon performs the steps for you';
    run.addEventListener('click', () => void launchTour(g.id, 'run'));
    row.append(t, walk, run);
    list.append(row);
  }
}

async function launchTour(guideId: string, mode: 'walk' | 'run'): Promise<void> {
  $('start-err').classList.add('hidden');
  try {
    const tour = await api<unknown>(`/api/guides/${guideId}/tour`);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab.');
    await chrome.tabs.sendMessage(tab.id, { kind: 'kraeon-start-tour', tour, mode });
    window.close();
  } catch (e) {
    $('start-err').textContent = `Guide me failed: ${(e as Error).message}`;
    $('start-err').classList.remove('hidden');
  }
}

async function loadInsertPositions(): Promise<void> {
  const gid = select('guide').value;
  if (!gid) {
    fillOptions(select('insert'), [{ value: '', label: 'At the end' }]);
    return;
  }
  const { steps } = await api<{ steps: Step[] }>(`/api/guides/${gid}/steps`);
  fillOptions(select('insert'), [
    { value: '', label: 'At the end' },
    ...steps.map((s, i) => ({ value: s.id, label: `After step ${i + 1}${s.title ? ` — ${s.title}` : ''}` })),
  ]);
}

// ---- pairing ----
$('pair-btn').addEventListener('click', async () => {
  serverUrl = input('server').value.replace(/\/$/, '');
  const code = input('code').value.trim();
  $('pair-err').classList.add('hidden');
  try {
    const res = await fetch(`${serverUrl}/api/capture/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: 'Browser extension' }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? 'Pairing failed');
    token = (await res.json()).token as string;
    localStorage.setItem('kraeon.serverUrl', serverUrl);
    localStorage.setItem('kraeon.token', token);
    await chrome.storage.local.set({ 'kraeon.server': { serverUrl, token } });
    await render();
  } catch (e) {
    $('pair-err').textContent = (e as Error).message;
    $('pair-err').classList.remove('hidden');
  }
});

// ---- idle controls ----
select('ws').addEventListener('change', () => void loadGuides());
select('guide').addEventListener('change', () => void loadInsertPositions());
document.querySelectorAll<HTMLInputElement>('input[name="mode"]').forEach((r) =>
  r.addEventListener('change', () => {
    const existing = (document.querySelector('input[name="mode"]:checked') as HTMLInputElement).value === 'existing';
    input('new-title').disabled = existing;
    select('guide').disabled = !existing;
    select('insert').disabled = !existing;
  }),
);

$('start-btn').addEventListener('click', async () => {
  $('start-err').classList.add('hidden');
  try {
    const mode = (document.querySelector('input[name="mode"]:checked') as HTMLInputElement).value;
    const body: Record<string, string> = {
      workspaceId: select('ws').value,
      source: 'browser',
    };
    if (mode === 'new') {
      if (!input('new-title').value.trim()) throw new Error('Give the guide a title.');
      body.title = input('new-title').value.trim();
    } else {
      body.guideId = select('guide').value;
      if (select('insert').value) body.insertAfterStepId = select('insert').value;
    }
    const { session, guide } = await api<{ session: { id: string; guide_id: string }; guide: { id: string } }>(
      '/api/capture/sessions',
      { method: 'POST', body: JSON.stringify(body) },
    );
    const state: CapState = {
      serverUrl,
      token,
      sessionId: session.id,
      guideId: guide.id,
      state: 'recording',
      stepCount: 0,
    };
    await setState(state);
    // wake content scripts
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id) chrome.tabs.sendMessage(t.id, { kind: 'status' }).catch(() => undefined);
    }
    await render();
  } catch (e) {
    $('start-err').textContent = (e as Error).message;
    $('start-err').classList.remove('hidden');
  }
});

// ---- recording controls (routed through the service worker) ----
async function control(action: 'pause' | 'resume' | 'restart' | 'discard' | 'finish'): Promise<void> {
  const s = await getState();
  if (!s) return;
  if (action === 'discard') {
    await api(`/api/capture/sessions/${s.sessionId}/discard`, { method: 'POST' });
    await clearState();
  } else if (action === 'finish') {
    await api(`/api/capture/sessions/${s.sessionId}/finish`, { method: 'POST' });
    const url = `${s.serverUrl}/#/guides/${s.guideId}/edit`;
    await clearState();
    await chrome.tabs.create({ url });
  } else {
    await api(`/api/capture/sessions/${s.sessionId}/${action}`, { method: 'POST' });
    await setState({
      state: action === 'pause' ? 'paused' : 'recording',
      stepCount: action === 'restart' ? 0 : s.stepCount,
    });
  }
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    if (t.id) chrome.tabs.sendMessage(t.id, { kind: 'status' }).catch(() => undefined);
  }
  await render();
}

$('pause-btn').addEventListener('click', async () => {
  const s = await getState();
  await control(s?.state === 'paused' ? 'resume' : 'pause');
});
$('restart-btn').addEventListener('click', () => void control('restart'));
$('discard-btn').addEventListener('click', async () => {
  if (confirm('Discard this capture? Recorded steps are deleted.')) await control('discard');
});
$('finish-btn').addEventListener('click', () => void control('finish'));

input('server').value = serverUrl;
void render();
