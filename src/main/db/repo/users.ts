import { nanoid } from 'nanoid';
import type { DB } from '../index.js';
import { now } from '../index.js';
import type { OrgRole, User } from '../../../shared/types.js';

interface UserRow extends User {
  password_hash: string;
}

export function createUser(
  db: DB,
  input: { email: string; name: string; passwordHash: string; orgRole: OrgRole },
): User {
  const user: UserRow = {
    id: nanoid(),
    email: input.email,
    name: input.name,
    password_hash: input.passwordHash,
    org_role: input.orgRole,
    created_at: now(),
  };
  db.prepare(
    'INSERT INTO users (id, email, name, password_hash, org_role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(user.id, user.email, user.name, user.password_hash, user.org_role, user.created_at);
  return toUser(user);
}

export function findUserByEmail(db: DB, email: string): (User & { password_hash: string }) | null {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
  return row ?? null;
}

export function findUserById(db: DB, id: string): User | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

export function userCount(db: DB): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
  return row.n;
}

function toUser(row: UserRow): User {
  const { password_hash: _ph, ...user } = row;
  return user;
}
