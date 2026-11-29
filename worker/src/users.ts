import type { User } from './env';
import type { Database } from './platform/types';

export interface Member {
  email: string;
  name: string;
  picture?: string;
  lastSeen: string;
  /** What an @ tag for this person reads: the local part when no one else has it. */
  handle: string;
}

const REFRESH_MS = 10 * 60_000;
const lastWrite = new Map<string, number>();

/** Identities that are not people: the anonymous visitor and the CI token. */
const isPerson = (user: User): boolean => user.email.includes('@') && user.email !== 'ci@brisk';
const localOf = (email: string) => email.slice(0, email.indexOf('@'));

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
      `INSERT INTO users (email, local, name, picture, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET name = excluded.name, picture = excluded.picture,
       last_seen = excluded.last_seen`,
    )
    .bind(email, localOf(email), user.name || email, user.picture ?? null, at, at)
    .run();
  lastWrite.set(key, now);
}

interface UserRow {
  email: string;
  local: string;
  name: string;
  picture: string | null;
  last_seen: string;
  rank: number;
  sort_name: string;
  shared: number;
}

const toMember = (r: UserRow): Member => ({
  email: r.email,
  name: r.name,
  ...(r.picture ? { picture: r.picture } : {}),
  lastSeen: r.last_seen,
  handle: r.shared === 1 ? r.local : r.email,
});

export const USERS_PAGE = 20;
export const USERS_PAGE_MAX = 100;

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
type Cursor = [rank: number, name: string, email: string];
const encodeCursor = (c: Cursor) => btoa(encodeURIComponent(JSON.stringify(c)));
function decodeCursor(raw: string | undefined): Cursor {
  if (!raw) return [-1, '', ''];
  try {
    const c = JSON.parse(decodeURIComponent(atob(raw))) as unknown;
    if (
      Array.isArray(c) &&
      typeof c[0] === 'number' &&
      typeof c[1] === 'string' &&
      typeof c[2] === 'string'
    )
      return [c[0], c[1], c[2]];
  } catch {
    // fall through
  }
  throw new UserSearchError('bad cursor');
}

export class UserSearchError extends Error {}

/**
 * One page of the people who signed in, best match first. With `q`: an exact
 * email or handle, then a prefix of the email, the name or a word in the name,
 * then the letters of `q` in order anywhere (fuzzy). Without `q`: everyone
 * by name. `next` is the cursor for the page after, null on the last one.
 */
export async function searchUsers(
  db: Database,
  opts: { q?: string; cursor?: string; limit?: number } = {},
): Promise<{ users: Member[]; next: string | null }> {
  const q = (opts.q ?? '').trim().toLowerCase().replace(/^@/, '').slice(0, 64);
  const limit = Math.min(
    Math.max(Math.floor(opts.limit ?? USERS_PAGE) || USERS_PAGE, 1),
    USERS_PAGE_MAX,
  );
  const after = decodeCursor(opts.cursor);
  const e = escapeLike(q);
  const fuzzy = `%${[...q].map(escapeLike).join('%')}%`;
  const { results } = await db
    .prepare(
      `WITH m AS (
         SELECT email, local, name, picture, last_seen, lower(name) AS sort_name,
           CASE
             WHEN ?1 = '' THEN 0
             WHEN email = ?1 OR local = ?1 THEN 0
             WHEN email LIKE ?2 ESCAPE '\\' OR lower(name) LIKE ?2 ESCAPE '\\'
               OR lower(name) LIKE ?3 ESCAPE '\\' THEN 1
             WHEN email LIKE ?4 ESCAPE '\\' OR lower(name) LIKE ?4 ESCAPE '\\' THEN 2
             ELSE 3
           END AS rank
         FROM users)
       SELECT m.*, (SELECT count(*) FROM users u WHERE u.local = m.local) AS shared
       FROM m
       WHERE rank < 3 AND (rank, sort_name, email) > (?5, ?6, ?7)
       ORDER BY rank, sort_name, email
       LIMIT ?8`,
    )
    .bind(q, `${e}%`, `% ${e}%`, fuzzy, after[0], after[1], after[2], limit + 1)
    .all<UserRow>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return {
    users: page.map(toMember),
    next:
      results.length > limit && last ? encodeCursor([last.rank, last.sort_name, last.email]) : null,
  };
}

/** The people an @ tag in a comment can name: anyone with one of these emails
 *  or local parts. Bounded by the tags in one text, not by the size of the org. */
export async function usersForHandles(
  db: Database,
  handles: readonly string[],
): Promise<{ email: string; name: string }[]> {
  const emails = handles.filter((h) => h.includes('@'));
  const locals = handles.filter((h) => !h.includes('@'));
  if (!emails.length && !locals.length) return [];
  const slots = (n: number) => Array.from({ length: n }, () => '?').join(', ') || 'NULL';
  const { results } = await db
    .prepare(
      `SELECT email, name FROM users WHERE email IN (${slots(emails.length)}) OR local IN (${slots(locals.length)})`,
    )
    .bind(...emails, ...locals)
    .all<{ email: string; name: string }>();
  return results;
}
