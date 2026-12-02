import { getState } from './shared.js';

const HUD_ID = 'kraeon-hud';
let attached = false;
let hud: HTMLElement | null = null;
let hudCount = 0;
let capPaused = false;
function setHudPaused(p: boolean): void {
  capPaused = p;
  const btn = hud?.shadowRoot?.querySelector('.pause');
  if (btn) btn.textContent = p ? 'Resume' : 'Pause';
}
let pendingInput: { el: Element; value: string; sensitive: boolean } | null = null;

// ---------- selectors + labels ----------

function buildSelector(el: Element): string {
  const doc = el.ownerDocument;
  const id = el.getAttribute('id');
  if (id && doc.querySelectorAll(`#${CSS.escape(id)}`).length === 1) return `#${id}`;
  const testAttr =
    el.getAttribute('data-testid') ?? el.getAttribute('data-test') ?? el.getAttribute('data-cy');
  if (testAttr) return `[data-testid="${testAttr}"]`;
  const aria = el.getAttribute('aria-label');
  if (aria) return `${el.tagName.toLowerCase()}[aria-label="${aria}"]`;
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== doc.documentElement && parts.length < 6) {
    const parent: Element | null = cur.parentElement;
    if (!parent) break;
    const sameTag = [...parent.children].filter(
      (c) => c.tagName.toLowerCase() === cur!.tagName.toLowerCase(),
    );
    const nth = sameTag.indexOf(cur) + 1;
    parts.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${nth})`);
    cur = parent;
  }
  return parts.join(' > ');
}

function accessibleLabel(el: Element): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return aria.trim();
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const t = labelledBy
      .split(' ')
      .map((id) => el.ownerDocument.getElementById(id)?.textContent?.trim())
      .filter(Boolean)
      .join(' ');
    if (t) return t;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el.id) {
      const lbl = el.ownerDocument.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl?.textContent?.trim()) return lbl.textContent.trim();
    }
    const wrapping = el.closest('label');
    if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
    if (el instanceof HTMLInputElement && el.placeholder) return el.placeholder;
    if ((el as HTMLInputElement).name) return (el as HTMLInputElement).name;
  }
  const text = (el as HTMLElement).innerText?.trim();
  if (text) return text.split('\n')[0];
  return (
    el.getAttribute('title') ??
    el.getAttribute('alt') ??
    el.getAttribute('name') ??
    el.getAttribute('value') ??
    ''
  ).trim();
}

function isSensitive(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') return true;
  const ac = el.getAttribute('autocomplete') ?? '';
  if (/^(cc-|one-time-code|new-password|current-password)/.test(ac)) return true;
  return false;
}

function implicitRole(el: Element): string {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a' && el.getAttribute('href')) return 'link';
  if (tag === 'button') return 'button';
  if (tag === 'select') return 'combobox';
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox') return 'checkbox';
    if (el.type === 'radio') return 'radio';
    return 'textbox';
  }
  if (tag === 'textarea') return 'textbox';
  if (tag === 'summary') return 'button';
  return tag;
}

function eventBase(e: MouseEvent | Event, el: Element) {
  const rect = el.getBoundingClientRect();
  const me = e as MouseEvent;
  return {
    x: typeof me.clientX === 'number' ? me.clientX : rect.x + rect.width / 2,
    y: typeof me.clientY === 'number' ? me.clientY : rect.y + rect.height / 2,
    vw: window.innerWidth,
    vh: window.innerHeight,
    dpr: window.devicePixelRatio || 1,
    rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    url: location.href,
    pageTitle: document.title,
    ts: new Date().toISOString(),
  };
}

let port: chrome.runtime.Port | null = null;
function getPort(): chrome.runtime.Port {
  if (!port) {
    port = chrome.runtime.connect({ name: 'kraeon-events' });
    port.onDisconnect.addListener(() => {
      port = null; // reconnect lazily on next event
    });
  }
  return port;
}

function send(event: Record<string, unknown>): void {
  try {
    getPort().postMessage({ kind: 'event', event });
  } catch {
    port = null; // reconnect lazily on next event
  }
}

function commitPendingInput(): void {
  if (!pendingInput) return;
  const { el, value, sensitive } = pendingInput;
  pendingInput = null;
  send({
    ...eventBase(new Event('change'), el),
    type: el instanceof HTMLSelectElement ? 'select' : 'input',
    label: accessibleLabel(el),
    role: implicitRole(el),
    tag: el.tagName.toLowerCase(),
    selector: buildSelector(el),
    value: sensitive ? undefined : value,
    sensitive,
  });
}

// ---------- listeners (attached in capture phase) ----------

function onPointerDown(e: PointerEvent): void {
  const el = e.target as Element;
  if (el.closest(`#${HUD_ID}`)) return;
  if (e.button !== 0 && e.button !== 2) return;
  commitPendingInput();
  // skip clicks in editable text fields — those become 'input' steps
  if (el instanceof HTMLInputElement && /^(text|email|search|url|tel|number)$/.test(el.type)) return;
  if (el instanceof HTMLTextAreaElement) return;
  send({
    ...eventBase(e, el),
    type: 'click',
    label: accessibleLabel(el),
    role: implicitRole(el),
    tag: el.tagName.toLowerCase(),
    selector: buildSelector(el),
  });
}

function onInput(e: Event): void {
  const el = e.target as Element;
  if (el.closest(`#${HUD_ID}`)) return;
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
  if (el instanceof HTMLInputElement && !/^(text|email|search|url|tel|number|password)$/.test(el.type))
    return;
  pendingInput = {
    el,
    value: el.value,
    sensitive: isSensitive(el),
  };
}

function onChange(e: Event): void {
  const el = e.target as Element;
  if (el.closest(`#${HUD_ID}`)) return;
  if (el instanceof HTMLSelectElement) {
    commitPendingInput();
    send({
      ...eventBase(e, el),
      type: 'select',
      label: accessibleLabel(el),
      role: 'combobox',
      tag: 'select',
      selector: buildSelector(el),
      value: el.options[el.selectedIndex]?.textContent?.trim() ?? el.value,
    });
    return;
  }
  commitPendingInput();
}

function onBlur(e: FocusEvent): void {
  if (pendingInput && e.target === pendingInput.el) commitPendingInput();
}

function onKeyDown(e: KeyboardEvent): void {
  if ((e.target as Element)?.closest(`#${HUD_ID}`)) return;
  const combo: string[] = [];
  if (e.ctrlKey || e.metaKey) combo.push('Ctrl');
  if (e.altKey) combo.push('Alt');
  if (e.shiftKey) combo.push('Shift');
  const isCombo = combo.length > 0;
  if (e.key === 'Enter' && !isCombo) {
    commitPendingInput();
    send({
      ...eventBase(e, (e.target as Element) ?? document.body),
      type: 'key',
      label: accessibleLabel((e.target as Element) ?? document.body),
      value: 'Enter',
    });
    return;
  }
  if (isCombo && e.key.length === 1) {
    commitPendingInput();
    send({
      ...eventBase(e, (e.target as Element) ?? document.body),
      type: 'key',
      label: accessibleLabel((e.target as Element) ?? document.body),
      value: [...combo, e.key.toUpperCase()].join('+'),
    });
  }
}

// ---------- HUD (shadow DOM pill) ----------

function mountHud(): void {
  if (hud) return;
  hud = document.createElement('div');
  hud.id = HUD_ID;
  const root = hud.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host { position: fixed; bottom: 16px; right: 16px; z-index: 2147483647; }
      .pill { display:flex; align-items:center; gap:8px; background:#1E2A36; color:#E9E4D8;
        font:600 13px/1 'Archivo Variable',system-ui,sans-serif; padding:8px 12px;
        border-radius:20px; box-shadow:0 1px 2px rgba(31,35,40,.06),0 4px 12px rgba(31,35,40,.2); }
      .dot { width:9px; height:9px; border-radius:50%; background:#C8372D; }
      button { background:none; border:1px solid rgba(233,228,216,.35); color:inherit;
        border-radius:4px; font:inherit; font-size:12px; padding:3px 8px; cursor:pointer; }
    </style>
    <div class="pill">
      <span class="dot"></span>
      <span class="count">0 steps</span>
      <button class="pause" title="Pause">Pause</button>
      <button class="finish" title="Finish">Finish</button>
    </div>`;
  hud.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:2147483647;';
  root.querySelector('.pause')!.addEventListener('click', () => {
    try {
      getPort().postMessage({ kind: 'control', action: capPaused ? 'resume' : 'pause' });
    } catch {
      /* port closed */
    }
  });
  root.querySelector('.finish')!.addEventListener('click', () => {
    try {
      getPort().postMessage({ kind: 'control', action: 'finish' });
    } catch {
      /* port closed */
    }
  });
  const mount = () => document.documentElement.appendChild(hud!);
  if (document.documentElement) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
}

function unmountHud(): void {
  hud?.remove();
  hud = null;
}

function setHudCount(n: number): void {
  hudCount = n;
  const el = hud?.shadowRoot?.querySelector('.count');
  if (el) el.textContent = `${n} step${n === 1 ? '' : 's'}`;
}

// ---------- state sync ----------

async function sync(): Promise<void> {
  const s = await getState();
  // Never inject the HUD or record on the Kraeon app itself.
  const ownOrigin = (() => {
    try {
      return !!s && new URL(s.serverUrl).origin === location.origin;
    } catch {
      return false;
    }
  })();
  const active = !!s && !ownOrigin && (s.state === 'recording' || s.state === 'paused');
  if (active && !attached) {
    attached = true;
    hudCount = s!.stepCount;
    capPaused = s!.state === 'paused';
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('input', onInput, true);
    window.addEventListener('change', onChange, true);
    window.addEventListener('blur', onBlur, true);
    window.addEventListener('keydown', onKeyDown, true);
    mountHud();
    setHudCount(hudCount);
    setHudPaused(capPaused);
  } else if (!active && attached) {
    attached = false;
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('input', onInput, true);
    window.removeEventListener('change', onChange, true);
    window.removeEventListener('blur', onBlur, true);
    window.removeEventListener('keydown', onKeyDown, true);
    unmountHud();
  }
}

chrome.runtime.onMessage.addListener((msg: { kind: string; action?: string; count?: number }) => {
  if (msg.kind === 'hud') {
    if (!hud) return;
    hud.style.visibility = msg.action === 'hide' ? 'hidden' : 'visible';
    return;
  }
  if (msg.kind === 'status') {
    if (typeof msg.count === 'number') setHudCount(msg.count);
    if (typeof (msg as { paused?: boolean }).paused === 'boolean')
      setHudPaused((msg as { paused?: boolean }).paused!);
    void sync();
  }
});

void sync();
