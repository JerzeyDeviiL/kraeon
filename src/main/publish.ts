// "Publish to folder": static site export — index.html + one page per guide +
// embed.html per guide + images/, all relative paths, hostable anywhere.
import { mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dialog, BrowserWindow } from 'electron';
import { basename } from 'node:path';
import { ipcHandle } from './ipcGuard.js';
import type { DB } from './db/index.js';
import type { Step, Image } from '../shared/types.js';
import { renderGuideHtml, esc, slugify } from '../shared/exportHtml.js';
import { listGuides } from './db/repo/guides.js';
import { listSteps } from './db/repo/steps.js';
import { listGuideBranches } from './db/repo/branches.js';
import { getImage } from './db/repo/images.js';
import { getWorkspace } from './db/repo/workspaces.js';

function stepImage(db: DB, step: Step): Image | null {
  if (!step.image_id) return null;
  const flat = db
    .prepare('SELECT * FROM images WHERE original_image_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(step.image_id) as Image | undefined;
  return flat ?? getImage(db, step.image_id);
}

export function publishFolder(
  db: DB,
  dataDir: string,
  workspaceId: string,
  destDir: string,
  embed = false,
): { pages: number; images: number } {
  const guides = listGuides(db, { workspaceId });
  const ws = getWorkspace(db, workspaceId);
  mkdirSync(join(destDir, 'images'), { recursive: true });
  let pages = 0;
  let images = 0;
  const index: { title: string; file: string }[] = [];
  for (const g of guides) {
    const steps = listSteps(db, g.id);
    const branches = listGuideBranches(db, g.id);
    const dims = new Map<string, { w: number; h: number }>();
    const copied = new Set<string>();
    for (const s of steps) {
      const img = stepImage(db, s);
      if (!img) continue;
      if (img.width && img.height) dims.set(s.id, { w: img.width, h: img.height });
      if (!copied.has(img.id)) {
        const src = join(dataDir, img.path);
        if (existsSync(src)) {
          copyFileSync(src, join(destDir, 'images', `${img.id}.png`));
          copied.add(img.id);
          images++;
        }
      }
    }
    const base = slugify(g.title) || 'guide';
    const html = renderGuideHtml(
      { guide: g, steps, branches, workspaceName: ws?.name },
      {
        mode: 'standalone',
        imageSrc: (s: Step) => (stepImage(db, s) ? `images/${stepImage(db, s)!.id}.png` : null),
        imgDims: (s: Step) => dims.get(s.id) ?? null,
      } as never,
    );
    writeFileSync(join(destDir, `${base}.html`), html);
    if (embed) writeFileSync(join(destDir, `${base}.embed.html`), html.replace('guide-page', 'guide-page embed'));
    index.push({ title: g.title, file: `${base}.html` });
    pages++;
  }
  const lis = index.map((i) => `<li><a href="${i.file}">${esc(i.title)}</a></li>`).join('\n');
  writeFileSync(
    join(destDir, 'index.html'),
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(ws?.name ?? 'Guides')}</title>
<style>body{font-family:Archivo,system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;color:#1a1a1a}h1{font-size:28px}li{margin:10px 0;font-size:17px}a{color:#2450ff}</style>
</head><body><h1>${esc(ws?.name ?? 'Published guides')}</h1><ul>${lis}</ul>
<p style="color:#777;font-size:13px">Published by Kraeon</p></body></html>`,
  );
  return { pages, images };
}

export function registerPublishIpc(db: DB, dataDir: string, getWindow: () => BrowserWindow | null): void {
  ipcHandle('publish:folder', async (_e, workspaceId: string) => {
    // E2E hook: env-var dir only, never a renderer-supplied path
    const e2eDir = process.env.KRAEON_E2E_OUTDIR;
    let dir = e2eDir ? join(e2eDir, basename(workspaceId)) : undefined;
    if (!dir) {
      const r = await dialog.showOpenDialog(getWindow()!, {
        title: 'Choose folder to publish into',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
      dir = r.filePaths[0];
    }
    const r = publishFolder(db, dataDir, workspaceId, dir);
    return { ok: true, dir, ...r };
  });
}
