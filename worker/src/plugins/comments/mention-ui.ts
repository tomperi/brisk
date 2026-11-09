/** Pure helpers behind the widget's @ picker, Claude status and mention inbox. */
import {
  awaitingClaude,
  CLAUDE,
  followedByClaude,
  isListening,
  LISTENING_MS,
  resolveMentions,
  type Person,
} from './mentions';
import type { Thread } from './threads';

export type PickOption = { kind: 'claude' } | { kind: 'person'; person: Person };

// Same opening rule as the server's tokenizer, anchored at the caret.
const QUERY = /(^|[^\w@.+-])@([a-z0-9._%+-]*(?:@[a-z0-9.-]*)?)$/i;
const HANDLE_CHAR = /[a-z0-9._%+@-]/i;

/** The `@query` the caret sits in, or null when it is not in one. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = QUERY.exec(text.slice(0, caret));
  if (!m || m[2]!.length > 64) return null;
  return { start: m.index + m[1]!.length, query: m[2]!.toLowerCase() };
}

/** Who the picker offers for a query: Claude first when it matches, then
 *  people by name or email prefix. The viewer is never offered. */
export function pickOptions(
  query: string,
  people: readonly Person[],
  me: string,
  limit = 6,
): PickOption[] {
  const q = query.toLowerCase();
  const self = me.trim().toLowerCase();
  const score = (p: Person): number => {
    const name = p.name.toLowerCase();
    const email = p.email.toLowerCase();
    if (!q || name.startsWith(q) || email.startsWith(q)) return 2;
    return name.split(/[\s._-]+/).some((w) => w.startsWith(q)) ? 1 : 0;
  };
  const ranked = people
    .filter((p) => p.email.includes('@') && p.email.trim().toLowerCase() !== self)
    .map((person, i) => ({ person, s: score(person), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(({ person }): PickOption => ({ kind: 'person', person }));
  const claude: PickOption[] = CLAUDE.startsWith(q) ? [{ kind: 'claude' }] : [];
  return [...claude, ...ranked].slice(0, limit);
}

/** Replaces the `@query` at `start` (and the rest of a handle the caret sits
 *  inside) with `@handle `, and says where the caret goes. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  handle: string,
): { text: string; caret: number } {
  let end = caret;
  while (end < text.length && HANDLE_CHAR.test(text[end]!)) end++;
  const after = text.slice(end);
  const inserted = `@${handle}${after.startsWith(' ') ? '' : ' '}`;
  return {
    text: text.slice(0, start) + inserted + after,
    caret: start + inserted.length + (after.startsWith(' ') ? 1 : 0),
  };
}

const beatAt = (beat: unknown): unknown => (beat as { at?: unknown } | null | undefined)?.at;

/** True while a Claude Code session refreshes the site's heartbeat doc. */
export const claudeListening = (beat: unknown, now: number): boolean =>
  isListening(beatAt(beat), now);

/** Milliseconds until a live heartbeat goes stale, or null when it already is. */
export function staleIn(beat: unknown, now: number): number | null {
  const at = beatAt(beat);
  const left = typeof at === 'string' ? Date.parse(at) + LISTENING_MS - now : NaN;
  return left > 0 ? left : null;
}

export const NOT_LISTENING = 'Waiting for Claude — no Claude session is listening on this site.';
export const COMPOSE_NOT_LISTENING =
  'No Claude session is listening on this site yet. Claude replies when a teammate starts one.';

export interface ClaudeStatus {
  tone: 'working' | 'waiting' | 'following';
  text: string;
}

/** The status line under an open thread Claude follows, or null for none.
 *  Claude never answers a resolved thread, so it gets no line. */
export function claudeStatus(t: Thread, listening: boolean): ClaudeStatus | null {
  if (t.kind === 'draft' || t.status !== 'open' || !followedByClaude(t, t.replies)) return null;
  if (awaitingClaude(t, t.replies))
    return listening
      ? { tone: 'working', text: 'Claude is working on it…' }
      : { tone: 'waiting', text: NOT_LISTENING };
  return listening ? { tone: 'following', text: 'Claude is following this thread' } : null;
}

export const tagsClaude = (text: string, people: readonly Person[]): boolean =>
  resolveMentions(text, people).includes(CLAUDE);

export interface MentionItem {
  site: string;
  threadId: string;
  id: string;
  author: string;
  email: string;
  text: string;
  page: string;
  createdAt: string;
  unread: boolean;
}

const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The `mentions` action's result, with malformed rows dropped. */
export function parseMentionItems(raw: unknown): MentionItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
    .map((m) => ({
      site: s(m.site),
      threadId: s(m.threadId),
      id: s(m.id),
      author: s(m.author),
      email: s(m.email),
      text: s(m.text),
      page: s(m.page),
      createdAt: s(m.createdAt),
      unread: m.unread === true,
    }))
    .filter((m) => m.site && m.threadId);
}

export const unreadMentionCount = (items: readonly MentionItem[]): number =>
  new Set(items.filter((m) => m.unread).map((m) => `${m.site}\n${m.id}`)).size;

const DEEP_LINK = 'brisk-comment';

/** A link to the thread's page on its site that opens the thread: a
 *  `?brisk-comment=<id>` query, because a hash route owns the hash. A path-form
 *  site URL (`/s/<name>/`) may or may not already prefix the stored page. */
export function mentionHref(item: Pick<MentionItem, 'page' | 'threadId'>, siteUrl: string): string {
  const base = new URL(siteUrl);
  const page = item.page || '/';
  const full = page.startsWith(base.pathname)
    ? page
    : `${base.pathname.replace(/\/$/, '')}/${page.replace(/^\//, '')}`;
  const h = full.indexOf('#');
  const path = h < 0 ? full : full.slice(0, h);
  const hash = h < 0 ? '' : full.slice(h);
  const link = `${DEEP_LINK}=${encodeURIComponent(item.threadId)}`;
  return `${base.origin}${path}${path.includes('?') ? '&' : '?'}${link}${hash}`;
}

/** Splits a `brisk-comment` deep link off `location.search`. `search` is the
 *  rest, byte for byte, so the page keeps its identity once the link is dropped. */
export function takeDeepLink(search: string): { id: string | null; search: string } {
  const m = new RegExp(`([?&])${DEEP_LINK}=([^&]*)(&?)`).exec(search);
  if (!m) return { id: null, search };
  let id: string | null = null;
  try {
    id = decodeURIComponent(m[2]!) || null;
  } catch {
    id = null;
  }
  const rest = search.slice(0, m.index) + (m[3] ? m[1] : '') + search.slice(m.index + m[0].length);
  return { id, search: rest === '?' ? '' : rest };
}
