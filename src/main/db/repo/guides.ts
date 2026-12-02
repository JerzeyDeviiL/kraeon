import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { Guide, GuideStatus } from '../../../shared/types.js';

export function createGuide(
  db: DB,
  input: { workspaceId: string; title: string; createdBy: string; description?: string },
): Guide {
  const ts = now();
  const guide: Guide = {
    id: nanoid(),
    workspace_id: input.workspaceId,
    title: input.title,
    description: input.description ?? '',
    status: 'draft',
    revision: 1,
    visibility: 'workspace',
    share_token: null,
    created_by: input.createdBy,
    created_at: ts,
    updated_at: ts,
  };
  db.prepare(
    `INSERT INTO guides (id, workspace_id, title, description, status, revision, visibility,
      share_token, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    guide.id,
    guide.workspace_id,
    guide.title,
    guide.description,
    guide.status,
    guide.revision,
    guide.visibility,
    guide.share_token,
    guide.created_by,
    guide.created_at,
    guide.updated_at,
  );
  return guide;
}

export interface ListGuidesOpts {
  workspaceId: string;
  q?: string;
  status?: GuideStatus;
}

export function listGuides(db: DB, opts: ListGuidesOpts): Guide[] {
  const conds = ['g.workspace_id = ?'];
  const args: (string | number)[] = [opts.workspaceId];
  if (opts.q) {
    conds.push('g.title LIKE ?');
    args.push(`%${opts.q}%`);
  }
  if (opts.status) {
    conds.push('g.status = ?');
    args.push(opts.status);
  }
  return db
    .prepare(
      `SELECT g.*, u.name AS author_name,
              (SELECT COUNT(*) FROM steps s WHERE s.guide_id = g.id) AS step_count
       FROM guides g JOIN users u ON u.id = g.created_by
       WHERE ${conds.join(' AND ')}
       ORDER BY g.updated_at DESC`,
    )
    .all(...args) as unknown as Guide[];
}

export function getGuide(db: DB, id: string): Guide | null {
  const row = db
    .prepare(
      `SELECT g.*, u.name AS author_name,
              (SELECT COUNT(*) FROM steps s WHERE s.guide_id = g.id) AS step_count
       FROM guides g JOIN users u ON u.id = g.created_by WHERE g.id = ?`,
    )
    .get(id) as unknown as Guide | undefined;
  return row ?? null;
}

export function updateGuide(
  db: DB,
  id: string,
  patch: { title?: string; description?: string; status?: GuideStatus },
): void {
  const fields: string[] = [];
  const args: (string | number)[] = [];
  if (patch.title !== undefined) {
    fields.push('title = ?');
    args.push(patch.title);
  }
  if (patch.description !== undefined) {
    fields.push('description = ?');
    args.push(patch.description);
  }
  if (patch.status !== undefined) {
    fields.push('status = ?');
    args.push(patch.status);
    if (patch.status === 'published') fields.push('revision = revision + 1');
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  args.push(now(), id);
  db.prepare(`UPDATE guides SET ${fields.join(', ')} WHERE id = ?`).run(...args);
}

export function touchGuide(db: DB, id: string): void {
  db.prepare('UPDATE guides SET updated_at = ? WHERE id = ?').run(now(), id);
}

export function deleteGuide(db: DB, id: string): void {
  db.prepare('DELETE FROM guides WHERE id = ?').run(id);
}

export function duplicateGuide(db: DB, id: string, createdBy: string): Guide | null {
  const src = getGuide(db, id);
  if (!src) return null;
  const copy = createGuide(db, {
    workspaceId: src.workspace_id,
    title: `${src.title} (copy)`,
    description: src.description,
    createdBy,
  });
  const steps = db
    .prepare('SELECT * FROM steps WHERE guide_id = ? ORDER BY position')
    .all(id) as unknown as Record<string, unknown>[];
  const insert = db.prepare(
    `INSERT INTO steps (id, guide_id, position, parent_step_id, branch_key, kind, title, body_html,
       image_id, annotations_json, zoom_json, click_json, url, app_name, selector, element_text,
       revision, created_at, updated_at, revised_in_guide_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ts = now();
  for (const s of steps) {
    insert.run(
      nanoid(),
      copy.id,
      s.position as number,
      null, // branch parent ids remapped in phase 3
      s.branch_key as string | null,
      s.kind as string,
      s.title as string,
      s.body_html as string,
      s.image_id as string | null,
      s.annotations_json as string | null,
      s.zoom_json as string | null,
      s.click_json as string | null,
      s.url as string | null,
      s.app_name as string | null,
      s.selector as string | null,
      s.element_text as string | null,
      s.revision as number,
      ts,
      ts,
      copy.revision, // revised-in starts at the copy's own guide revision
    );
  }
  return getGuide(db, copy.id);
}
