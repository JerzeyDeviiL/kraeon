import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { StepBranch } from '../../../shared/types.js';

export function listBranches(db: DB, decisionStepId: string): StepBranch[] {
  return db
    .prepare('SELECT * FROM step_branches WHERE decision_step_id = ? ORDER BY position')
    .all(decisionStepId) as unknown as StepBranch[];
}

export function listGuideBranches(db: DB, guideId: string): StepBranch[] {
  return db
    .prepare('SELECT * FROM step_branches WHERE guide_id = ? ORDER BY position')
    .all(guideId) as unknown as StepBranch[];
}

export function getBranch(db: DB, id: string): StepBranch | null {
  return (db.prepare('SELECT * FROM step_branches WHERE id = ?').get(id) as unknown as StepBranch) ?? null;
}

const BRANCH_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function createBranch(
  db: DB,
  input: { guideId: string; decisionStepId: string; label?: string },
): StepBranch {
  const branches = listBranches(db, input.decisionStepId);
  const used = new Set(branches.map((b) => b.branch_key));
  const key = BRANCH_KEYS.split('').find((k) => !used.has(k));
  if (!key) throw new Error('Maximum branches reached.');
  const b: StepBranch = {
    id: nanoid(),
    guide_id: input.guideId,
    decision_step_id: input.decisionStepId,
    branch_key: key,
    label: input.label ?? `Path ${key}`,
    position: branches.length,
    ends_with: 'rejoin',
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO step_branches (id, guide_id, decision_step_id, branch_key, label, position, ends_with, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(b.id, b.guide_id, b.decision_step_id, b.branch_key, b.label, b.position, b.ends_with, b.created_at);
  return b;
}

export function updateBranch(
  db: DB,
  id: string,
  patch: { label?: string; ends_with?: 'rejoin' | 'end' },
): void {
  const fields: string[] = [];
  const args: (string | number)[] = [];
  if (patch.label !== undefined) {
    fields.push('label = ?');
    args.push(patch.label);
  }
  if (patch.ends_with !== undefined) {
    fields.push('ends_with = ?');
    args.push(patch.ends_with);
  }
  if (fields.length === 0) return;
  args.push(id);
  db.prepare(`UPDATE step_branches SET ${fields.join(', ')} WHERE id = ?`).run(...args);
}

export function deleteBranch(db: DB, id: string): void {
  const b = getBranch(db, id);
  if (!b) return;
  // delete the branch's steps, then the branch record
  db.prepare('DELETE FROM steps WHERE parent_step_id = ? AND branch_key = ?').run(
    b.decision_step_id,
    b.branch_key,
  );
  db.prepare('DELETE FROM step_branches WHERE id = ?').run(id);
  db.prepare(
    'UPDATE step_branches SET position = position - 1 WHERE decision_step_id = ? AND position > ?',
  ).run(b.decision_step_id, b.position);
}

export function reorderBranches(db: DB, decisionStepId: string, orderedIds: string[]): void {
  const stmt = db.prepare('UPDATE step_branches SET position = ? WHERE id = ? AND decision_step_id = ?');
  orderedIds.forEach((id, i) => stmt.run(i, id, decisionStepId));
}
