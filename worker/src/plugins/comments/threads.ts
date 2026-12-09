import { anchorLines, anchorOfRecord, type Anchor } from './anchor';
import { isUnread } from './inbox';
import type { Claim } from './mentions';

export type Status = 'open' | 'resolved' | 'deleted';
export type Filter = 'unread' | Status;
export type Scope = 'page' | 'site';
export const FILTERS: readonly Filter[] = ['unread', 'open', 'resolved', 'deleted'];

/** The quick row: one click reacts with these. Any other single emoji works too. */
export const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '✅', '❓', '🔥'] as const;
/** One emoji, as `parseEmoji` returns it. */
export type Emoji = string;
/** One emoji, for browsers without the regex v flag. Looser than RGI_Emoji. */
export const LOOSE_ONE_EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]\u{FE0F}?\u{20E3}|\p{Extended_Pictographic}\u{FE0F}?\p{Emoji_Modifier}?(?:\u{200D}\p{Extended_Pictographic}\u{FE0F}?\p{Emoji_Modifier}?)*)$/u;
const ONE_EMOJI: RegExp = (() => {
  try {
    return new RegExp('^\\p{RGI_Emoji}$', 'v');
  } catch {
    return LOOSE_ONE_EMOJI;
  }
})();
/** A check for one emoji and nothing else, null otherwise. A text-style one (❤)
 *  comes back in its emoji style (❤️), so both count as the same reaction. */
export const emojiParser =
  (one: RegExp) =>
  (raw: unknown): Emoji | null => {
    if (typeof raw !== 'string' || !raw || raw.length > 32) return null;
    if (one.test(raw)) return raw;
    const styled = raw + '\u{FE0F}';
    return one.test(styled) ? styled : null;
  };
export const parseEmoji = emojiParser(ONE_EMOJI);

export interface Person {
  name: string;
  email: string;
}

export interface Reaction {
  emoji: Emoji;
  by: Person[];
  mine: string | null;
}

export interface StoredDoc {
  id: string;
  createdAt: string;
  [k: string]: unknown;
}

export interface Reply {
  id: string;
  author: string;
  email: string;
  text: string;
  createdAt: string;
  reactions: Reaction[];
  mentions: string[];
  /** The agent id (`claude`, `codex`, …) on a post by an agent session, else empty. */
  agent: string;
  onBehalfOfName: string;
  /** The author's sign-in picture, '' when unknown. */
  picture: string;
}

export interface Thread {
  id: string;
  /** The site that stores the thread: every write about it goes there. */
  site: string;
  page: string;
  /** The route `page` ends with ('' for none); undefined when saved before routes counted. */
  route: string | undefined;
  anchor: Anchor;
  label: string;
  textSnippet: string;
  status: Status;
  statusBy: string;
  author: string;
  email: string;
  text: string;
  mentions: string[];
  agent: string;
  onBehalfOfName: string;
  picture: string;
  /** The agent session that took an `@agent` thread, until one answers. */
  claim: Claim | null;
  reaction: Emoji | null;
  createdAt: string;
  activityAt: string;
  replies: Reply[];
  reactions: Reaction[];
  unread: boolean;
  seenAt: string | undefined;
  /** 1..n within `site`, the number `brisk plugin comments export <site>` prints. */
  num: number;
}

export interface Expanded {
  id: string;
  since: string | undefined;
  wasUnread: boolean;
}

export interface PanelState {
  open: boolean;
  scope: Scope;
  filter: Filter;
  expanded: Expanded | null;
}

export const parseScope = (raw: string | null): Scope => (raw === 'site' ? 'site' : 'page');
export const parseFilter = (raw: string | null): Filter =>
  (FILTERS as readonly (string | null)[]).includes(raw) ? (raw as Filter) : 'open';

type Where = { readonly site: string; readonly hostname: string; readonly pathname: string };
/** The apex (`home`) can't tell subdomain mode from path mode, so it counts as path mode. */
const onSubdomain = (top: Where) =>
  top.site !== 'home' &&
  top.hostname.startsWith(`${top.site}.`) &&
  !top.pathname.startsWith(`/s/${top.site}/`);
/** The path a page of `site` has at its own canonical URL. A top page on its
 *  site's subdomain frames other sites only through `/s/<site>/`. */
export function canonicalPath(pathname: string, site: string, top: Where): string {
  const prefix = `/s/${site}/`;
  return onSubdomain(top) && pathname.startsWith(prefix)
    ? pathname.slice(prefix.length - 1)
    : pathname;
}
/** A `#/…` or `#!/…` fragment is a client-side route, so it is part of the page; a plain `#anchor` is not. */
export const routeOf = (hash: string): string => (/^#!?\//.test(hash) ? hash : '');
/** Whether a comment shows on a page now at `at`. One saved before routes counted (no
 *  `route`) may carry only the path, so it shows on every query and route of that path. */
export const onPage = (
  t: { page: string; route?: string | undefined },
  at: { page: string; bare: string; path: string },
): boolean =>
  t.page === at.page || (t.route === undefined && (t.page === at.bare || t.page === at.path));
/** Where to navigate, from `top`, to a page of `site`: the inverse of canonicalPath. */
export const pageHref = (page: string, site: string, top: Where): string =>
  onSubdomain(top) && site !== top.site ? `/s/${site}${page}` : page;
/** The instance's apex, where the dashboard is: the top page's origin without its site's subdomain. */
export function apexHref(top: Where, origin: string): string {
  const url = new URL(origin);
  if (onSubdomain(top)) url.hostname = url.hostname.slice(top.site.length + 1);
  return `${url.origin}/`;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const claimOf = (v: unknown): Claim | null => {
  const c = v as Partial<Claim> | null | undefined;
  return typeof c?.agent === 'string' && typeof c.at === 'string'
    ? { agent: c.agent, at: c.at }
    : null;
};
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);
const statusOf = (d: StoredDoc): Status =>
  d.deleted ? 'deleted' : d.resolved ? 'resolved' : 'open';
const lower = (s: string) => s.trim().toLowerCase();

/** A reaction as stored. Writes check it is one emoji; reads keep it, since an
 *  older browser's check can refuse a newer emoji. */
const storedEmoji = (v: unknown): Emoji | null =>
  typeof v === 'string' && v && v.length <= 32 ? v : null;

function groupReactions(docs: readonly StoredDoc[], me: string): Reaction[] {
  const out: Reaction[] = [];
  for (const d of docs) {
    const emoji = storedEmoji(d.reaction);
    if (!emoji) continue;
    const person = { name: str(d.createdBy), email: str(d.createdByEmail) };
    const who = lower(person.email || person.name);
    let r = out.find((x) => x.emoji === emoji);
    if (!r) out.push((r = { emoji, by: [], mine: null }));
    if (!r.by.some((p) => lower(p.email || p.name) === who)) r.by.push(person);
    if (me && lower(person.email) === lower(me)) r.mine ??= d.id;
  }
  return out;
}

export function buildThreads(input: {
  site: string;
  docs: readonly StoredDoc[];
  seen: Readonly<Record<string, string>>;
  me: string;
}): Thread[] {
  const { site, docs, seen, me } = input;
  const children = new Map<string, StoredDoc[]>();
  for (const d of docs) {
    const parent = str(d.parentId);
    if (parent) children.set(parent, [...(children.get(parent) ?? []), d]);
  }
  const threads: Thread[] = docs
    .filter((d) => !str(d.parentId))
    .map((d) => {
      const kids = (children.get(d.id) ?? []).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
      const own = kids.filter((k) => !k.reaction);
      const reactionDocs = kids.filter((k) => k.reaction && !k.deleted);
      const reactionsOn = (target: string) =>
        groupReactions(
          reactionDocs.filter((k) => (str(k.reactTo) || d.id) === target),
          me,
        );
      const status = statusOf(d);
      return {
        id: d.id,
        site,
        page: str(d.page),
        route: typeof d.route === 'string' ? d.route : undefined,
        anchor: anchorOfRecord(d),
        label: str(d.label),
        textSnippet: str(d.textSnippet),
        status,
        statusBy:
          status === 'deleted' ? str(d.deletedBy) : status === 'resolved' ? str(d.resolvedBy) : '',
        author: str(d.createdBy),
        email: str(d.createdByEmail),
        text: str(d.text),
        mentions: strs(d.mentions),
        agent: str(d.agent),
        onBehalfOfName: str(d.onBehalfOfName),
        picture: str(d.createdByPicture),
        claim: claimOf(d.claim),
        reaction: storedEmoji(d.reaction),
        createdAt: d.createdAt,
        activityAt: own
          .filter((r) => !r.deleted)
          .reduce((at, r) => later(at, r.createdAt), d.createdAt),
        replies: own
          .filter((r) => !r.deleted)
          .map((r) => ({
            id: r.id,
            author: str(r.createdBy),
            email: str(r.createdByEmail),
            text: str(r.text),
            createdAt: r.createdAt,
            reactions: reactionsOn(r.id),
            mentions: strs(r.mentions),
            agent: str(r.agent),
            onBehalfOfName: str(r.onBehalfOfName),
            picture: str(r.createdByPicture),
          })),
        reactions: reactionsOn(d.id),
        unread: status !== 'deleted' && isUnread(d, own, me, seen[d.id]),
        seenAt: seen[d.id],
        num: 0,
      };
    });
  const byCreation = (a: Thread, b: Thread) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1;
  [...threads].sort(byCreation).forEach((t, i) => (t.num = i + 1));
  return threads;
}

const unreadInList = (t: Thread, expanded: Expanded | null) =>
  t.unread || (expanded?.id === t.id && expanded.wasUnread);

export const matches = (t: Thread, filter: Filter, expanded: Expanded | null): boolean =>
  filter === 'unread' ? t.status !== 'deleted' && unreadInList(t, expanded) : t.status === filter;

export const pinShown = (t: Thread, filter: Filter): boolean =>
  filter === 'unread' || filter === 'open' ? t.status === 'open' : t.status === filter;

export interface PageGroup {
  site: string;
  page: string;
  /** Where the page is on screen: 0 the top page, 1+ a frame, -1 not shown. */
  rank: number;
  threads: Thread[];
}

export interface PanelView {
  groups: PageGroup[];
  scopeCounts: Record<Scope, number>;
  filterCounts: Record<Filter, number>;
  hiddenUnread: { status: Status; count: number }[];
}

export type RankOf = (t: Pick<Thread, 'site' | 'page' | 'route'>) => number;

export function panelView(
  threads: readonly Thread[],
  state: Pick<PanelState, 'scope' | 'filter' | 'expanded'>,
  rankOf: RankOf,
): PanelView {
  const { scope, filter, expanded } = state;
  const inScope = (t: Thread, s: Scope) => s === 'site' || rankOf(t) >= 0;
  const count = (pred: (t: Thread) => boolean) => threads.filter(pred).length;
  const shown = threads
    .filter((t) => inScope(t, scope) && matches(t, filter, expanded))
    .sort(
      (a, b) =>
        Number(unreadInList(b, expanded)) - Number(unreadInList(a, expanded)) ||
        Date.parse(b.activityAt) - Date.parse(a.activityAt),
    );
  const byPage = new Map<string, PageGroup>();
  for (const t of shown) {
    const rank = rankOf(t);
    // By rank, so a bare-path comment and a ?query one on the same shown page share a group.
    const key = rank >= 0 ? `rank:${rank}` : `${t.site}\n${t.page}`;
    const group = byPage.get(key) ?? { site: t.site, page: t.page, rank, threads: [] };
    group.threads.push(t);
    byPage.set(key, group);
  }
  const order = (g: PageGroup) => (g.rank < 0 ? Number.MAX_SAFE_INTEGER : g.rank);
  const groups = [...byPage.values()].sort((a, b) => order(a) - order(b));
  return {
    groups,
    scopeCounts: {
      page: count((t) => inScope(t, 'page') && matches(t, filter, expanded)),
      site: count((t) => matches(t, filter, expanded)),
    },
    filterCounts: Object.fromEntries(
      FILTERS.map((f) => [f, count((t) => inScope(t, scope) && matches(t, f, expanded))]),
    ) as Record<Filter, number>,
    hiddenUnread:
      filter === 'unread'
        ? []
        : (['open', 'resolved'] as const)
            .filter((s) => s !== filter)
            .map((status) => ({
              status,
              count: count(
                (t) => inScope(t, scope) && t.status === status && unreadInList(t, expanded),
              ),
            }))
            .filter((h) => h.count > 0),
  };
}

export const isNewReply = (r: Reply, since: string | undefined, me: string): boolean =>
  !!since &&
  r.email.trim().toLowerCase() !== me.trim().toLowerCase() &&
  Date.parse(r.createdAt) > Date.parse(since);

export const newReplyCount = (t: Thread, me: string): number =>
  t.unread ? t.replies.filter((r) => isNewReply(r, t.seenAt, me)).length : 0;

const names = (by: readonly Person[]) => by.map((p) => p.name || p.email).join(', ');

export const reactionsText = (rs: readonly Reaction[]): string =>
  rs.map((r) => `${r.emoji} ×${r.by.length} (${names(r.by)})`).join(', ');

const byLine = (e: { author: string; onBehalfOfName: string }) =>
  e.onBehalfOfName ? `${e.author} via ${e.onBehalfOfName}` : e.author;

export function threadMarkdown(t: Thread): string {
  const lines = [
    `## #${t.num} [${t.id}] (${t.status}) ${t.reaction ? `${t.reaction} reaction` : t.text}`,
    `- page: \`${t.page}\``,
    ...anchorLines(t.anchor),
  ];
  if (t.textSnippet) lines.push(`- text: "${t.textSnippet}"`);
  lines.push(`- by: ${byLine(t)}`);
  if (t.reactions.length) lines.push(`- reactions: ${reactionsText(t.reactions)}`);
  for (const r of t.replies) {
    lines.push(`- reply (${byLine(r)}): ${r.text}`);
    if (r.reactions.length) lines.push(`  - reactions: ${reactionsText(r.reactions)}`);
  }
  return lines.join('\n');
}
