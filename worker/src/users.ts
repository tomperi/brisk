import type { User } from './env';
import type { Database } from './platform/types';

export interface Member {
  email: string;
  name: string;
  picture?: string;
  lastSeen: string;
}

const REFRESH_MS = 10 * 60_000;
const lastWrite = new Map<string, number>();

/** Identities that are not people: the anonymous visitor and the CI token. */
const isPerson = (user: User): boolean => user.email.includes('@') && user.email !== 'ci@brisk';

/**
 * Upsert the signed-in user. Throttled per isolate so a busy session costs one
 * write per ten minutes, not one per request; `last_seen` is that coarse.
 */
export async function recordUser(db: Database, user: User, now = Date.now()): Promise<void> {
  if (!isPerson(user)) return;
  const email = user.email.trim().toLowerCase();
  const key = `${email}\n${user.name}\n${user.picture ?? ''}`;
  if (now - (lastWrite.get(key) ?? 0) < REFRESH_MS) return;
  const at = new Date(now).toISOString();
  await db
    .prepare(
      `INSERT INTO users (email, name, picture, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET name = excluded.name, picture = excluded.picture,
       last_seen = excluded.last_seen`,
    )
    .bind(email, user.name || email, user.picture ?? null, at, at)
    .run();
  lastWrite.set(key, now);
}

interface UserRow {
  email: string;
  name: string;
  picture: string | null;
  last_seen: string;
}

export async function listUsers(db: Database): Promise<Member[]> {
  const { results } = await db
    .prepare(
      'SELECT email, name, picture, last_seen FROM users ORDER BY name COLLATE NOCASE, email',
    )
    .all<UserRow>();
  return results.map((r) => ({
    email: r.email,
    name: r.name,
    ...(r.picture ? { picture: r.picture } : {}),
    lastSeen: r.last_seen,
  }));
}
