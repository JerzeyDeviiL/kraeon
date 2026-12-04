// Guide Me: in-page guided walkthroughs + pins launcher + "Run for me"
// automation. State lives in chrome.storage.local so it survives navigations.

const TOUR_KEY = 'kraeon.tour';
const SERVER_KEY = 'kraeon.server';
const DISMISS_KEY = 'kraeon.pinDismissed';
const COBALT = '#2450ff';
const INK = '#14161f';

interface TourStep {
  id: string;
  n: number;
  kind: string;
  title: string;
  body: string;
  selector: string;
  element_text: string;
  url: string;
  branch_key: string | null;
  parent_step_id: string | null;
  image_url: string | null;
}
interface Tour {
  guide: { id: string; title: string };
  steps: TourStep[];
}
interface TourState {
  mode: 'walk' | 'run';
  source: 'api' | 'share';
  serverUrl: string;
  token: string;
  tour: Tour;
  idx: number;
  branchKey: string | null;
  confirmed: boolean;
}
interface Pin {
  id: string;
  guide_id: string;
  page_url: string;
  guide_title: string;
}

async function store<T>(key: string): Promise<T | null> {
  const s = await chrome.storage.local.get(key);
  return (s[key] as T) ?? null;
}
async function saveTour(st: TourState): Promise<void> {
  await chrome.storage.local.set({ [TOUR_KEY]: st });
}
async function clearTour(): Promise<void> {
  await chrome.storage.local.remove(TOUR_KEY);
}
async function serverCreds(): Promise<{ serverUrl: string; token: string } | null> {
  return store<{ serverUrl: string; token: string }>(SERVER_KEY);
}

// ---------- target resolution ----------
function visible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
}
function labelOf(el: Element): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return aria;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const inp = el as HTMLInputElement;
    if (inp.id) {
      const l = el.ownerDocument.querySelector(`label[for="${CSS.escape(inp.id)}"]`);
      if (l?.textContent?.trim()) return l.textContent.trim();
    }
    return inp.placeholder || inp.name || inp.value || '';
  }
  return ((el as HTMLElement).innerText ?? '').split('\n')[0] || el.getAttribute('title') || el.getAttribute('name') || '';
}
function norm(t: string): string {
  return t.replace(/\s+/g, ' ').trim().toLowerCase();
}
function findTarget(step: TourStep): Element | null {
  if (step.selector) {
    try {
      const el = document.querySelector(step.selector);
      if (el && visible(el)) return el;
    } catch { /* bad selector */ }
  }
  const want = norm(step.element_text || step.title);
  if (!want) return null;
  const cands = document.querySelectorAll('a,button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[onclick],label');
  let best: { el: Element; score: number } | null = null;
  for (const el of cands) {
    if (!visible(el)) continue;
    const t = norm(labelOf(el));
    if (!t) continue;
    let score = 0;
    if (t === want) score = 100;
    else if (t.includes(want) || want.includes(t)) score = 60 - Math.abs(t.length - want.length);
    if (score > 0 && (!best || score > best.score)) best = { el, score };
  }
  return best?.el ?? null;
}
function isSensitiveField(el: Element): boolean {
  if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password') return true;
  const ac = (el.getAttribute('autocomplete') ?? '').toLowerCase();
  return ac.startsWith('cc-') || ac.includes('password') || ac === 'one-time-code';
}

// ---------- overlay ----------
let root: HTMLElement | null = null;
let ring: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let raf = 0;
let onTargetClick: ((e: Event) => void) | null = null;
let targetEl: Element | null = null;

function teardown(): void {
  cancelAnimationFrame(raf);
  if (targetEl && onTargetClick) targetEl.removeEventListener('pointerdown', onTargetClick, true);
  targetEl = null;
  onTargetClick = null;
  root?.remove();
  ring?.remove();
  root = ring = null;
  shadow = null;
}

function ensureMount(): void {
  teardown();
  root = document.createElement('div');
  root.id = 'kraeon-guideme';
  shadow = root.attachShadow({ mode: 'open' });
  ring = document.createElement('div');
  ring.style.cssText = `position:fixed;z-index:2147483000;pointer-events:none;border:2px solid ${COBALT};border-radius:8px;box-shadow:0 0 0 4px ${COBALT}33;display:none`;
  document.documentElement.append(root, ring);
}

const GM_CSS = `
:host{all:initial}
.card{position:fixed;z-index:2147483001;font:14px/1.45 system-ui,sans-serif;background:#fff;color:${INK};
 border:1px solid #d8dbe6;border-radius:12px;box-shadow:0 8px 30px rgba(16,20,40,.18);width:320px;padding:14px}
.card *{box-sizing:border-box}
.prog{font-size:11px;color:#7a8095;letter-spacing:.04em;text-transform:uppercase;margin-bottom:6px;font-variant-numeric:tabular-nums}
.title{font-size:15px;font-weight:700;margin-bottom:4px}
.body{color:#3d4356;font-size:13px;max-height:160px;overflow:auto;margin-bottom:10px}
.row{display:flex;gap:6px;justify-content:flex-end;align-items:center}
button{font:inherit;padding:7px 12px;border-radius:8px;border:1px solid #d8dbe6;background:#fff;color:${INK};cursor:pointer}
button.pri{background:${COBALT};border-color:${COBALT};color:#fff;font-weight:600}
button.danger{color:#c22}
img{max-width:100%;border-radius:8px;border:1px solid #e3e5ee;margin-bottom:8px}
.warn{background:#fff7e6;border:1px solid #f0d9a0;border-radius:8px;padding:8px;font-size:12px;margin-bottom:8px}
.stop{position:fixed;z-index:2147483002;top:12px;right:12px;background:#c22;color:#fff;border:none;
 padding:8px 14px;border-radius:8px;font:600 13px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}`;

function place(card: HTMLElement, r: DOMRect | null): void {
  if (!r) {
    card.style.left = '50%';
    card.style.top = '30%';
    card.style.transform = 'translateX(-50%)';
    return;
  }
  card.style.transform = '';
  const below = innerHeight - r.bottom > 220;
  card.style.top = `${Math.min(Math.max(8, below ? r.bottom + 10 : r.top - 10 - card.offsetHeight), innerHeight - card.offsetHeight - 8)}px`;
  card.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - 160), innerWidth - 336)}px`;
}
function showRing(el: Element | null): void {
  if (!ring) return;
  if (!el) {
    ring.style.display = 'none';
    return;
  }
  const r = el.getBoundingClientRect();
  ring.style.display = '';
  ring.style.left = `${r.left - 4}px`;
  ring.style.top = `${r.top - 4}px`;
  ring.style.width = `${r.width + 8}px`;
  ring.style.height = `${r.height + 8}px`;
}
function trackTarget(el: Element | null, card: HTMLElement): void {
  const tick = () => {
    if (!shadow) return;
    if (el && !el.isConnected) el = findTarget(currentStep()!) ?? el;
    showRing(el);
    place(card, el ? el.getBoundingClientRect() : null);
    raf = requestAnimationFrame(tick);
  };
  tick();
}

// ---------- walkthrough ----------
let state: TourState | null = null;
function currentStep(): TourStep | null {
  if (!state) return null;
  return state.tour.steps[state.idx] ?? null;
}
function nextIdx(from: number): number {
  const steps = state!.tour.steps;
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    if (!s.branch_key || s.branch_key === state!.branchKey) return i;
  }
  return -1;
}
function prevIdx(from: number): number {
  const steps = state!.tour.steps;
  for (let i = from; i >= 0; i--) {
    const s = steps[i];
    if (!s.branch_key || s.branch_key === state!.branchKey) return i;
  }
  return -1;
}
function branchKeys(parentId: string): Map<string, string> {
  // branch_key → label from the first step title of that branch ("Path A — label" not stored; use key)
  const m = new Map<string, string>();
  for (const s of state!.tour.steps) {
    if (s.branch_key && s.parent_step_id === parentId && !m.has(s.branch_key)) m.set(s.branch_key, `Path ${s.branch_key}`);
  }
  return m;
}

async function advance(): Promise<void> {
  if (!state) return;
  const n = nextIdx(state.idx + 1);
  if (n < 0) {
    renderDone();
    await clearTour();
    return;
  }
  state.idx = n;
  await saveTour(state);
  renderStep();
}

function card(html: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.innerHTML = `<style>${GM_CSS}</style><div class="card">${html}</div>`;
  shadow!.append(wrap);
  return wrap.querySelector('.card') as HTMLElement;
}
function esc(t: string): string {
  const d = document.createElement('div');
  d.textContent = t;
  return d.innerHTML;
}
function btn(c: HTMLElement, sel: string, fn: () => void): void {
  c.querySelector(sel)?.addEventListener('click', (e) => {
    e.stopPropagation();
    fn();
  });
}

function renderStep(): void {
  const st = state;
  const step = currentStep();
  if (!st || !step) return;
  ensureMount();
  shadow!.innerHTML = `<style>${GM_CSS}</style>`;
  if (st.mode === 'run' && !st.confirmed) return renderRunConfirm();
  if (st.mode === 'run') addStop();

  // decision step → path choice
  if (step.kind === 'decision') {
    const branches = branchKeys(step.id);
    const c = card(`
      <div class="prog">Step ${step.n} · ${esc(st.tour.guide.title)}</div>
      <div class="title">${esc(step.title || 'Choose a path')}</div>
      <div class="body">${esc(step.body || 'Which path applies to you?')}</div>
      <div class="row" style="justify-content:flex-start;flex-wrap:wrap"></div>
      <div class="row"><button data-x>Exit</button><button data-b>Back</button></div>`);
    const row = c.querySelectorAll('.row')[0];
    for (const [key, label] of branches) {
      const b = document.createElement('button');
      b.className = 'pri';
      b.textContent = label;
      b.addEventListener('click', async () => {
        state!.branchKey = key;
        await saveTour(state!);
        await advance();
      });
      row.append(b);
    }
    btn(c, '[data-x]', exitTour);
    btn(c, '[data-b]', async () => {
      const p = prevIdx(state!.idx - 1);
      if (p >= 0) {
        state!.idx = p;
        await saveTour(state!);
      }
      renderStep();
    });
    trackTarget(null, c);
    return;
  }

  const el = findTarget(step);
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  targetEl = el;

  if (!el) {
    // missing-target fallback: show the screenshot
    const c = card(`
      <div class="prog">Step ${step.n} · can't find the target</div>
      <div class="title">${esc(step.title)}</div>
      <div class="warn">Kraeon couldn't find this element on the page. Here's what it looked like:</div>
      ${step.image_url ? `<img src="${esc(imgSrc(step))}" alt="">` : ''}
      <div class="body">${esc(step.body)}</div>
      <div class="row"><button data-x>Exit</button><button data-b>Back</button><button data-s class="pri">Skip →</button></div>`);
    btn(c, '[data-x]', exitTour);
    btn(c, '[data-s]', () => void advance());
    btn(c, '[data-b]', () => void back());
    trackTarget(null, c);
    return;
  }

  const run = st.mode === 'run';
  // NB: instanceof is unreliable across the isolated-world boundary — check tagName
  const tag = el.tagName;
  const isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  const pauseForUser = run && isField;
  const sensitive = pauseForUser && isSensitiveField(el);
  const c = card(`
    <div class="prog">Step ${step.n} of ${st.tour.steps.length} · ${esc(st.tour.guide.title)}</div>
    <div class="title">${esc(step.title || `Step ${step.n}`)}</div>
    ${step.body ? `<div class="body">${esc(step.body)}</div>` : ''}
    ${sensitive ? `<div class="warn">This looks like a sensitive field — Kraeon never fills passwords or secrets. Type it yourself, then Continue.</div>` : ''}
    ${pauseForUser && !sensitive ? `<div class="warn">Fill this field, then Continue.</div>` : ''}
    ${run && !pauseForUser ? `<div class="warn">Kraeon is performing this step for you…</div>` : ''}
    <div class="row">
      <button data-x>Exit</button>
      <button data-b>Back</button>
      ${pauseForUser ? '<button data-c class="pri">Continue →</button>' : run ? '' : '<button data-n class="pri">Next →</button>'}
    </div>`);
  btn(c, '[data-x]', exitTour);
  btn(c, '[data-b]', () => void back());
  btn(c, '[data-n]', () => void advance());
  btn(c, '[data-c]', () => void advance());
  if (run && !pauseForUser) {
    // Run-for-me: perform click/select steps automatically, then advance.
    setTimeout(() => {
      if (!el.isConnected) return;
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      (el as HTMLElement).click?.();
      setTimeout(() => void advance(), 500);
    }, 700);
  }
  if (!run) {
    // walk mode: auto-advance when the user clicks the target themselves
    onTargetClick = () => {
      setTimeout(() => void advance(), 250);
    };
    el.addEventListener('pointerdown', onTargetClick, true);
  }
  trackTarget(el, c);
}

async function back(): Promise<void> {
  const p = prevIdx(state!.idx - 1);
  if (p >= 0) {
    state!.idx = p;
    await saveTour(state!);
  }
  renderStep();
}

function renderRunConfirm(): void {
  const st = state!;
  const c = card(`
    <div class="prog">Run for me · ${esc(st.tour.guide.title)}</div>
    <div class="title">Kraeon will perform ${st.tour.steps.length} actions on this site</div>
    <div class="body">It clicks buttons and links for you, and pauses so you can fill fields — it never types passwords or secrets. You can stop at any time.</div>
    <div class="row"><button data-x>Cancel</button><button data-go class="pri">Start</button></div>`);
  btn(c, '[data-x]', exitTour);
  btn(c, '[data-go]', async () => {
    st.confirmed = true;
    await saveTour(st);
    renderStep();
  });
  trackTarget(null, c);
}

function addStop(): void {
  const s = document.createElement('button');
  s.className = 'stop';
  s.textContent = '■ Stop';
  s.addEventListener('click', () => void exitTour());
  shadow!.append(s);
}

function renderDone(): void {
  ensureMount();
  const c = card(`
    <div class="prog">${esc(state?.tour.guide.title ?? '')}</div>
    <div class="title">Done — end of the guide.</div>
    <div class="row"><button data-x class="pri">Close</button></div>`);
  btn(c, '[data-x]', () => teardown());
  trackTarget(null, c);
}

async function exitTour(): Promise<void> {
  await clearTour();
  teardown();
  state = null;
}

function imgSrc(step: TourStep): string {
  const u = step.image_url ?? '';
  if (u.startsWith('http')) return u;
  const base = state?.serverUrl ?? '';
  if (state?.source === 'api' && state.token) return `${base}${u}${u.includes('?') ? '&' : '?'}token=${encodeURIComponent(state.token)}`;
  return `${base}${u}`;
}

export async function startTour(tour: Tour, mode: 'walk' | 'run', source: 'api' | 'share'): Promise<void> {
  const creds = await serverCreds();
  state = {
    mode,
    source,
    serverUrl: source === 'share' ? location.origin : creds?.serverUrl ?? location.origin,
    token: source === 'share' ? '' : creds?.token ?? '',
    tour,
    idx: 0,
    branchKey: null,
    confirmed: false,
  };
  await saveTour(state);
  renderStep();
}

// ---------- pins launcher ----------
function globToRegex(glob: string): RegExp {
  return new RegExp('^' + glob.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

// API calls go through the service worker — page-origin fetches are CORS-blocked.
function bgApi<T>(path: string): Promise<T | null> {
  return chrome.runtime
    .sendMessage({ kind: 'api', path })
    .then((r: { ok: boolean; data: T }) => (r?.ok ? r.data : null))
    .catch(() => null);
}

async function checkPins(): Promise<void> {
  const creds = await serverCreds();
  if (!creds?.token) return;
  const dismissed = (await store<Record<string, boolean>>(DISMISS_KEY)) ?? {};
  if (dismissed[location.host]) return;
  const res = await bgApi<{ pins: Pin[] }>('/api/pins');
  if (!res) return;
  const pins = res.pins.filter((p) => {
    try {
      return globToRegex(p.page_url).test(location.href);
    } catch {
      return false;
    }
  });
  if (!pins.length) return;
  chrome.runtime.sendMessage({ kind: 'pins-badge', count: pins.length }).catch(() => undefined);

  const host = document.createElement('div');
  const sh = host.attachShadow({ mode: 'open' });
  sh.innerHTML = `<style>${GM_CSS}
.launcher{position:fixed;bottom:16px;right:16px;z-index:2147483000;font:13px system-ui;background:#fff;border:1px solid #d8dbe6;border-radius:12px;box-shadow:0 8px 30px rgba(16,20,40,.18);padding:12px;width:280px}
.hd{display:flex;justify-content:space-between;align-items:center;font-weight:700;margin-bottom:8px}
.pin{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-top:1px solid #eef0f6}
.pin .t{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mini{padding:4px 8px;font-size:12px}</style>
  <div class="launcher"><div class="hd"><span>📌 ${pins.length} guide${pins.length > 1 ? 's' : ''} for this page</span><button data-x class="mini">Dismiss</button></div></div>`;
  const list = sh.querySelector('.launcher')!;
  for (const p of pins) {
    const row = document.createElement('div');
    row.className = 'pin';
    row.innerHTML = `<span class="t">${esc(p.guide_title ?? 'Guide')}</span>`;
    const open = document.createElement('button');
    open.className = 'mini';
    open.textContent = 'Open';
    open.addEventListener('click', () => {
      window.open(`${creds.serverUrl}/#/guides/${p.guide_id}`, '_blank');
    });
    const gm = document.createElement('button');
    gm.className = 'mini pri';
    gm.textContent = 'Guide me';
    gm.addEventListener('click', async () => {
      const tour = await bgApi<Tour>(`/api/guides/${p.guide_id}/tour`);
      if (!tour) return;
      host.remove();
      await startTour(tour, 'walk', 'api');
    });
    row.append(open, gm);
    list.append(row);
  }
  sh.querySelector('[data-x]')?.addEventListener('click', async () => {
    dismissed[location.host] = true;
    await chrome.storage.local.set({ [DISMISS_KEY]: dismissed });
    host.remove();
  });
  document.documentElement.append(host);
}

// ---------- share page handshake ----------
function shareHandshake(): void {
  if (!location.pathname.startsWith('/s/')) return;
  window.postMessage({ kraeon: 'ext-ready' }, '*');
  window.addEventListener('message', async (e) => {
    const d = e.data as { kraeon?: string; token?: string };
    if (d?.kraeon !== 'guideme' || !d.token) return;
    try {
      const res = await fetch(`/s/${d.token}/guide.json`);
      if (!res.ok) return;
      const tour = (await res.json()) as Tour;
      await startTour(tour, 'walk', 'share');
    } catch { /* fetch failed */ }
  });
}

// ---------- entry ----------
chrome.runtime.onMessage.addListener((msg: { kind: string; tour?: Tour; mode?: 'walk' | 'run' }) => {
  if (msg.kind === 'kraeon-start-tour' && msg.tour) void startTour(msg.tour, msg.mode ?? 'walk', 'api');
});

async function init(): Promise<void> {
  shareHandshake();
  const st = await store<TourState>(TOUR_KEY);
  if (st?.tour) {
    state = st;
    // Resume across navigations: the previous page may have unloaded before the
    // step index was saved, so scan forward for the first step matching this
    // page (recorded URL prefix or a resolvable target).
    for (let i = st.idx; i < st.tour.steps.length; i++) {
      const s = st.tour.steps[i];
      if (s.branch_key && s.branch_key !== st.branchKey) continue;
      const urlMatch = s.url && location.href.startsWith(s.url.split('?')[0].split('#')[0]);
      if (urlMatch || findTarget(s)) {
        st.idx = i;
        await saveTour(st);
        renderStep();
        return;
      }
    }
    // no step matched this page: if the pending step carries no URL, still
    // render it so the missing-target fallback can help the user
    const pending = st.tour.steps[st.idx];
    if (pending && !pending.url && (!pending.branch_key || pending.branch_key === st.branchKey)) {
      renderStep();
      return;
    }
  }
  void checkPins();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void init());
else void init();
