import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/main/db/index.js';
import { migrations } from '../src/main/db/migrations.js';

describe('migrations', () => {
  it('apply cleanly on an empty DB and set user_version', () => {
    const db = openDatabase(':memory:');
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number };
    expect(v.user_version).toBe(migrations.length);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as unknown as { name: string }[];
    const names = tables.map((t) => t.name);
    for (const t of [
      'users', 'sessions', 'org', 'workspaces', 'workspace_members', 'guides', 'steps',
      'images', 'videos', 'view_events', 'api_tokens', 'webhooks', 'invites', 'pins',
      'audit_log', 'settings',
    ]) {
      expect(names).toContain(t);
    }
    db.close();
  });
});
