import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { Step, StepKind } from '../../../shared/types.js';

export function listSteps(db: DB, guideId: string): Step[] {
  return db
    .prepare('SELECT * FROM steps WHERE guide_id = ? ORDER BY position')
    .all(guideId) as unknown as Step[];
}

export function getStep(db: DB, id: string): Step | null {
  return (db.prepare('SELECT * FROM steps WHERE id = ?').get(id) as unknown as Step) ?? null;
}

export function createStep(
  db: DB,
  input: {
    guideId: string;
    kind?: StepKind;
    title?: string;
    /** 0-based index to insert at; defaults to end of the container */
    index?: number;
    /** Branch container: both must be set together (main path = both null) */
    parentStepId?: string | null;
    branchKey?: string | null;
  },
): Step {
  const ts = now();
  const parentId = input.parentStepId ?? null;
  const branchKey = input.branchKey ?? null;
  // position is scoped to the container (main path or a single branch)
  const max = db
    .prepare(
      `SELECT COALESCE(MAX(position), -1) AS m FROM steps
       WHERE guide_id = ? AND parent_step_id IS ? AND branch_key IS ?`,
    )
    .get(input.guideId, parentId, branchKey) as { m: number };
  let position = max.m + 1;
  if (input.index !== undefined && input.index <= max.m) {
    db.prepare(
      `UPDATE steps SET position = position + 1
       WHERE guide_id = ? AND parent_step_id IS ? AND branch_key IS ? AND position >= ?`,
    ).run(input.guideId, parentId, branchKey, input.index);
    position = input.index;
  }
  const guideRev = (
    db.prepare('SELECT revision FROM guides WHERE id = ?').get(input.guideId) as unknown as {
      revision: number;
    }
  ).revision;
  const step: Step = {
    id: nanoid(),
    guide_id: input.guideId,
    position,
    parent_step_id: parentId,
    branch_key: branchKey,
    kind: input.kind ?? 'step',
    title: input.title ?? '',
    body_html: '',
    image_id: null,
    annotations_json: null,
    crop_json: null,
    zoom_json: null,
    click_json: null,
    url: null,
    app_name: null,
    selector: null,
    element_text: null,
    revision: 1,
    created_at: ts,
    updated_at: ts,
  };
  db.prepare(
    `INSERT INTO steps (id, guide_id, position, parent_step_id, branch_key, kind, title, body_html,
       image_id, annotations_json, zoom_json, click_json, url, app_name, selector, element_text,
       revision, created_at, updated_at, revised_in_guide_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    step.id,
    step.guide_id,
    step.position,
    step.parent_step_id,
    step.branch_key,
    step.kind,
    step.title,
    step.body_html,
    step.image_id,
    step.annotations_json,
    step.zoom_json,
    step.click_json,
    step.url,
    step.app_name,
    step.selector,
    step.element_text,
    step.revision,
    step.created_at,
    step.updated_at,
    guideRev,
  );
  return step;
}

const EDITABLE = [
  'title',
  'body_html',
  'kind',
  'image_id',
  'annotations_json',
  'crop_json',
  'pii_status',
  'zoom_json',
  'click_json',
  'url',
  'app_name',
  'selector',
  'element_text',
] as const;

export function updateStep(db: DB, id: string, patch: Partial<Step>): void {
  const fields: string[] = [];
  const args: (string | number | null)[] = [];
  for (const key of EDITABLE) {
    if (patch[key] !== undefined) {
      fields.push(`${key} = ?`);
      args.push(patch[key] as string | null);
    }
  }
  if (fields.length === 0) return;
  // At most one revision bump per guide revision: only count as "revised"
  // when this edit is the first since the last publish.
  fields.push(
    `revision = revision + CASE WHEN revised_in_guide_rev IS NOT
       (SELECT revision FROM guides WHERE guides.id = steps.guide_id) THEN 1 ELSE 0 END`,
    `revised_in_guide_rev = (SELECT revision FROM guides WHERE guides.id = steps.guide_id)`,
    'updated_at = ?',
  );
  args.push(now(), id);
  db.prepare(`UPDATE steps SET ${fields.join(', ')} WHERE id = ?`).run(...args);
}

export function deleteStep(db: DB, id: string): void {
  const step = getStep(db, id);
  if (!step) return;
  // deleting a decision step also removes its branches' steps via FK cascade
  // (parent_step_id) and step_branches (decision_step_id)
  db.prepare('DELETE FROM steps WHERE id = ?').run(id);
  db.prepare(
    `UPDATE steps SET position = position - 1
     WHERE guide_id = ? AND parent_step_id IS ? AND branch_key IS ? AND position > ?`,
  ).run(step.guide_id, step.parent_step_id, step.branch_key, step.position);
}

export function reorderSteps(db: DB, guideId: string, orderedIds: string[]): void {
  const stmt = db.prepare('UPDATE steps SET position = ? WHERE id = ? AND guide_id = ?');
  orderedIds.forEach((id, i) => stmt.run(i, id, guideId));
}
