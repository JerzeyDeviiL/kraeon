// App-level PII scan queue: any step with pii_status 'pending' gets OCR'd, blur
// annotations applied over detected regions, a flattened variant uploaded, and
// the status flipped to 'blurred' (or 'clean' when nothing is found). Runs
// independently of which page is open so captured images are never exposed
// unscanned through the reader or (later) share/export paths.
import type { Step } from '../../../shared/types';
import type { Annotation } from '../../../shared/annotations';
import { api, imageUrl } from '../api/client';
import { renderAnnotatedImage } from './annotate';
import { detectPiiInImage } from './ocr';

const inFlight = new Set<string>();

export async function autoBlurEnabled(): Promise<boolean> {
  try {
    const { settings } = await api<{ settings: Record<string, string> }>('/api/settings');
    return settings['capture.autoBlurPii'] !== '0';
  } catch {
    return false;
  }
}

async function loadImg(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = src;
  await img.decode();
  return img;
}

/** Scan one pending step: detect PII, apply blur annotations + flattened
 * variant, mark pii_status. Returns the new status. */
export async function scanStep(step: Step): Promise<'clean' | 'blurred'> {
  if (!step.image_id || inFlight.has(step.id)) return 'clean';
  inFlight.add(step.id);
  try {
    const img = await loadImg(imageUrl(step.image_id));
    const boxes = await detectPiiInImage(img);
    const anns: Annotation[] = boxes.map((b) => ({
      id: crypto.randomUUID(),
      type: 'blur',
      color: 'ink',
      x: b.rect.x,
      y: b.rect.y,
      w: b.rect.w,
      h: b.rect.h,
    }));
    const status = anns.length > 0 ? 'blurred' : 'clean';
    if (anns.length > 0) {
      const canvas = renderAnnotatedImage(img, anns, null);
      const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
      const fd = new FormData();
      fd.set('originalImageId', step.image_id);
      fd.set('file', blob, 'flattened.png');
      await api('/api/images', { method: 'POST', formData: fd });
      await api(`/api/steps/${step.id}`, {
        method: 'PATCH',
        body: { annotations_json: JSON.stringify(anns), pii_status: status },
      });
    } else {
      await api(`/api/steps/${step.id}`, { method: 'PATCH', body: { pii_status: status } });
    }
    return status;
  } finally {
    inFlight.delete(step.id);
  }
}

/** Fetch + scan all pending steps in a workspace (app-level queue). */
export async function scanWorkspace(workspaceId: string): Promise<number> {
  if (!(await autoBlurEnabled())) return 0;
  const { steps } = await api<{ steps: Step[] }>(`/api/workspaces/${workspaceId}/pii-pending`);
  for (const s of steps) await scanStep(s);
  return steps.length;
}

/** Scan all pending steps in one guide — publish gate. */
export async function scanGuide(guideId: string): Promise<number> {
  if (!(await autoBlurEnabled())) return 0;
  const { steps } = await api<{ steps: Step[] }>(`/api/guides/${guideId}/pii-pending`);
  for (const s of steps) await scanStep(s);
  return steps.length;
}
