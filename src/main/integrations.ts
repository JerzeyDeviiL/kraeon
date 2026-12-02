// Push guides to Notion / Confluence Cloud. All HTTP goes through an
// injectable fetch so tests can mock it. Tokens are stored encrypted with
// Electron safeStorage in the `integrations` settings keys.
import type { DB } from './db/index.js';
import type { Guide } from '../shared/types.js';
import { getGuide } from './db/repo/guides.js';
import { listSteps } from './db/repo/steps.js';
import { listGuideBranches } from './db/repo/branches.js';
import { getImage } from './db/repo/images.js';
import { linearizeSteps, esc, sanitizeHtml } from '../shared/exportHtml.js';
import { getSetting, setSetting } from './db/repo/settings.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Fetch = typeof fetch;

// ---------- token storage ----------
export function saveIntegrationToken(
  db: DB,
  provider: 'notion' | 'confluence',
  blob: Record<string, string>,
  encrypt: (s: string) => string | null,
): { ok: boolean; error?: string } {
  const enc = encrypt(JSON.stringify(blob));
  if (!enc) return { ok: false, error: 'Secure storage unavailable (browser mode) — token not saved' };
  setSetting(db, `integrations.${provider}`, enc);
  return { ok: true };
}

export function loadIntegrationToken(
  db: DB,
  provider: 'notion' | 'confluence',
  decrypt: (s: string) => string | null,
): Record<string, string> | null {
  const enc = getSetting(db, `integrations.${provider}`);
  if (!enc) return null;
  const raw = decrypt(enc);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ---------- shared guide → block data ----------
interface Block {
  type: 'h2' | 'h3' | 'paragraph' | 'image';
  text?: string;
  image?: { path: string; width?: number };
  branch?: string;
}

function guideBlocks(db: DB, dataDir: string, guideId: string): { guide: Guide; blocks: Block[] } {
  const guide = getGuide(db, guideId)!;
  const steps = listSteps(db, guideId);
  const branches = listGuideBranches(db, guideId);
  const items = linearizeSteps({ guide, steps, branches });
  const blocks: Block[] = [];
  for (const it of items) {
    if (it.kind === 'branch-header') {
      blocks.push({ type: 'h2', text: `Path ${it.branchKey}: ${it.branchLabel ?? ''}` });
      continue;
    }
    if (it.kind === 'branch-end') continue;
    const s = it.step!;
    blocks.push({ type: 'h3', text: s.title });
    if (s.body_html) blocks.push({ type: 'paragraph', text: stripHtml(s.body_html) });
    if (s.image_id) {
      const flat = db
        .prepare('SELECT * FROM images WHERE original_image_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(s.image_id) as { id: string; path: string; width: number | null } | undefined;
      const img = flat ?? getImage(db, s.image_id);
      if (img) blocks.push({ type: 'image', image: { path: join(dataDir, img.path), width: img.width ?? undefined } });
    }
  }
  return { guide, blocks };
}

function stripHtml(html: string): string {
  return sanitizeHtml(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------- Notion ----------
export async function pushToNotion(
  db: DB,
  dataDir: string,
  guideId: string,
  creds: { token: string; parent_page_id: string },
  fetchImpl: Fetch = fetch,
): Promise<{ url: string; pageId: string }> {
  const { guide, blocks } = guideBlocks(db, dataDir, guideId);
  const headers = {
    Authorization: `Bearer ${creds.token}`,
    'Notion-Version': '2025-09-03',
    'Content-Type': 'application/json',
  };
  const children: Record<string, unknown>[] = [];
  for (const b of blocks) {
    if (b.type === 'h2' || b.type === 'h3') {
      children.push({
        object: 'block',
        type: b.type === 'h2' ? 'heading_2' : 'heading_3',
        [b.type === 'h2' ? 'heading_2' : 'heading_3']: { rich_text: [{ type: 'text', text: { content: b.text!.slice(0, 2000) } }] },
      });
    } else if (b.type === 'paragraph') {
      children.push({
        object: 'block',
        type: 'paragraph',
        paragraph: { rich_text: [{ type: 'text', text: { content: b.text!.slice(0, 2000) } }] },
      });
    } else if (b.type === 'image' && b.image) {
      // File-upload flow: create upload → send bytes → reference in image block.
      const bytes = readFileSync(b.image.path);
      const up = await fetchImpl('https://api.notion.com/v1/file_uploads', {
        method: 'POST',
        headers,
        body: JSON.stringify({ mode: 'single_part', filename: 'step.png', content_type: 'image/png' }),
      });
      if (!up.ok) throw new Error(`Notion file_uploads: HTTP ${up.status}`);
      const upJson = (await up.json()) as { id: string };
      const send = await fetchImpl(`https://api.notion.com/v1/file_uploads/${upJson.id}/send`, {
        method: 'POST',
        headers: { Authorization: headers.Authorization, 'Notion-Version': headers['Notion-Version'], 'Content-Type': 'image/png' },
        body: bytes,
      });
      if (!send.ok) throw new Error(`Notion send: HTTP ${send.status}`);
      children.push({ object: 'block', type: 'image', image: { type: 'file_upload', file_upload: { id: upJson.id } } });
    }
    if (children.length >= 100) break; // Notion page-create cap
  }

  const existing = getTarget(db, guideId, 'notion');
  if (existing?.external_id) {
    // Archive every existing child block first (paginate), then append fresh.
    let cursor: string | undefined;
    for (;;) {
      const list = await fetchImpl(
        `https://api.notion.com/v1/blocks/${existing.external_id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`,
        { headers },
      );
      if (!list.ok) throw new Error(`Notion list children: HTTP ${list.status}`);
      const lj = (await list.json()) as { results: { id: string }[]; next_cursor: string | null; has_more: boolean };
      for (const blk of lj.results) {
        const del = await fetchImpl(`https://api.notion.com/v1/blocks/${blk.id}`, { method: 'DELETE', headers });
        if (!del.ok) throw new Error(`Notion delete block: HTTP ${del.status}`);
      }
      if (!lj.has_more) break;
      cursor = lj.next_cursor ?? undefined;
    }
    const res = await fetchImpl(`https://api.notion.com/v1/blocks/${existing.external_id}/children`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ children }),
    });
    if (!res.ok) throw new Error(`Notion update: HTTP ${res.status}`);
    return { url: existing.external_url ?? '', pageId: existing.external_id };
  }
  const res = await fetchImpl('https://api.notion.com/v1/pages', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      parent: { page_id: creds.parent_page_id },
      properties: { title: [{ text: { content: guide.title } }] },
      children,
    }),
  });
  if (!res.ok) throw new Error(`Notion pages: HTTP ${res.status}`);
  const page = (await res.json()) as { id: string; url: string };
  setTarget(db, guideId, 'notion', page.id, page.url, creds.parent_page_id);
  return { url: page.url, pageId: page.id };
}

// ---------- Confluence ----------
export async function pushToConfluence(
  db: DB,
  dataDir: string,
  guideId: string,
  creds: { site_url: string; email: string; token: string; space_key: string },
  fetchImpl: Fetch = fetch,
): Promise<{ url: string; pageId: string }> {
  const { guide, blocks } = guideBlocks(db, dataDir, guideId);
  const base = creds.site_url.replace(/\/$/, '');
  const auth = 'Basic ' + Buffer.from(`${creds.email}:${creds.token}`).toString('base64');
  const storage = blocks
    .map((b) => {
      if (b.type === 'h2') return `<h2>${esc(b.text)}</h2>`;
      if (b.type === 'h3') return `<h3>${esc(b.text)}</h3>`;
      if (b.type === 'paragraph') return `<p>${esc(b.text)}</p>`;
      if (b.type === 'image') return `<ac:image><ri:attachment ri:filename="step-${blocks.indexOf(b)}.png"/></ac:image>`;
      return '';
    })
    .join('');
  const existing = getTarget(db, guideId, 'confluence');
  const headers = { Authorization: auth, 'Content-Type': 'application/json' };
  let pageId = existing?.external_id;
  if (pageId) {
    const cur = await fetchImpl(`${base}/wiki/rest/api/content/${pageId}?expand=version`, { headers });
    if (!cur.ok) throw new Error(`Confluence get: HTTP ${cur.status}`);
    const curJson = (await cur.json()) as { version: { number: number }; title: string };
    const res = await fetchImpl(`${base}/wiki/rest/api/content/${pageId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        id: pageId, type: 'page', title: guide.title,
        version: { number: curJson.version.number + 1 },
        body: { storage: { value: storage, representation: 'storage' } },
      }),
    });
    if (!res.ok) throw new Error(`Confluence update: HTTP ${res.status}`);
  } else {
    const res = await fetchImpl(`${base}/wiki/rest/api/content`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'page', title: guide.title, space: { key: creds.space_key },
        body: { storage: { value: storage, representation: 'storage' } },
      }),
    });
    if (!res.ok) throw new Error(`Confluence create: HTTP ${res.status}`);
    pageId = ((await res.json()) as { id: string }).id;
    setTarget(db, guideId, 'confluence', pageId, `${base}/wiki/spaces/${creds.space_key}/pages/${pageId}`, creds.space_key);
  }
  // Attach images
  let n = 0;
  for (const b of blocks.filter((x) => x.type === 'image')) {
    const bytes = readFileSync(b.image!.path);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/png' }), `step-${n++}.png`);
    const res = await fetchImpl(`${base}/wiki/rest/api/content/${pageId}/child/attachment`, {
      method: 'POST',
      headers: { Authorization: auth, 'X-Atlassian-Token': 'no_check' },
      body: form,
    });
    if (!res.ok) throw new Error(`Confluence attach: HTTP ${res.status}`);
  }
  return { url: `${base}/wiki/spaces/${creds.space_key}/pages/${pageId}`, pageId: pageId! };
}

function getTarget(db: DB, guideId: string, provider: string) {
  return db
    .prepare('SELECT external_id, external_url, parent_id FROM integration_targets WHERE guide_id = ? AND provider = ?')
    .get(guideId, provider) as { external_id: string | null; external_url: string | null; parent_id: string | null } | undefined;
}

function setTarget(db: DB, guideId: string, provider: string, externalId: string, url: string, parentId: string): void {
  db.prepare(
    'INSERT INTO integration_targets (guide_id, provider, external_id, external_url, parent_id, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT (guide_id, provider) DO UPDATE SET external_id = excluded.external_id, external_url = excluded.external_url, parent_id = excluded.parent_id, updated_at = excluded.updated_at',
  ).run(guideId, provider, externalId, url, parentId, new Date().toISOString());
}
