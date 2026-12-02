// Guide export runner: gathers data, enforces the pending-PII gate, bakes
// step images, and produces each format. Works in Electron (save dialogs,
// printToPDF) and plain browsers (downloads/print).
import { zipSync, strToU8 } from 'fflate';
import type { Guide, Step, StepBranch } from '../../../shared/types';
import {
  renderGuideHtml, renderGuideMarkdown, renderMagicCopyHtml, stepImageName,
  slugify, withFont, linearizeSteps,
  type ExportData,
} from '../../../shared/exportHtml';
import { api, imageUrl } from '../api/client';
import { scanGuide } from './piiQueue';
import { composeStepImage, loadImage } from './compose';
import archivoWoff2 from '@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2?inline';
import { buildGif } from './gif';
import { encodeSlideshow } from './slideshow';

export type ExportKind =
  | 'pdf' | 'html' | 'markdown' | 'screenshots' | 'gif' | 'video' | 'magic' | 'copymd';

export interface ExportProgress {
  phase: string;
  fraction: number;
}

// ---------- data ----------

async function fetchExportData(guideId: string): Promise<ExportData> {
  const { guide } = await api<{ guide: Guide }>(`/api/guides/${guideId}`);
  const { steps, branches } = await api<{ steps: Step[]; branches: StepBranch[] }>(
    `/api/guides/${guideId}/steps`,
  );
  const { workspaces } = await api<{ workspaces: { id: string; name: string }[] }>(
    '/api/me',
  ).catch(() => ({ workspaces: [] }));
  const { user } = await api<{ user: { name: string } }>('/api/me').catch(() => ({
    user: { name: '' },
  }));
  return {
    guide, steps, branches,
    workspaceName: workspaces.find((w) => w.id === guide.workspace_id)?.name ?? '',
    authorName: guide.author_name ?? user.name ?? '',
  };
}

/** Refuse (after running the scan) while any step is pending a PII scan. */
export async function ensurePiiClear(
  guideId: string,
  onProgress?: (msg: string) => void,
): Promise<void> {
  const { steps } = await api<{ steps: Step[] }>(`/api/guides/${guideId}/pii-pending`);
  if (!steps.length) return;
  onProgress?.(`Scanning ${steps.length} step${steps.length > 1 ? 's' : ''} for sensitive data…`);
  await scanGuide(guideId);
  const again = await api<{ steps: Step[] }>(`/api/guides/${guideId}/pii-pending`);
  if (again.steps.length) {
    throw new Error('Some steps are still waiting for a sensitive-data scan. Try again shortly.');
  }
}

// ---------- image helpers ----------

async function dataUri(url: string): Promise<string> {
  const res = await fetch(url);
  const buf = await res.arrayBuffer();
  const mime = url.includes('.webp') ? 'image/webp' : 'image/png';
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

async function imageDims(steps: Step[]): Promise<Map<string, { w: number; h: number }>> {
  const map = new Map<string, { w: number; h: number }>();
  await Promise.all(
    steps.filter((s) => s.image_id).map(async (s) => {
      try {
        const img = await loadImage(imageUrl(s.image_id!, 'flattened'));
        map.set(s.id, { w: img.naturalWidth, h: img.naturalHeight });
      } catch { /* skip */ }
    }),
  );
  return map;
}

function saveBlob(name: string, data: Uint8Array | Blob, filterName: string, ext: string): Promise<string | null> {
  const bytes = data instanceof Blob ? null : data;
  if (window.kraeon?.saveFile) {
    const p = bytes ? Promise.resolve(bytes) : (data as Blob).arrayBuffer().then((b) => new Uint8Array(b));
    const dir = localStorage.getItem('kraeon.exportDir');
    return p.then((u8) => window.kraeon!.saveFile(name, u8, filterName, ext, dir ? `${dir}/${name}` : undefined))
      .then((r) => (r.ok ? (r.path ?? name) : null));
  }
  const blob = data instanceof Blob ? data : new Blob([data.buffer as ArrayBuffer]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return Promise.resolve(name);
}

// ---------- runner ----------

export interface ExportResult {
  ok: boolean;
  message: string;
}

export async function runExport(
  kind: ExportKind,
  guideId: string,
  opts: {
    gifSecs?: number;
    videoSecs?: number;
    pdfPageSize?: string;
    onProgress?: (p: ExportProgress) => void;
    cancelled?: () => boolean;
  } = {},
): Promise<ExportResult> {
  const prog = (phase: string, fraction = 0) => opts.onProgress?.({ phase, fraction });
  prog('Gathering guide data…');
  await ensurePiiClear(guideId, (m) => prog(m));
  const data = await fetchExportData(guideId);
  const fileBase = slugify(data.guide.title);
  const items = linearizeSteps(data);
  const numByStep = new Map(items.filter((i) => i.step).map((i) => [i.step!.id, i.number ?? '']));

  if (kind === 'pdf') {
    prog('Rendering…');
    const dims = await imageDims(data.steps);
    const html = renderGuideHtml(data, {
      mode: 'print',
      imageSrc: (s: Step) => (s.image_id ? imageUrl(s.image_id, 'flattened') : null),
      imgDims: (s: Step) => dims.get(s.id) ?? null,
    } as Parameters<typeof renderGuideHtml>[1]);
    if (window.kraeon?.exportPdf) {
      const dir = localStorage.getItem('kraeon.exportDir');
      const r = await window.kraeon.exportPdf(html, `${fileBase}.pdf`, opts.pdfPageSize ?? 'A4',
        dir ? `${dir}/${fileBase}.pdf` : undefined);
      return { ok: !!r.ok, message: r.ok ? `Saved ${r.path}` : 'Cancelled' };
    }
    const w = window.open('', '_blank');
    if (!w) return { ok: false, message: 'Popup blocked' };
    w.document.write(html); w.document.close();
    w.onload = () => w.print();
    return { ok: true, message: 'Print view opened' };
  }

  if (kind === 'html') {
    prog('Embedding images…');
    const dims = await imageDims(data.steps);
    const uriMap = new Map<string, string>();
    for (const s of data.steps) {
      if (s.image_id) uriMap.set(s.id, await dataUri(imageUrl(s.image_id, 'flattened')));
    }
    let html = renderGuideHtml(data, {
      mode: 'standalone',
      imageSrc: (s: Step) => uriMap.get(s.id) ?? null,
      imgDims: (s: Step) => dims.get(s.id) ?? null,
    } as Parameters<typeof renderGuideHtml>[1]);
    html = withFont(html, archivoWoff2.split('base64,')[1] ?? '');
    const saved = await saveBlob(`${fileBase}.html`, strToU8(html), 'HTML', 'html');
    return { ok: !!saved, message: saved ? `Saved ${saved}` : 'Cancelled' };
  }

  // baked-image formats
  const baked = new Map<string, HTMLCanvasElement>();
  if (['markdown', 'screenshots', 'gif', 'video', 'magic', 'copymd'].includes(kind)) {
    let i = 0;
    for (const it of items) {
      if (!it.step?.image_id) continue;
      prog(`Baking image ${++i}…`, i / (items.length + 1));
      const c = await composeStepImage(it.step, it.number ?? '');
      if (c) baked.set(it.step.id, c);
      if (opts.cancelled?.()) return { ok: false, message: 'Cancelled' };
    }
  }
  const canvasPng = async (c: HTMLCanvasElement): Promise<Uint8Array> =>
    new Promise((res, rej) =>
      c.toBlob((b) => (b ? b.arrayBuffer().then((d) => res(new Uint8Array(d))) : rej()), 'image/png'));

  if (kind === 'markdown' || kind === 'copymd') {
    const files: Record<string, Uint8Array> = {};
    if (kind === 'markdown') {
      for (const [sid, c] of baked) {
        const s = data.steps.find((x) => x.id === sid)!;
        const idx = [...baked.keys()].indexOf(sid);
        files[`images/${stepImageName(s, idx)}`] = await canvasPng(c);
      }
    }
    const md = renderGuideMarkdown(data, (s) => {
      const b = baked.get(s.id);
      if (!b) return null;
      const idx = [...baked.keys()].indexOf(s.id);
      return kind === 'markdown' ? `images/${stepImageName(s, idx)}` : null;
    });
    if (kind === 'copymd') {
      await navigator.clipboard.writeText(md);
      return { ok: true, message: 'Markdown copied' };
    }
    files['guide.md'] = strToU8(md);
    const zip = zipSync(files);
    const saved = await saveBlob(`${fileBase}-markdown.zip`, zip, 'ZIP', 'zip');
    return { ok: !!saved, message: saved ? `Saved ${saved}` : 'Cancelled' };
  }

  if (kind === 'screenshots') {
    const files: Record<string, Uint8Array> = {};
    let i = 0;
    for (const [sid, c] of baked) {
      const s = data.steps.find((x) => x.id === sid)!;
      files[stepImageName(s, i++)] = await canvasPng(c);
    }
    const zip = zipSync(files);
    const saved = await saveBlob(`${fileBase}-screenshots.zip`, zip, 'ZIP', 'zip');
    return { ok: !!saved, message: saved ? `Saved ${saved}` : 'Cancelled' };
  }

  if (kind === 'gif') {
    prog('Encoding GIF…', 0.5);
    const frames = [...baked.entries()].map(([sid, c]) => ({
      canvas: c,
      caption: `${numByStep.get(sid) ?? ''} · ${data.steps.find((s) => s.id === sid)?.title ?? ''}`,
    }));
    if (!frames.length) return { ok: false, message: 'No step images' };
    const gif = await buildGif(frames,
      { secsPerFrame: opts.gifSecs ?? 3 },
      (f) => prog('Encoding GIF…', 0.5 + f * 0.5),
      opts.cancelled,
    );
    const saved = await saveBlob(`${fileBase}.gif`, gif, 'GIF', 'gif');
    return { ok: !!saved, message: saved ? `Saved ${saved}` : 'Cancelled' };
  }

  if (kind === 'video') {
    prog('Encoding video…', 0.5);
    const frames = [...baked.entries()].map(([sid, c]) => ({
      canvas: c,
      caption: `${numByStep.get(sid) ?? ''} · ${data.steps.find((s) => s.id === sid)?.title ?? ''}`,
    }));
    if (!frames.length) return { ok: false, message: 'No step images' };
    const r = await encodeSlideshow(frames, opts.videoSecs ?? 4, (f) =>
      prog('Encoding video…', 0.5 + f * 0.5), opts.cancelled);
    const saved = await saveBlob(`${fileBase}.${r.ext}`, r.data, r.ext === 'mp4' ? 'MP4 video' : 'WebM video', r.ext);
    return {
      ok: !!saved,
      message: saved ? `Saved ${saved} (${r.codec} codec)` : 'Cancelled',
    };
  }

  if (kind === 'magic') {
    const uriMap = new Map<string, string>();
    for (const [sid, c] of baked) uriMap.set(sid, `data:image/png;base64,${u8ToB64(await canvasPng(c))}`);
    const html = renderMagicCopyHtml(data, (s) => uriMap.get(s.id) ?? null);
    const md = renderGuideMarkdown(data, () => null);
    if (window.kraeon?.clipboardWrite) {
      await window.kraeon.clipboardWrite(html, md);
    } else {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([md], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
    }
    return { ok: true, message: 'Copied (paste into Notion/Docs/etc.)' };
  }

  return { ok: false, message: 'Unknown export' };
}

function u8ToB64(u8: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode(...u8.subarray(i, i + 8192));
  return btoa(bin);
}


