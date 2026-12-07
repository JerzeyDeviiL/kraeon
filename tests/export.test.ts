import { describe, it, expect } from 'vitest';
import {
  slugify, stepImageName, linearizeSteps,
  renderGuideHtml, renderGuideMarkdown, renderMagicCopyHtml,
} from '../src/shared/exportHtml';
import { grayDownscale, frameDiff, findCuts } from '../src/shared/sceneDetect';
import type { Guide, Step, StepBranch } from '../src/shared/types';

const guide: Guide = {
  id: 'g1', workspace_id: 'w1', title: 'Deploy <script>alert(1)</script>',
  description: 'A guide', status: 'published', revision: 2, visibility: 'private',
  share_token: null, created_by: 'u1', created_at: '2026-11-30T10:00:00Z',
  updated_at: '2026-11-30T10:00:00Z',
};

function mkStep(over: Partial<Step>): Step {
  return {
    id: over.id ?? 's1', guide_id: 'g1', position: over.position ?? 0,
    parent_step_id: over.parent_step_id ?? null, branch_key: over.branch_key ?? null,
    kind: over.kind ?? 'step', title: over.title ?? 'Do thing',
    body_html: over.body_html ?? '', image_id: over.image_id ?? null,
    annotations_json: null, crop_json: null, zoom_json: null, click_json: null,
    url: null, app_name: null, selector: null, element_text: null,
    revision: 1, pii_status: 'clean',
    created_at: '', updated_at: '', ...over,
  };
}

const decision = mkStep({ id: 'd1', position: 1, kind: 'decision', title: 'Which way?' });
const bSteps: Step[] = [
  mkStep({ id: 'm1', position: 0, title: 'First' }),
  decision,
  mkStep({ id: 'a1', position: 0, parent_step_id: 'd1', branch_key: 'A', title: 'Admin path' }),
  mkStep({ id: 'a2', position: 1, parent_step_id: 'd1', branch_key: 'A', title: 'Admin done' }),
  mkStep({ id: 'b1', position: 0, parent_step_id: 'd1', branch_key: 'B', title: 'User path' }),
];
const branches: StepBranch[] = [
  { id: 'br1', guide_id: 'g1', decision_step_id: 'd1', branch_key: 'B', label: 'Normal user', position: 1, ends_with: 'end', created_at: '' },
  { id: 'br2', guide_id: 'g1', decision_step_id: 'd1', branch_key: 'A', label: 'Admin', position: 0, ends_with: 'rejoin', created_at: '' },
];

describe('exportHtml', () => {
  const data = { guide, steps: bSteps, branches, workspaceName: 'Ops', authorName: 'Ada' };

  it('linearizes main path then branches in order with A1/A2 numbering', () => {
    const items = linearizeSteps(data);
    const steps = items.filter((i) => i.step);
    expect(steps.map((i) => i.step!.id)).toEqual(['m1', 'd1', 'a1', 'a2', 'b1']);
    expect(steps.map((i) => i.number)).toEqual(['1', '2', 'A1', 'A2', 'B1']);
    const heads = items.filter((i) => i.kind === 'branch-header');
    expect(heads[0].branchKey).toBe('A'); // position order respected
    const ends = items.filter((i) => i.kind === 'branch-end');
    expect(ends.find((e) => e.branchKey === 'B')!.endsWith).toBe('end');
  });

  it('escapes titles (XSS) and sanitizes body_html', () => {
    const html = renderGuideHtml(data, { mode: 'web', imageSrc: () => null });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    const dirty = { ...data, steps: [mkStep({ body_html: '<p onclick="x()">hi<script>bad()</script><img src=x onerror=y></p>' })] };
    const h2 = renderGuideHtml(dirty, { mode: 'web', imageSrc: () => null });
    expect(h2).not.toContain('onclick');
    expect(h2).not.toContain('<script>');
    expect(h2).not.toContain('<img src=x');
    expect(h2).toContain('<p>hi');
  });

  it('imageSrc controls flattened selection and produces branch labels', () => {
    const seen: string[] = [];
    const html = renderGuideHtml(
      { ...data, steps: [mkStep({ id: 'i1', image_id: 'img1' })] },
      { mode: 'web', imageSrc: (s) => { seen.push(s.id); return `/api/images/${s.image_id}?variant=flattened`; } },
    );
    expect(seen).toEqual(['i1']);
    expect(html).toContain('variant=flattened');
    const h2 = renderGuideHtml(data, { mode: 'web', imageSrc: () => null });
    expect(h2).toContain('Path A: Admin');
    expect(h2).toContain('End of guide on this path');
    expect(h2).toContain('Rejoins main path');
  });

  it('markdown generation includes paths and image links', () => {
    const md = renderGuideMarkdown(
      { ...data, steps: [...bSteps.map((s) => ({ ...s, image_id: 'im' }))] },
      (s, i) => `images/0${i}-x.png`,
    );
    expect(md).toContain('# Deploy <script>alert(1)</script>');
    expect(md).toContain('**Path A: Admin**');
    expect(md).toContain('### A1. Admin path');
    expect(md).toContain('![');
    expect(md).toContain('_End of guide on this path._');
  });

  it('zoomed step: export shows only the crop, outline + cursor in crop space', () => {
    // 1600x1000 image, crop 400x250 at (600,300); target 80x30 at viewport (700,360)
    const step = mkStep({
      id: 'z1',
      image_id: 'img',
      zoom_json: JSON.stringify({ x: 600, y: 300, w: 400, h: 250 }),
      click_json: JSON.stringify({ x: 740, y: 375, w: 80, h: 30, rx: 700, ry: 360, vw: 1600, vh: 1000, dpr: 1 }),
    });
    const html = renderGuideHtml(
      { ...data, steps: [step] },
      { mode: 'web', imageSrc: () => '/img/z1', imgDims: () => ({ w: 1600, h: 1000 }) } as never,
    );
    expect(html).toContain('class="shot-crop" style="aspect-ratio:400 / 250"');
    expect(html).toContain('width:400%;left:-150%;top:-120%');
    expect(html).toContain('viewBox="0 0 400 250"');
    // outline at crop-space (100,60) minus 4px pad
    expect(html).toContain('<rect x="96" y="56" width="88" height="38"');
    // cursor tip on the click point in crop space (140,75)
    expect(html).toMatch(/class="click-cursor" transform="translate\(140 75\)/);
  });

  it('live-feed capture with the real pointer gets no drawn cursor', () => {
    const step = mkStep({
      id: 'z2',
      image_id: 'img',
      click_json: JSON.stringify({ x: 740, y: 375, w: 80, h: 30, rx: 700, ry: 360, vw: 1600, vh: 1000, dpr: 1, cursorInImage: true }),
    });
    const html = renderGuideHtml(
      { ...data, steps: [step] },
      { mode: 'web', imageSrc: () => '/img/z2', imgDims: () => ({ w: 1600, h: 1000 }) } as never,
    );
    expect(html).toContain('<rect x="696" y="356"');
    expect(html).not.toContain('class="click-cursor"');
  });

  it('slug/naming', () => {
    expect(slugify('Click "Save & Continue!"')).toBe('click-save-continue');
    expect(slugify('!!!')).toBe('step');
    expect(stepImageName(mkStep({ title: 'Add user' }), 0)).toBe('01-add-user.png');
    expect(stepImageName(mkStep({ title: 'Add user' }), 11)).toBe('12-add-user.png');
  });

  it('magic copy emits semantic html', () => {
    const h = renderMagicCopyHtml(
      { ...data, steps: [mkStep({ title: 'Do', image_id: 'i' })] },
      () => 'data:image/png;base64,AA',
    );
    expect(h).toContain('<h3>1. Do</h3>');
    expect(h).toContain('<img src="data:image/png');
    expect(h).toContain('width="640"');
  });
});

describe('sceneDetect', () => {
  const solid = (v: number, w = 4, h = 4) => {
    const a = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { a[i * 4] = v; a[i * 4 + 1] = v; a[i * 4 + 2] = v; a[i * 4 + 3] = 255; }
    return a;
  };

  it('downscales and diffs frames', () => {
    const a = grayDownscale(solid(0), 4, 4, 4, 4);
    const b = grayDownscale(solid(255), 4, 4, 4, 4);
    expect(frameDiff(a, b)).toBeGreaterThan(200);
    expect(frameDiff(a, a)).toBe(0);
  });

  it('findCuts respects threshold and min gap', () => {
    const diffs = [0, 0, 30, 0, 0, 40, 50, 0, 0, 25];
    const cuts = findCuts(diffs, 20, 2);
    // diffs[i] is between frame i and i+1 → cuts at index i+1
    expect(cuts.map((c) => c.index)).toEqual([3, 6, 10]);
    const cuts2 = findCuts(diffs, 20, 4);
    expect(cuts2.map((c) => c.index)).toEqual([3, 7]);
    expect(findCuts(diffs, 60, 2)).toEqual([]);
  });
});
