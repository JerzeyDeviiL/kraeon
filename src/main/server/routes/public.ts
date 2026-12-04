// Public share/embed pages + analytics beacon. /s/:token renders the guide
// server-side with flattened images; /embed/:token is the chromeless variant.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DB } from '../../db/index.js';
import type { Guide, Step, Image } from '../../../shared/types.js';
import { renderGuideHtml, withFont } from '../../../shared/exportHtml.js';
import { getGuide } from '../../db/repo/guides.js';
import { listSteps } from '../../db/repo/steps.js';
import { listGuideBranches } from '../../db/repo/branches.js';
import { getImage } from '../../db/repo/images.js';
import { guidePublic, analyticsEnabled, guideAccess } from '../perm.js';
import { enqueueWebhook } from '../../webhooks.js';

let fontB64: string | null = null;
function archivoBase64(): string {
  if (fontB64 === null) {
    try {
      const req = createRequire(import.meta.url);
      fontB64 = readFileSync(req.resolve('@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2')).toString('base64');
    } catch {
      fontB64 = '';
    }
  }
  return fontB64;
}

function guideByToken(db: DB, token: string): Guide | null {
  const g = db
    .prepare("SELECT * FROM guides WHERE share_token = ? AND visibility = 'public'")
    .get(token) as Guide | undefined;
  if (!g || !guidePublic(db, g)) return null;
  return g;
}

function flattenedOf(db: DB, imageId: string): Image | undefined {
  return db
    .prepare('SELECT * FROM images WHERE original_image_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(imageId) as Image | undefined;
}

/** True when a step's image may appear on a public/unauthenticated-flavored
 *  surface: a pending PII scan with no flattened render yet means NO image —
 *  the original must never leak before the scan finishes. */
export function imageVisiblePublicly(db: DB, step: Step): boolean {
  return !(step.pii_status === 'pending' && step.image_id && !flattenedOf(db, step.image_id));
}

/** Image for a step on the public surface: flattened variant wins when it exists. */
function stepImage(db: DB, step: Step): Image | null {
  if (!step.image_id || !imageVisiblePublicly(db, step)) return null;
  return flattenedOf(db, step.image_id) ?? getImage(db, step.image_id) ?? null;
}

function buildHtml(
  db: DB,
  dataDir: string,
  guide: Guide,
  token: string,
  base: string,
  imageSrc?: (s: Step) => string | null,
): { html: string; nonce: string } {
  const steps = listSteps(db, guide.id);
  const branches = listGuideBranches(db, guide.id);
  const dims = new Map<string, { w: number; h: number }>();
  for (const s of steps) {
    const img = stepImage(db, s);
    if (img?.width && img.height) dims.set(s.id, { w: img.width, h: img.height });
  }
  const html = renderGuideHtml(
    { guide, steps, branches },
    {
      mode: 'web',
      imageSrc: imageSrc ?? ((s: Step) => (stepImage(db, s) ? `${base}/img/${s.id}` : null)),
      imgDims: (s: Step) => dims.get(s.id) ?? null,
    } as never,
  );
  // Branch-choice script + view beacon (nonce'd; CSP below allows only this).
  const nonce = randomBytes(16).toString('base64');
  const script = `<script nonce="${nonce}">(function(){
var viewerKey=localStorage.getItem('kraeon_viewer')||'';
if(!viewerKey){viewerKey=Math.random().toString(36).slice(2)+Date.now().toString(36);try{localStorage.setItem('kraeon_viewer',viewerKey)}catch(e){}}
var start=Date.now(),maxStep=0;
document.querySelectorAll('.step').forEach(function(el,i){new IntersectionObserver(function(en){en.forEach(function(e){if(e.isIntersecting)maxStep=Math.max(maxStep,i+1)})},{threshold:.4}).observe(el)});
function send(){var d={token:${JSON.stringify(token)},source:location.pathname.indexOf('/embed/')===0?'embed':'share',viewer:viewerKey,duration_ms:Date.now()-start,max_step:maxStep};
if(navigator.sendBeacon)navigator.sendBeacon('/api/public/view',new Blob([JSON.stringify(d)],{type:'application/json'}));
else fetch('/api/public/view',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d),keepalive:true})}
addEventListener('pagehide',send);setTimeout(send,15000);
var heads=document.querySelectorAll('.branch-head');if(heads.length){
var blocks=document.querySelectorAll('.branch[data-branch]');
blocks.forEach(function(b){b.style.display='none'});
var bar=document.createElement('div');bar.className='branch-choice';
heads.forEach(function(h){var key=bkey(h);var btn=document.createElement('button');btn.textContent='Path '+key+' — '+h.textContent.replace(/^Path [A-Z]:\s*/,'');
btn.onclick=function(){blocks.forEach(function(b){b.style.display=b.getAttribute('data-branch')===key?'':'none'});bar.querySelectorAll('button').forEach(function(x){x.className=''}) ;btn.className='on'};bar.appendChild(btn)});
var first=blocks[0];first&&first.parentNode.insertBefore(bar,first);
if(bar.firstChild)bar.firstChild.click();
function bkey(h){var b=h.closest('.branch');return b?b.getAttribute('data-branch'):''}}
if(location.pathname.indexOf('/s/')===0){
var gm=document.createElement('button');gm.id='guideme';gm.className='guideme-btn hidden';gm.textContent='Guide me';
gm.onclick=function(){postMessage({kraeon:'guideme',token:${JSON.stringify(token)}},'*')};
(document.querySelector('.title-block')||document.body).appendChild(gm);
addEventListener('message',function(e){var d=e.data||{};if(d.kraeon==='ext-ready'){gm.className='guideme-btn';postMessage({kraeon:'ext-ack'},'*')}});}
})();</script>`;
  const style = `<style>.branch-choice{display:flex;gap:8px;margin:16px 0}.branch-choice button{padding:8px 16px;border:1.5px solid #2450ff;border-radius:8px;background:#fff;color:#2450ff;cursor:pointer;font:inherit}.branch-choice button.on{background:#2450ff;color:#fff}
.guideme-btn{padding:8px 16px;border:1.5px solid #2450ff;border-radius:8px;background:#fff;color:#2450ff;cursor:pointer;font:inherit;font-weight:600}.guideme-btn.hidden{display:none}</style>`;
  return { html: withFont(html.replace('</body>', style + script + '</body>'), archivoBase64()), nonce };
}

function setSecurityHeaders(reply: FastifyReply, nonce: string, embed: boolean): void {
  reply.header(
    'Content-Security-Policy',
    `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src 'self' data:; base-uri 'none'; form-action 'none'` +
      (embed ? '' : "; frame-ancestors 'none'"),
  );
  if (!embed) reply.header('X-Frame-Options', 'DENY');
}

export function registerPublicRoutes(app: FastifyInstance, db: DB): void {
  const dataDir = app.dataDir;

  const serve = async (req: FastifyRequest, reply: FastifyReply, embed: boolean) => {
    const { token } = req.params as { token: string };
    const guide = guideByToken(db, token);
    if (!guide) return reply.code(404).send({ error: 'Share link not found or revoked.' });
    const base = embed ? `/embed/${token}` : `/s/${token}`;
    const { html, nonce } = buildHtml(db, dataDir, guide, token, base);
    setSecurityHeaders(reply, nonce, embed);
    reply.header('Cache-Control', 'no-store');
    return reply.type('text/html').send(html);
  };

  app.get('/s/:token', (req, reply) => serve(req, reply, false));
  app.get('/embed/:token', (req, reply) => serve(req, reply, true));

  // Guide Me tour payload for the browser extension (public share link → same data).
  app.get('/s/:token/guide.json', async (req, reply) => {
    const { token } = req.params as { token: string };
    const guide = guideByToken(db, token);
    if (!guide) return reply.code(404).send({ error: 'Share link not found or revoked.' });
    return tourPayload(db, guide, (s) => `/s/${token}/img/${s.id}`);
  });

  const serveImg = async (req: FastifyRequest, reply: FastifyReply) => {
    const { token, stepId } = req.params as { token: string; stepId: string };
    const guide = guideByToken(db, token);
    if (!guide) return reply.code(404).send({ error: 'Not found' });
    const step = db
      .prepare('SELECT * FROM steps WHERE id = ? AND guide_id = ?')
      .get(stepId, guide.id) as Step | undefined;
    if (!step) return reply.code(404).send({ error: 'Not found' });
    const img = stepImage(db, step);
    if (!img || !existsSync(join(dataDir, img.path)))
      return reply.code(404).send({ error: 'Not found' });
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.type('image/png').send(readFileSync(join(dataDir, img.path)));
  };
  app.get('/s/:token/img/:stepId', serveImg);
  app.get('/embed/:token/img/:stepId', serveImg);

  // Workspace-visibility share page for signed-in members (same renderer).
  // The :token segment is actually the guide id (kept for URL compatibility).
  app.get('/s/:token/workspace', async (req: FastifyRequest, reply: FastifyReply) => {
    const { token: guideId } = req.params as { token: string };
    const guide = getGuide(db, guideId);
    if (!guide || !guideAccess(db, req.user, guideId))
      return reply.code(404).send({ error: 'Not found' });
    // images go through the authenticated /api/images route (flattened wins)
    const { html, nonce } = buildHtml(db, dataDir, guide, guideId, `/s/${guideId}`, (s) => {
      const img = stepImage(db, s);
      return img ? `/api/images/${img.id}` : null;
    });
    setSecurityHeaders(reply, nonce, false);
    return reply.type('text/html').send(html);
  });

  // Analytics beacon — public, no auth, no IP stored.
  app.post('/api/public/view', async (req: FastifyRequest, reply: FastifyReply) => {
    const body = req.body as {
      token?: string;
      source?: string;
      viewer?: string;
      duration_ms?: number;
      max_step?: number;
    };
    if (!body?.token) return reply.code(400).send({ error: 'token required' });
    const guide = db
      .prepare("SELECT * FROM guides WHERE share_token = ? AND visibility = 'public'")
      .get(body.token) as Guide | undefined;
    if (!guide || !analyticsEnabled(db)) return reply.send({ ok: true });
    db.prepare(
      'INSERT INTO view_events (id, guide_id, viewer_key, source, created_at, duration_ms, max_step) VALUES (?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      guide.id,
      (body.viewer ?? '').slice(0, 64) || null,
      body.source === 'embed' ? 'embed' : 'share',
      new Date().toISOString(),
      Math.max(0, Math.min(body.duration_ms ?? 0, 24 * 3600 * 1000)),
      Math.max(0, body.max_step ?? 0),
    );
    enqueueWebhook(db, guide.workspace_id, 'guide.viewed', { guide_id: guide.id, title: guide.title });
    return reply.send({ ok: true });
  });
}

/** Tour payload consumed by the extension's Guide Me walkthrough. */
export function tourPayload(db: DB, guide: Guide, imageUrl: (s: Step) => string): unknown {
  const steps = listSteps(db, guide.id);
  return {
    guide: { id: guide.id, title: guide.title },
    steps: steps.map((s, i) => ({
      id: s.id,
      n: i + 1,
      kind: s.kind,
      title: s.title,
      body: (s.body_html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      selector: s.selector ?? '',
      element_text: s.element_text ?? '',
      url: s.url ?? '',
      branch_key: s.branch_key ?? null,
      parent_step_id: s.parent_step_id ?? null,
      image_url: s.image_id && imageVisiblePublicly(db, s) ? imageUrl(s) : null,
    })),
  };
}

export function newShareToken(): string {
  return randomBytes(24).toString('base64url');
}
