import os from 'node:os';
import type { DB } from './db/index.js';
import { createUser } from './db/repo/users.js';
import { createOrg, createWorkspace } from './db/repo/workspaces.js';
import { setSetting } from './db/repo/settings.js';

export const SOLO_EMAIL = 'local@kraeon.invalid';

/**
 * Returns the user id the Solo edition runs as. On a fresh profile this
 * creates a passwordless owner account (empty password_hash — verifyPassword
 * can never match it, so /api/auth/login stays closed); sessions come from
 * the main-process soloSession IPC instead. On a profile that already has
 * users (e.g. a Team install that was replaced by Solo) it adopts the oldest
 * active owner without touching passwords.
 */
export function ensureSoloProfile(db: DB): string {
  const owner = db
    .prepare(
      "SELECT id FROM users WHERE org_role = 'owner' AND deactivated_at IS NULL ORDER BY created_at ASC LIMIT 1",
    )
    .get() as { id: string } | undefined;
  if (owner) return owner.id;

  const any = db
    .prepare('SELECT id FROM users WHERE deactivated_at IS NULL ORDER BY created_at ASC LIMIT 1')
    .get() as { id: string } | undefined;
  if (any) return any.id;

  const name = os.userInfo().username || 'Me';
  const user = createUser(db, {
    email: SOLO_EMAIL,
    name,
    passwordHash: '',
    orgRole: 'owner',
  });
  const orgId = createOrg(db, `${name}'s organization`);
  createWorkspace(db, { orgId, name: 'My guides', ownerUserId: user.id });
  // Team builds read this flag to force the "Set a password" claim page.
  setSetting(db, 'solo.unclaimed', '1');
  return user.id;
}
