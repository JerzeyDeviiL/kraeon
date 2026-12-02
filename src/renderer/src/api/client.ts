// API client. Works in Electron (window.kraeon) and plain browsers.

let apiBase = localStorage.getItem('kraeon.apiBase');
let resolved = false;

async function resolveBase(): Promise<string> {
  if (resolved) return apiBase ?? '';
  resolved = true;
  if (apiBase) return apiBase;
  if (window.kraeon) {
    apiBase = await window.kraeon.serverUrl();
  } else if (location.port === '5173' || location.hostname === 'localhost') {
    // vite dev server -> API on default port (overridable via kraeon.apiBase)
    apiBase = 'http://127.0.0.1:47821';
  } else {
    apiBase = ''; // same-origin: server serves the SPA
  }
  return apiBase;
}

export function getToken(): string | null {
  return localStorage.getItem('kraeon.token');
}
export function setToken(token: string | null): void {
  if (token) localStorage.setItem('kraeon.token', token);
  else localStorage.removeItem('kraeon.token');
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(
  path: string,
  opts: { method?: string; body?: unknown; formData?: FormData } = {},
): Promise<T> {
  const base = await resolveBase();
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body,
    credentials: 'include',
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status}).`;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
    } catch {
      /* non-json error */
    }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

/** Resolved absolute URL for an API path (for raw fetch calls). */
export async function apiUrl(path: string): Promise<string> {
  const base = await resolveBase();
  return `${base}${path}`;
}

/** URL for an authenticated image usable in <img src>.
 *  variant 'flattened' serves the baked (blur/redact) render when one exists. */
export function imageUrl(id: string, variant?: 'flattened'): string {
  const base = apiBase ?? '';
  const token = getToken();
  const q = new URLSearchParams();
  if (variant) q.set('variant', variant);
  if (token) q.set('token', token);
  const qs = q.toString();
  return `${base}/api/images/${id}${qs ? `?${qs}` : ''}`;
}

export { resolveBase };
