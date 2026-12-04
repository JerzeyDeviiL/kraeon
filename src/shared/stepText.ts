import type { CaptureEvent } from './types.js';

// Rule-based step title generation (NOT AI) from a captured event.

const MAX_LABEL = 60;

function clean(s: string | undefined | null): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function truncate(s: string, max = MAX_LABEL): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function label(e: CaptureEvent): string {
  return truncate(clean(e.label || e.value || ''));
}

const ROLE_HINTS = new Set(['button', 'link', 'tab', 'checkbox', 'menuitem', 'radio', 'option', 'field']);

function roleHint(e: CaptureEvent): string {
  const role = e.role?.toLowerCase().replace(/\s+/g, ' ');
  if (role && ROLE_HINTS.has(role)) return ` ${role === 'menuitem' ? 'menu item' : role}`;
  const tag = e.tag?.toLowerCase();
  if (tag === 'a') return ' link';
  if (tag === 'button') return ' button';
  return '';
}

export function stepTitle(e: CaptureEvent): string {
  const text = label(e);
  switch (e.type) {
    case 'click': {
      // the clicked element's name beats the window title (desktop UIA name)
      if (text) return `Click${roleHint(e)} "${text}"`;
      if (e.windowTitle) return `Click in "${truncate(clean(e.windowTitle))}"`;
      return 'Click';
    }
    case 'input': {
      if (e.windowTitle) return `Type text in "${truncate(clean(e.windowTitle))}"`;
      const field = text || 'field';
      if (e.sensitive || e.value === undefined || e.value === '') {
        return `Type into "${field}"`;
      }
      return `Type "${truncate(clean(e.value), 40)}" into "${field}"`;
    }
    case 'select': {
      const opt = e.value ? `"${truncate(clean(e.value), 40)}"` : 'an option';
      return `Select ${opt} from "${text || 'field'}"`;
    }
    case 'key': {
      const combo = clean(e.value) || 'Enter';
      return `Press ${combo}`;
    }
    case 'navigate': {
      const page = clean(e.pageTitle) || clean(e.url) || 'page';
      return `Navigate to "${truncate(page)}"`;
    }
  }
}
