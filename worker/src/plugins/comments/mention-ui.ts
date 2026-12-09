/** Pure helpers behind the widget's @ picker, agent status and mention inbox. */
import {
  agentOf,
  AGENTS,
  ANY_AGENT,
  followers,
  isAgentId,
  isListening,
  LISTENING_MS,
  mentionTokens,
  waitsOnAgent,
  type AgentId,
  type Person,
} from './mentions';
import type { EmojiMatch } from './emoji';
import type { Thread } from './threads';

export type PickOption =
  | { kind: 'agent'; id: AgentId | typeof ANY_AGENT }
  | { kind: 'person'; person: Person }
  | { kind: 'emoji'; match: EmojiMatch };

// Same opening rule as the server's tokenizer, anchored at the caret.
const QUERY = /(^|[^\w@.+-])@([a-z0-9._%+-]*(?:@[a-z0-9.-]*)?)$/i;
const HANDLE_CHAR = /[a-z0-9._%+@-]/i;

/** The `@query` the caret sits in, or null when it is not in one. */
export function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = QUERY.exec(text.slice(0, caret));
  if (!m || m[2]!.length > 64) return null;
  return { start: m.index + m[1]!.length, query: m[2]!.toLowerCase() };
}

/** Who the picker offers for a query: matching agents first (a bare `@` offers
 *  only "Any agent"), then the people the server found for it, in its order.
 *  The viewer is never offered. */
export function pickOptions(
  query: string,
  people: readonly Person[],
  me: string,
  limit = 8,
): PickOption[] {
  const q = query.toLowerCase();
  const self = me.trim().toLowerCase();
  const found = people
    .filter((p) => p.email.includes('@') && p.email.trim().toLowerCase() !== self)
    .map((person): PickOption => ({ kind: 'person', person }));
  const agents: PickOption[] = q
    ? [
        ...AGENTS.filter((a) => a.id.startsWith(q) || a.name.toLowerCase().startsWith(q)).map(
          (a): PickOption => ({ kind: 'agent', id: a.id }),
        ),
        ...(ANY_AGENT.startsWith(q) ? [{ kind: 'agent', id: ANY_AGENT } as PickOption] : []),
      ]
    : [{ kind: 'agent', id: ANY_AGENT }];
  return [...agents, ...found].slice(0, limit);
}

/** What the picker inserts for a person: the server's handle, or the full email
 *  when that handle is taken by an agent. */
export const personHandle = (p: Person): string => {
  const h = (p.handle || p.email).toLowerCase();
  return isAgentId(h) || h === ANY_AGENT ? p.email.toLowerCase() : h;
};

/** Whether a plain Enter takes the highlighted row. For an emoji only when the
 *  highlight was moved or the query is a whole shortcode, so `:focus` stays text. */
export const enterPicks = (o: PickOption | undefined, query: string, moved: boolean) =>
  !!o && (o.kind !== 'emoji' || moved || o.match.name === query);

/** Replaces the token at `start`, through the caret and the rest of the word
 *  the caret sits inside, with `inserted`; the caret goes after it. */
export function replaceToken(
  text: string,
  start: number,
  caret: number,
  inserted: string,
  wordChar: RegExp,
): { text: string; caret: number } {
  let end = caret;
  while (end < text.length && wordChar.test(text[end]!)) end++;
  return {
    text: text.slice(0, start) + inserted + text.slice(end),
    caret: start + inserted.length,
  };
}

/** Replaces the `@query` at `start` (and the rest of a handle the caret sits
 *  inside) with `@handle `, and says where the caret goes. */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  handle: string,
): { text: string; caret: number } {
  const r = replaceToken(text, start, caret, `@${handle}`, HANDLE_CHAR);
  const spaced = r.text[r.caret] === ' ';
  return {
    text: spaced ? r.text : `${r.text.slice(0, r.caret)} ${r.text.slice(r.caret)}`,
    caret: r.caret + 1,
  };
}

type Beat = { id?: unknown; at?: unknown } | null | undefined;

/** The agents whose sessions refresh a heartbeat doc on the site. */
export const listeningAgents = (beats: Iterable<Beat>, now: number): Set<AgentId> =>
  new Set(
    [...beats]
      .filter((b) => isAgentId(b?.id) && isListening(b?.at, now))
      .map((b) => b!.id as AgentId),
  );

/** Milliseconds until the first live heartbeat goes stale, or null when none is live. */
export function staleIn(beats: Iterable<Beat>, now: number): number | null {
  const lefts = [...beats]
    .map((b) => (typeof b?.at === 'string' ? Date.parse(b.at) + LISTENING_MS - now : NaN))
    .filter((n) => n > 0);
  return lefts.length ? Math.min(...lefts) : null;
}

const nameOf = (id: string) => agentOf(id)?.name ?? 'an agent';
/** "Claude", "Claude or Codex", "Claude, Codex or Cursor". */
const names = (ids: readonly string[], join: 'and' | 'or') =>
  ids.length < 2
    ? ids.map(nameOf).join('')
    : `${ids.slice(0, -1).map(nameOf).join(', ')} ${join} ${nameOf(ids[ids.length - 1]!)}`;

export interface AgentStatus {
  tone: 'working' | 'waiting' | 'following';
  text: string;
}

/** The status line under an open thread agents follow, or null for none.
 *  Agents never answer a resolved thread, so it gets no line. */
export function agentStatus(t: Thread, listening: ReadonlySet<string>): AgentStatus | null {
  if (t.status !== 'open') return null;
  const f = followers(t, t.replies, t.claim);
  if (!f.length) return null;
  const named = f.filter(isAgentId);
  const any = f.includes(ANY_AGENT);
  const live = named.filter((id) => listening.has(id));
  if (waitsOnAgent(t, t.replies)) {
    if (live.length)
      return {
        tone: 'working',
        text: `${names(live, 'and')} ${live.length > 1 ? 'are' : 'is'} working on it…`,
      };
    if (any && listening.size) return { tone: 'working', text: 'An agent is picking it up…' };
    const who = named.length ? names(named, 'or') : '';
    return {
      tone: 'waiting',
      text:
        any && !named.length
          ? 'Waiting for an agent — no agent session is listening on this site.'
          : `Waiting for ${who} — no ${who} session is listening on this site.`,
    };
  }
  return live.length
    ? {
        tone: 'following',
        text: `${names(live, 'and')} ${live.length > 1 ? 'are' : 'is'} following this thread`,
      }
    : null;
}

/** The hint under a comment box whose text tags agents that no session listens for. */
export function composeHint(text: string, listening: ReadonlySet<string>): string | null {
  const tagged = mentionTokens(text);
  if (tagged.includes(ANY_AGENT) && !listening.size)
    return 'No agent session is listening on this site yet. An agent replies when a teammate starts one.';
  const idle = tagged.filter((id) => isAgentId(id) && !listening.has(id));
  if (!idle.length) return null;
  return `No ${names(idle, 'or')} session is listening on this site yet. It replies when a teammate starts one.`;
}

export interface MentionItem {
  site: string;
  threadId: string;
  id: string;
  author: string;
  email: string;
  picture: string;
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
      picture: s(m.picture),
      text: s(m.text),
      page: s(m.page),
      createdAt: s(m.createdAt),
      unread: m.unread === true,
    }))
    .filter((m) => m.site && m.threadId);
}

export const unreadMentionCount = (items: readonly MentionItem[]): number =>
  new Set(items.filter((m) => m.unread).map((m) => `${m.site}\n${m.id}`)).size;

export interface SiteMentions {
  here: MentionItem[];
  unread: number;
  /** Mentions on every other site, which the dashboard lists. */
  elsewhere: { total: number; unread: number };
}

/** `site`'s own mentions, then the rows of every other site from the second list. */
export const withOtherSites = (
  here: readonly MentionItem[],
  all: readonly MentionItem[],
  site: string,
): MentionItem[] => [...here, ...all.filter((m) => m.site !== site)];

/** Whether a 404 from the actions route means the mentions action does not exist,
 *  as opposed to a site that does not. */
export const mentionsMissing = (error: unknown): boolean =>
  error === 'no such plugin' || error === 'no such action';

export type MentionsLoader = (args: Record<string, string>) => Promise<MentionItem[]>;

/** One refresh: this site's list and every other site's, loaded together, each
 *  under its own cap. A half that fails keeps its rows from `prev`; with no
 *  list for this site yet, the result is null. */
export async function loadSiteMentions(
  load: MentionsLoader,
  site: string,
  prev: readonly MentionItem[] | null,
): Promise<MentionItem[] | null> {
  const [here, others] = await Promise.allSettled([load({ site }), load({ notSite: site })]);
  if (here.status === 'rejected' && !prev) return null;
  return withOtherSites(
    here.status === 'fulfilled' ? here.value : prev!.filter((m) => m.site === site),
    others.status === 'fulfilled' ? others.value : (prev ?? []),
    site,
  );
}

/** A refresh that applies only the newest call's result. A mention marked read
 *  while it loads (`epoch` moved) loads again, so the stale unread never lands. */
export function mentionsRefresher(o: {
  site: string;
  load: MentionsLoader;
  current: () => MentionItem[] | null;
  epoch: () => number;
  apply: (items: MentionItem[]) => void;
}): () => Promise<void> {
  let seq = 0;
  const refresh = async (): Promise<void> => {
    const mine = ++seq;
    const epoch = o.epoch();
    const items = await loadSiteMentions(o.load, o.site, o.current());
    if (mine !== seq) return;
    if (epoch !== o.epoch()) return refresh();
    if (items) o.apply(items);
  };
  return refresh;
}

/** The viewer's mentions on `site`, and how many sit on other sites. */
export function mentionsOn(items: readonly MentionItem[], site: string): SiteMentions {
  const here = items.filter((m) => m.site === site);
  const others = items.filter((m) => m.site !== site);
  return {
    here,
    unread: unreadMentionCount(here),
    elsewhere: {
      total: new Set(others.map((m) => `${m.site}\n${m.id}`)).size,
      unread: unreadMentionCount(others),
    },
  };
}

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
