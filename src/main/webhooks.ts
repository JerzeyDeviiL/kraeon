// Webhook dispatch: persisted queue (survives restart), HMAC-SHA256 signature,
// exponential backoff retries. Delivery log lives in webhook_deliveries.
import { createHmac, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { DB } from './db/index.js';

export const WEBHOOK_EVENTS = [
  'guide.created',
  'guide.updated',
  'guide.published',
  'guide.deleted',
  'guide.viewed',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 5000;

/** Queue an event for all matching webhooks in a workspace. */
export function enqueueWebhook(
  db: DB,
  workspaceId: string,
  event: WebhookEvent,
  payload: Record<string, unknown>,
): void {
  const hooks = db
    .prepare('SELECT id, events_json FROM webhooks WHERE workspace_id = ?')
    .all(workspaceId) as { id: string; events_json: string }[];
  const body = JSON.stringify({ event, workspace_id: workspaceId, at: new Date().toISOString(), data: payload });
  for (const h of hooks) {
    let events: string[] = [];
    try {
      events = JSON.parse(h.events_json || '[]');
    } catch {
      /* ignore */
    }
    if (!events.includes(event)) continue;
    db.prepare(
      "INSERT INTO webhook_deliveries (id, webhook_id, event, payload_json, status, attempts, next_attempt_at, created_at) VALUES (?,?,?,?, 'pending', 0, ?, ?)",
    ).run(randomUUID(), h.id, event, body, new Date().toISOString(), new Date().toISOString());
  }
}

export function signPayload(secret: string, timestamp: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

// ---- SSRF guard ----
// Webhook targets are user-supplied URLs; refuse anything that resolves to a
// non-public address. Private LAN ranges stay allowed (self-hosted receivers).

function isBlockedAddress(ip: string): boolean {
  // IPv4-mapped IPv6 (::ffff:127.0.0.1) — judge by the embedded v4 part
  if (isIP(ip) === 6 && ip.includes('.')) ip = ip.slice(ip.lastIndexOf(':') + 1);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || // unspecified
      a === 127 || // loopback
      (a === 169 && b === 254) || // link-local
      a >= 224 // multicast 224-239, reserved/broadcast 240-255
    );
  }
  if (isIP(ip) === 6) {
    if (ip === '::' || ip === '::1') return true; // unspecified / loopback
    const first = parseInt(ip.split(':')[0] || '0', 16);
    if ((first & 0xff00) === 0xff00) return true; // multicast ff00::/8
    if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
    return false;
  }
  return true; // not an IP literal — shouldn't happen post-lookup
}

/** True when the URL is http(s) and every resolved address is public. */
export async function webhookUrlAllowed(raw: string): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname;
  let addrs: string[];
  if (isIP(host)) {
    addrs = [host];
  } else {
    try {
      addrs = (await lookup(host, { all: true })).map((r) => r.address);
    } catch {
      return false;
    }
  }
  return addrs.length > 0 && addrs.every((a) => !isBlockedAddress(a));
}

async function deliver(
  db: DB,
  row: { id: string; webhook_id: string; payload_json: string },
  fetchImpl: typeof fetch,
): Promise<void> {
  const hook = db
    .prepare('SELECT url, secret FROM webhooks WHERE id = ?')
    .get(row.webhook_id) as { url: string; secret: string | null } | undefined;
  if (!hook) {
    db.prepare("UPDATE webhook_deliveries SET status = 'failed', error = 'webhook deleted' WHERE id = ?").run(row.id);
    return;
  }
  const ts = Math.floor(Date.now() / 1000).toString();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Kraeon-Timestamp': ts,
    'User-Agent': 'Kraeon-Webhook/1.0',
  };
  if (hook.secret) headers['X-Kraeon-Signature'] = signPayload(hook.secret, ts, row.payload_json);
  try {
    // re-check at delivery time (DNS may have changed since registration)
    // and never follow redirects — a public URL could bounce to an internal one
    if (!(await webhookUrlAllowed(hook.url))) throw new Error('Webhook URL resolves to a blocked address');
    const res = await fetchImpl(hook.url, {
      method: 'POST',
      headers,
      body: row.payload_json,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      db.prepare("UPDATE webhook_deliveries SET status = 'delivered', attempts = attempts + 1, response_code = ? WHERE id = ?").run(res.status, row.id);
    } else {
      scheduleRetry(db, row.id, `HTTP ${res.status}`, res.status);
    }
  } catch (err) {
    scheduleRetry(db, row.id, err instanceof Error ? err.message : 'network error', null);
  }
}

function scheduleRetry(db: DB, id: string, error: string, code: number | null): void {
  const row = db.prepare('SELECT attempts FROM webhook_deliveries WHERE id = ?').get(id) as { attempts: number };
  const attempts = row.attempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    db.prepare("UPDATE webhook_deliveries SET status = 'failed', attempts = ?, response_code = ?, error = ? WHERE id = ?").run(attempts, code, error, id);
  } else {
    const next = new Date(Date.now() + BASE_DELAY_MS * 2 ** (attempts - 1)).toISOString();
    db.prepare("UPDATE webhook_deliveries SET attempts = ?, next_attempt_at = ?, response_code = ?, error = ? WHERE id = ?").run(attempts, next, code, error, id);
  }
}

let timer: NodeJS.Timeout | null = null;

/** Poll due deliveries every few seconds; injectable fetch for tests. */
export function startWebhookWorker(db: DB, fetchImpl: typeof fetch = fetch): void {
  if (timer) return;
  timer = setInterval(() => {
    const due = db
      .prepare("SELECT id, webhook_id, payload_json FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? LIMIT 10")
      .all(new Date().toISOString()) as { id: string; webhook_id: string; payload_json: string }[];
    for (const row of due) void deliver(db, row, fetchImpl);
  }, 3000);
  timer.unref?.();
}

export function stopWebhookWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Synchronous flush for tests: process all currently-due deliveries. */
export async function flushWebhooks(db: DB, fetchImpl: typeof fetch = fetch): Promise<void> {
  for (;;) {
    const due = db
      .prepare("SELECT id, webhook_id, payload_json FROM webhook_deliveries WHERE status = 'pending' AND next_attempt_at <= ? LIMIT 10")
      .all(new Date().toISOString()) as { id: string; webhook_id: string; payload_json: string }[];
    if (!due.length) return;
    for (const row of due) await deliver(db, row, fetchImpl);
  }
}
