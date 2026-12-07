// Pure guide-rendering for exports and (later) share pages. No DOM APIs —
// every function takes plain data and returns strings. Images are provided
// by the caller via imageSrc(step) so the same renderer serves web (auth'd
// URLs), print (data URIs) and standalone (embedded) modes.

import type { Guide, Step, StepBranch, ClickData } from './types';
import type { Annotation, CropRect } from './annotations';
import type { ZoomCrop } from './zoom';
import { highlightRect, highlightBadge, CURSOR_PATH, CURSOR_BOX, CURSOR_HEIGHT_FRAC } from './highlight.js';

export interface ExportData {
  guide: Guide;
  steps: Step[];
  branches: StepBranch[];
  workspaceName?: string;
  authorName?: string;
}

export type ExportMode = 'web' | 'print' | 'standalone';

export interface RenderOpts {
  imageSrc: (step: Step) => string | null;
  mode: ExportMode;
}

// ---------- escaping / sanitizing ----------

export function esc(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'em', 'b', 'i', 'u', 's', 'a', 'ul', 'ol', 'li',
  'code', 'pre', 'blockquote', 'h2', 'h3', 'h4', 'hr', 'span',
]);
const URI_ATTR_OK = /^(https?|mailto):/i;
// Elements whose bodies are never meaningful in a guide — drop contents too,
// not just the tags, so e.g. <script>alert(1)</script> leaves no stray text.
const RAW_TEXT_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript']);

// Strip everything except a small safe tag allowlist; drop all attributes
// except href on <a> (http(s)/mailto only). Everything else is escaped.
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';
  let out = '';
  let i = 0;
  const n = html.length;
  const lower = html.toLowerCase();
  while (i < n) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i);
      if (end === -1) { out += '&lt;'; i += 1; continue; }
      const raw = html.slice(i + 1, end);
      i = end + 1;
      const m = /^(\/?)\s*([a-zA-Z0-9]+)/.exec(raw);
      if (!m) continue;
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        if (!closing && RAW_TEXT_TAGS.has(tag)) {
          const closeIdx = lower.indexOf(`</${tag}`, i);
          i = closeIdx === -1 ? n : closeIdx;
        }
        continue;
      }
      if (closing) { out += `</${tag}>`; continue; }
      const selfClose = /\/\s*$/.test(raw) || tag === 'br' || tag === 'hr';
      if (tag === 'a') {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(raw);
        const url = href ? (href[1] ?? href[2] ?? href[3] ?? '') : '';
        out += URI_ATTR_OK.test(url)
          ? `<a href="${esc(url)}" target="_blank" rel="noopener">`
          : '<a>';
      } else {
        out += `<${tag}${selfClose ? (tag === 'br' || tag === 'hr' ? '>' : '>') : '>'}`;
      }
      if (selfClose && tag !== 'br' && tag !== 'hr') out += `</${tag}>`;
    } else if (html[i] === '&') {
      const semi = html.indexOf(';', i);
      const ent = semi !== -1 && semi - i < 10 ? html.slice(i, semi + 1) : '';
      if (/^&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);$/.test(ent)) { out += ent; i = semi + 1; }
      else { out += '&amp;'; i += 1; }
    } else {
      out += html[i];
      i += 1;
    }
  }
  return out;
}

// ---------- naming ----------

export function slugify(s: string): string {
  const slug = s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'step';
}

/** 01-click-save.png style names used by zip/image exports. */
export function stepImageName(step: Step, index: number, ext = 'png'): string {
  return `${String(index + 1).padStart(2, '0')}-${slugify(step.title)}.${ext}`;
}

// ---------- linearization (main path + labelled branches) ----------

export interface LinearItem {
  step?: Step;
  /** display number for main-path steps (1-based); branch steps get e.g. A1 */
  number?: string;
  branchLabel?: string; // set on header items
  branchKey?: string;
  kind: 'step' | 'branch-header' | 'branch-end';
  endsWith?: 'rejoin' | 'end';
}

export function linearizeSteps(data: ExportData): LinearItem[] {
  const { steps, branches } = data;
  const main = steps
    .filter((s) => !s.parent_step_id)
    .sort((a, b) => a.position - b.position);
  const out: LinearItem[] = [];
  let n = 0;
  for (const s of main) {
    n += 1;
    out.push({ kind: 'step', step: s, number: String(n) });
    if (s.kind === 'decision') {
      const bs = branches
        .filter((b) => b.decision_step_id === s.id)
        .sort((a, b) => a.position - b.position);
      for (const b of bs) {
        out.push({ kind: 'branch-header', branchKey: b.branch_key, branchLabel: b.label });
        const bsSteps = steps
          .filter((x) => x.parent_step_id === s.id && x.branch_key === b.branch_key)
          .sort((a, b2) => a2positionGuard(a, b2));
        bsSteps.forEach((bs2, i) => {
          out.push({ kind: 'step', step: bs2, number: `${b.branch_key}${i + 1}` });
        });
        out.push({ kind: 'branch-end', branchKey: b.branch_key, endsWith: b.ends_with });
      }
    }
  }
  return out;
}
function a2positionGuard(a: Step, b: Step): number {
  return a.position - b.position;
}

// ---------- geometry helpers (mirrors StepImage) ----------

export function stepCrop(step: Step, imgW: number, imgH: number): { x: number; y: number; w: number; h: number } | null {
  if (step.crop_json) {
    try {
      const c = JSON.parse(step.crop_json) as CropRect;
      return { x: c.x * imgW, y: c.y * imgH, w: c.w * imgW, h: c.h * imgH };
    } catch { /* fall through */ }
  }
  if (step.zoom_json) {
    try {
      const z = JSON.parse(step.zoom_json) as ZoomCrop;
      return { x: z.x, y: z.y, w: z.w, h: z.h };
    } catch { /* fall through */ }
  }
  return null;
}

interface ParsedStep {
  anns: Annotation[];
  click: ClickData | null;
}
function parseStep(step: Step): ParsedStep {
  let anns: Annotation[] = [];
  let click: ClickData | null = null;
  try { anns = step.annotations_json ? (JSON.parse(step.annotations_json) as Annotation[]) : []; } catch { /* noop */ }
  try { click = step.click_json ? (JSON.parse(step.click_json) as ClickData) : null; } catch { /* noop */ }
  return { anns, click };
}

const ANN_COLORS: Record<string, string> = {
  red: '#C8372D', cobalt: '#2B5DBD', amber: '#B7791F', green: '#2F7D4F', ink: '#1E2A36',
};

/** Inline SVG overlay: annotations (non-privacy — those are baked into
 *  flattened images) + click marker re-projected into the displayed crop. */
export function stepOverlaySvg(step: Step, imgW: number, imgH: number, badge?: string): string {
  const { anns, click } = parseStep(step);
  const crop = stepCrop(step, imgW, imgH) ?? { x: 0, y: 0, w: imgW, h: imgH };
  const parts: string[] = [];
  const px = (nx: number) => (nx * imgW - crop.x);
  const py = (ny: number) => (ny * imgH - crop.y);
  for (const a of anns) {
    if (a.type === 'blur' || a.type === 'redact') continue; // baked
    const col = ANN_COLORS[a.color] ?? a.color;
    const swAbs = Math.max(2, (a.strokeWidth ?? 0.003) * imgW);
    const ax = a.x ?? 0, ay = a.y ?? 0, aw = a.w ?? 0, ah = a.h ?? 0;
    if (a.type === 'rect' || a.type === 'highlight') {
      const fill = a.type === 'highlight' ? ` fill="${col}" fill-opacity="0.25"` : ' fill="none"';
      parts.push(`<rect x="${px(ax)}" y="${py(ay)}" width="${aw * imgW}" height="${ah * imgH}" stroke="${col}" stroke-width="${swAbs}"${fill}/>`);
    } else if (a.type === 'ellipse') {
      parts.push(`<ellipse cx="${px(ax + aw / 2)}" cy="${py(ay + ah / 2)}" rx="${(aw * imgW) / 2}" ry="${(ah * imgH) / 2}" fill="none" stroke="${col}" stroke-width="${swAbs}"/>`);
    } else if (a.type === 'arrow') {
      const x1 = px(ax), y1 = py(ay), x2 = px(a.x2 ?? ax), y2 = py(a.y2 ?? ay);
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${swAbs}" marker-end="url(#ah-${col.replace('#', '')})"/>`);
    } else if (a.type === 'pen' && a.points?.length) {
      const pts: string[] = [];
      for (let i = 0; i + 1 < a.points.length; i += 2) pts.push(`${px(a.points[i])},${py(a.points[i + 1])}`);
      parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${col}" stroke-width="${swAbs}" stroke-linecap="round"/>`);
    } else if (a.type === 'text' && a.text) {
      const fs = Math.max(16, (a.fontSize ?? 0.025) * imgH);
      parts.push(`<text x="${px(ax)}" y="${py(ay)}" font-family="Archivo,system-ui,sans-serif" font-weight="700" font-size="${fs}" fill="${col}" stroke="#fff" stroke-width="${fs * 0.12}" paint-order="stroke">${esc(a.text)}</text>`);
    } else if (a.type === 'callout') {
      const r = Math.max(12, 0.016 * imgH);
      parts.push(`<circle cx="${px(ax)}" cy="${py(ay)}" r="${r}" fill="#fff" stroke="${col}" stroke-width="${swAbs}"/><text x="${px(ax)}" y="${py(ay) + r * 0.35}" text-anchor="middle" font-family="Archivo,system-ui,sans-serif" font-weight="700" font-size="${r * 1.1}" fill="${col}">${esc(a.text ?? String(a.number ?? ''))}</text>`);
    }
  }
  if (click && click.vw && click.vh) {
    const hl = highlightRect(click, imgW, imgH, crop);
    if (hl) {
      // red target outline: 4px pad (image space), 2.5px stroke at display
      // scale via non-scaling-stroke, white halo underneath, badge at corner
      const pad = 4;
      const hx = hl.x * crop.w - pad;
      const hy = hl.y * crop.h - pad;
      const hw = hl.w * crop.w + pad * 2;
      const hh = hl.h * crop.h + pad * 2;
      parts.push(`<rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" rx="6" fill="none" stroke="#fff" stroke-width="3.5" vector-effect="non-scaling-stroke"/>`);
      parts.push(`<rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" rx="6" fill="none" stroke="#E5322D" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`);
      const bg = highlightBadge(hl);
      const dir = bg.corner === 'tl' ? -1 : 1;
      const bxp = (bg.corner === 'tl' ? hl.x : hl.x + hl.w) * crop.w;
      const byp = (bg.corner === 'tl' ? hl.y : hl.y + hl.h) * crop.h;
      const rb = Math.max(10, crop.h * 0.02);
      const bcx = bxp + dir * (pad + rb + 3);
      const bcy = byp + dir * (pad + rb + 3);
      parts.push(`<rect x="${bcx - rb}" y="${bcy - rb}" width="${rb * 2}" height="${rb * 2}" rx="${rb * 0.35}" fill="#1E2A36" stroke="#fff" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`);
      parts.push(`<text x="${bcx}" y="${bcy + rb * 0.36}" text-anchor="middle" font-family="Archivo,system-ui,sans-serif" font-weight="700" font-size="${rb * 1.15}" fill="#fff">${esc(badge ?? '')}</text>`);
      // mouse pointer with its tip on the click point, unless the capture
      // already shows the real one
      if (!click.cursorInImage) {
        const px0 = (click.x / click.vw) * imgW - crop.x;
        const py0 = (click.y / click.vh) * imgH - crop.y;
        const cs = Math.max(14, crop.h * CURSOR_HEIGHT_FRAC) / CURSOR_BOX.h;
        parts.push(`<path class="click-cursor" transform="translate(${px0} ${py0}) scale(${cs})" d="${CURSOR_PATH}" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/>`);
      }
    } else {
      // click point in image px → crop space
      const cx = (click.x / click.vw) * imgW - crop.x;
      const cy = (click.y / click.vh) * imgH - crop.y;
      const r = Math.max(4, crop.h * 0.008);
      const off = Math.max(22, crop.h * 0.05);
      const left = cx > crop.w / 2;
      const bx = left ? cx - off * 2.2 : cx + off * 2.2;
      const by = cy > crop.h * 0.5 ? cy - off * 2 : cy + off * 2;
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${bx}" y2="${by}" stroke="#C8372D" stroke-width="${Math.max(1.5, r * 0.3)}"/>`);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#C8372D"/>`);
      parts.push(`<circle cx="${bx}" cy="${by}" r="${r * 2.6}" fill="#fff" stroke="#C8372D" stroke-width="${Math.max(2, r * 0.5)}"/><text x="${bx}" y="${by + r}" text-anchor="middle" font-family="Archivo,system-ui,sans-serif" font-weight="700" font-size="${r * 2.4}" fill="#C8372D">•</text>`);
    }
  }
  if (!parts.length) return '';
  const defs = `<defs><marker id="ah-C8372D" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#C8372D"/></marker><marker id="ah-2B5DBD" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#2B5DBD"/></marker><marker id="ah-1E2A36" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#1E2A36"/></marker><marker id="ah-2F7D4F" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#2F7D4F"/></marker><marker id="ah-B7791F" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#B7791F"/></marker></defs>`;
  return `<svg class="step-overlay" viewBox="0 0 ${crop.w} ${crop.h}" preserveAspectRatio="none">${defs}${parts.join('')}</svg>`;
}

// ---------- HTML render ----------

const KIND_LABEL: Record<string, string> = { tip: 'Tip', alert: 'Alert', heading: '', decision: 'Decision' };

export function renderGuideHtml(data: ExportData, opts: RenderOpts): string {
  const items = linearizeSteps(data);
  const imgDims = (opts as RenderOpts & { imgDims?: (s: Step) => { w: number; h: number } | null }).imgDims;
  const blocks: string[] = [];
  for (const it of items) {
    if (it.kind === 'branch-header') {
      blocks.push(`<div class="branch" data-branch="${esc(it.branchKey ?? '')}"><div class="branch-head">Path ${esc(it.branchKey)}: ${esc(it.branchLabel || '')}</div>`);
      continue;
    }
    if (it.kind === 'branch-end') {
      blocks.push(`<div class="branch-end">${it.endsWith === 'end' ? 'End of guide on this path' : 'Rejoins main path'}</div></div>`);
      continue;
    }
    const s = it.step!;
    const sub = s.branch_key ?? '-';
    const kindTag = KIND_LABEL[s.kind]
      ? `<div class="kind-tag kind-${s.kind}">${KIND_LABEL[s.kind]}</div>` : '';
    let imgBlock = '';
    const src = opts.imageSrc(s);
    if (src) {
      const dims = imgDims?.(s) ?? null;
      const overlay = dims ? stepOverlaySvg(s, dims.w, dims.h, it.number ?? '') : '';
      const crop = dims ? stepCrop(s, dims.w, dims.h) : null;
      if (dims && crop && crop.w > 0 && crop.h > 0) {
        // zoom/crop: show only the crop region (oversized img shifted inside an
        // overflow-hidden box of the crop's aspect) — the overlay SVG is in crop
        // space, so the full image here would misplace the outline
        const imgStyle = `width:${(dims.w / crop.w) * 100}%;left:${(-crop.x / crop.w) * 100}%;top:${(-crop.y / crop.h) * 100}%`;
        imgBlock = `<div class="shot"><div class="shot-crop" style="aspect-ratio:${crop.w} / ${crop.h}"><img src="${esc(src)}" alt="${esc(s.title)}" style="${imgStyle}"/>${overlay}</div></div>`;
      } else {
        imgBlock = `<div class="shot"><img src="${esc(src)}" alt="${esc(s.title)}"/>${overlay}</div>`;
      }
    }
    if (s.kind === 'heading') {
      blocks.push(`<section class="read-step"><span class="step-callout"><span>${esc(it.number ?? '')}</span><span class="divider"></span><span class="sub">${esc(sub)}</span></span><div class="rbody"><h2>${esc(s.title)}</h2><div class="body">${sanitizeHtml(s.body_html)}</div></div></section>`);
      continue;
    }
    blocks.push(
      `<section class="read-step" data-kind="${esc(s.kind)}">` +
      `<span class="step-callout"><span>${esc(it.number ?? '')}</span><span class="divider"></span><span class="sub">${esc(sub)}</span></span>` +
      `<div class="rbody"><h3>${esc(s.title)}</h3>${kindTag}` +
      (s.body_html ? `<div class="body">${sanitizeHtml(s.body_html)}</div>` : '') +
      imgBlock + `</div></section>`,
    );
  }
  const print = opts.mode === 'print';
  const stepCount = items.filter((i) => i.step).length;
  const tbCells: [string, string][] = [
    ['Workspace', data.workspaceName ?? '—'],
    ['Author', data.authorName ?? '—'],
    ['Created', (data.guide.created_at ?? '').slice(0, 10)],
    ['Revised', (data.guide.updated_at ?? '').slice(0, 10)],
    ['Rev #', String(data.guide.revision)],
    ['Steps', String(stepCount)],
    ['Status', data.guide.status],
  ];
  const tb = tbCells.map(([l, v]) => `<div class="tb-cell"><div class="tb-label">${l}</div><div class="tb-value">${esc(v)}</div></div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"/><title>${esc(data.guide.title)}</title>
<style>
:root{--paper:#F4F0E6;--sheet:#FCFAF4;--ink:#1E2A36;--ink-2:#5a6570;--rail:#E6E0D2;--hairline:#E8E2D2;--red:#C8372D;--cobalt:#2B5DBD;--amber:#B7791F;--green:#2F7D4F}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:'Archivo','Archivo Variable',system-ui,sans-serif;line-height:1.6;font-size:16px}
.wrap{max-width:72ch;margin:0 auto;padding:${print ? '0' : '40px 24px 80px'}}
.title-block{border:1px solid var(--ink);border-radius:2px;margin-bottom:28px;background:var(--sheet)}
.tb-title{font-size:20px;font-weight:650;letter-spacing:-.01em;padding:12px 16px;border-bottom:1px solid var(--ink)}
.tb-desc{padding:8px 16px;border-bottom:1px solid var(--hairline);color:var(--ink-2);font-size:14px}
.tb-grid{display:grid;grid-template-columns:repeat(4,1fr)}
.tb-cell{padding:7px 16px 9px;border-right:1px solid var(--hairline)}
.tb-cell:last-child{border-right:0}
.tb-grid .tb-cell:nth-child(n+5){border-top:1px solid var(--hairline)}
.tb-label{font-size:12px;font-weight:600;text-transform:uppercase;color:var(--ink-2);letter-spacing:.02em}
.tb-value{font-size:14px}
.read-step{display:flex;gap:16px;margin:26px 0;page-break-inside:avoid;break-inside:avoid}
.rbody{flex:1;min-width:0}
.read-step h2,.read-step h3{margin:0 0 6px;font-size:19px}
.step-callout{width:28px;height:28px;border:1.5px solid var(--ink);border-radius:50%;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;font-size:11px;font-weight:650;line-height:1;background:var(--sheet);color:var(--ink);flex:none;font-variant-numeric:tabular-nums;margin-top:2px}
.step-callout .divider{width:70%;border-top:1px solid var(--ink);margin:1px 0}
.step-callout .sub{font-size:8px;font-weight:600;color:var(--ink-2)}
.body{font-size:15px;max-width:64ch}
.body img{max-width:100%}
.shot{position:relative;margin:12px 0 0;max-width:100%;border:1px solid var(--rail)}
.shot img{display:block;max-width:100%;height:auto}
.step-overlay{position:absolute;inset:0;width:100%;height:100%}
.shot-crop{position:relative;overflow:hidden;width:100%}
.shot-crop img{position:absolute;max-width:none;height:auto}
.kind-tag{display:inline-block;margin:2px 0 4px;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;padding:2px 8px;border:1px solid currentColor}
.kind-tip{color:var(--cobalt)}.kind-alert{color:var(--red)}.kind-decision{color:var(--amber)}
.branch-head{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--cobalt);border-bottom:1px dashed var(--cobalt);padding:14px 0 4px 44px;margin:0}
.branch-end{font-size:12px;font-style:italic;color:var(--ink-2);padding-left:44px}
.footer{font-size:11px;color:var(--ink-2);margin-top:32px;border-top:1px solid var(--rail);padding-top:8px}
.branch-choice{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}
.branch-choice button{padding:8px 16px;border:1.5px solid var(--cobalt);border-radius:8px;background:var(--sheet);color:var(--cobalt);cursor:pointer;font:inherit;font-size:14px}
.branch-choice button.on{background:var(--cobalt);color:#fff}
@media print{body{background:#fff}.wrap{padding:0}.read-step{break-inside:avoid}}
</style>${FONT_FACE}</head><body><div class="wrap">
<div class="title-block"><div class="tb-title">${esc(data.guide.title)}</div>
${data.guide.description ? `<div class="tb-desc">${esc(data.guide.description)}</div>` : ''}
<div class="tb-grid">${tb}</div></div>
${blocks.join('\n')}
<div class="footer">Made with Kraeon</div>
</div></body></html>`;
}

// Embedded Archivo is injected by the caller (base64 woff2) via FONT_FACE;
// kept as a placeholder replaced by the export runner for standalone mode.
export const FONT_FACE = '/*FONT_FACE*/';
export function withFont(html: string, woff2Base64: string): string {
  const face = `<style>@font-face{font-family:'Archivo';src:url(data:font/woff2;base64,${woff2Base64}) format('woff2');font-weight:100 900}</style>`;
  return html.replace('/*FONT_FACE*/', face);
}

// ---------- Markdown ----------

export function renderGuideMarkdown(data: ExportData, imageName: (step: Step, idx: number) => string | null): string {
  const items = linearizeSteps(data);
  const lines: string[] = [`# ${data.guide.title}`, ''];
  if (data.guide.description) lines.push(data.guide.description, '');
  lines.push(`_Workspace: ${data.workspaceName ?? ''} · Author: ${data.authorName ?? ''} · Rev ${data.guide.revision}_`, '');
  let imgIdx = 0;
  const strip = (h: string) => sanitizeHtml(h).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  for (const it of items) {
    if (it.kind === 'branch-header') { lines.push(`**Path ${it.branchKey}: ${it.branchLabel ?? ''}**`, ''); continue; }
    if (it.kind === 'branch-end') { lines.push(it.endsWith === 'end' ? '_End of guide on this path._' : '_Rejoins main path._', ''); continue; }
    const s = it.step!;
    if (s.kind === 'heading') { lines.push(`## ${s.title}`, ''); if (s.body_html) lines.push(strip(s.body_html), ''); continue; }
    const tag = KIND_LABEL[s.kind] ? ` _(${KIND_LABEL[s.kind]})_` : '';
    lines.push(`### ${it.number}. ${s.title}${tag}`, '');
    if (s.body_html) lines.push(strip(s.body_html), '');
    const name = imageName(s, imgIdx);
    if (name) { lines.push(`![${s.title}](${name})`, ''); imgIdx += 1; }
  }
  return lines.join('\n');
}

/** Magic Copy: simple semantic HTML that pastes well into Notion/Docs. */
export function renderMagicCopyHtml(data: ExportData, imageSrc: (s: Step) => string | null): string {
  const items = linearizeSteps(data);
  const parts: string[] = [`<h1>${esc(data.guide.title)}</h1>`];
  for (const it of items) {
    if (it.kind === 'branch-header') { parts.push(`<p><strong>Path ${esc(it.branchKey)}: ${esc(it.branchLabel ?? '')}</strong></p>`); continue; }
    if (it.kind === 'branch-end') { parts.push(`<p><em>${it.endsWith === 'end' ? 'End of guide on this path' : 'Rejoins main path'}</em></p>`); continue; }
    const s = it.step!;
    if (s.kind === 'heading') { parts.push(`<h2>${esc(s.title)}</h2>`); }
    else parts.push(`<h3>${esc(it.number)}. ${esc(s.title)}</h3>`);
    if (s.body_html) parts.push(sanitizeHtml(s.body_html));
    const src = imageSrc(s);
    if (src) parts.push(`<p><img src="${esc(src)}" width="640"/></p>`);
  }
  return parts.join('\n');
}
