import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { Image } from '../../../shared/types.js';

export function createImage(
  db: DB,
  input: { path: string; width?: number | null; height?: number | null; originalImageId?: string | null },
): Image {
  const img: Image = {
    id: nanoid(),
    path: input.path,
    width: input.width ?? null,
    height: input.height ?? null,
    original_image_id: input.originalImageId ?? null,
    created_at: now(),
  };
  db.prepare(
    'INSERT INTO images (id, path, width, height, original_image_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(img.id, img.path, img.width, img.height, img.original_image_id, img.created_at);
  return img;
}

export function getImage(db: DB, id: string): Image | null {
  return (db.prepare('SELECT * FROM images WHERE id = ?').get(id) as unknown as Image) ?? null;
}
