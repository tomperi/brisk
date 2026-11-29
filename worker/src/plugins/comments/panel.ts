import type { Point, Quote } from './anchor';
import { icon, type IconName } from './icons';
import { agentStatus, type MentionItem, type PickOption } from './mention-ui';
import { agentLogo } from './logos';
import { agentOf, ANY_AGENT, mentionRuns, type AgentId } from './mentions';
import {
  isNewReply,
  newReplyCount,
  REACTIONS,
  type Filter,
  type PageGroup,
  type Reaction,
  type PanelState,
  type PanelView,
  type Scope,
  type Thread,
} from './threads';

export const escapeHtml = (s: string) =>
  (s || '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );

const ellipsis = (s: string, n: number) => {
  const cs = [...s];
  return cs.length > n ? `${cs.slice(0, n).join('').trimEnd()}…` : s;
};

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
export function timeAgo(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 2 * 86400) return 'Yesterday';
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  const d = new Date(t);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

const fullDate = (t: number) =>
  new Date(t).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });

export function timeHtml(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  return `<time class="tm" datetime="${escapeHtml(iso)}" title="${escapeHtml(fullDate(t))}">${timeAgo(iso)}</time>`;
}

function initials(name: string): string {
  const words = name
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  const letters = words.length > 1 ? words[0]![0]! + words[1]![0]! : (words[0] ?? '?')[0]!;
  return letters.toUpperCase();
}

const HUES = [262, 292, 330, 25, 55, 150, 185, 220];
function hueOf(key: string): number {
  let h = 0;
  for (const ch of key.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

/** Initials on a hashed hue, with the sign-in picture over them when there is
 *  one; a picture that fails to load is removed, and the initials show. */
const avatar = (name: string, key: string, draft = false, picture = '') =>
  `<span class="av${draft ? ' draft' : ''}" style="--h:${hueOf(key || name)}" aria-hidden="true">${escapeHtml(initials(name))}${
    /^https:\/\//.test(picture)
      ? `<img src="${escapeHtml(picture)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
      : ''
  }</span>`;
/** An agent's own logo, or the generic agent mark for `@agent`. */
const agentAvatar = (id: string) =>
  `<span class="av agent" aria-hidden="true">${agentOf(id) ? agentLogo(id as AgentId) : icon('agent')}</span>`;

interface Author {
  author: string;
  email: string;
  agent: string;
  onBehalfOfName: string;
  picture?: string;
}
const authorAvatar = (a: Author, draft = false) =>
  agentOf(a.agent)
    ? agentAvatar(a.agent)
    : avatar(a.author || a.email, a.email, draft, a.picture ?? '');

function authorName(a: Author): string {
  const name = a.author || a.email;
  const agent = agentOf(a.agent);
  if (!agent) return `<span class="nm" title="${escapeHtml(a.email)}">${escapeHtml(name)}</span>`;
  const via = a.onBehalfOfName;
  const title = via ? `${agent.tool}, run by ${via}` : agent.tool;
  return `<span class="nm" title="${escapeHtml(title)}">${escapeHtml(name || agent.name)}</span>${via ? `<span class="via">via ${escapeHtml(via)}</span>` : ''}`;
}

/** Comment text with each stored mention as a chip; the viewer's own is louder. */
export function textHtml(text: string, mentions: readonly string[], me: string): string {
  if (!mentions.length) return escapeHtml(text);
  const self = me.trim().toLowerCase();
  return mentionRuns(text, mentions)
    .map((r) => {
      if (!r.mention) return escapeHtml(r.text);
      const cls = r.mention === self ? 'mn me' : 'mn';
      const title =
        r.mention === ANY_AGENT ? 'Any coding agent' : (agentOf(r.mention)?.tool ?? r.mention);
      return `<span class="${cls}" title="${escapeHtml(title)}">${escapeHtml(r.text)}</span>`;
    })
    .join('');
}

export const quoteHtml = (q: Quote, lost: boolean, max: number) =>
  `<p class="q"><span>“${escapeHtml(ellipsis(q.exact, max))}”</span>${lost ? '<span class="lost"> · no longer on the page</span>' : ''}</p>`;

function spotWords(p: Point): string {
  const x = p.x < 0.34 ? 'left' : p.x > 0.66 ? 'right' : '';
  const y = p.y < 0.34 ? 'top' : p.y > 0.66 ? 'bottom' : '';
  return [y, x].filter(Boolean).join(' ') || 'center';
}

const TAG_WORDS: Record<string, string> = {
  div: 'Section',
  section: 'Section',
  p: 'Paragraph',
  a: 'Link',
  button: 'Button',
  img: 'Image',
  svg: 'Image',
  figure: 'Figure',
  input: 'Field',
  textarea: 'Field',
  select: 'Menu',
  ul: 'List',
  ol: 'List',
  li: 'List item',
  table: 'Table',
  tr: 'Table row',
  td: 'Table cell',
  th: 'Table cell',
  nav: 'Navigation',
  header: 'Header',
  footer: 'Footer',
  form: 'Form',
  article: 'Article',
  aside: 'Sidebar',
  main: 'Main content',
  span: 'Text',
  pre: 'Code block',
  blockquote: 'Quote',
  video: 'Video',
  details: 'Details',
  h1: 'Heading',
  h2: 'Heading',
  h3: 'Heading',
  h4: 'Heading',
  h5: 'Heading',
  h6: 'Heading',
};
const TAG_TOKEN = /^([a-z][a-z0-9]*)(?:#([\w-]+))?((?:\.[\w-]+)*)$/;

function tagInWords(token: string): string | null {
  const compact = token.replace(/\s*>\s*/g, '>');
  if (/\s/.test(compact)) return null;
  const last = compact
    .split('>')
    .pop()!
    .replace(/:nth-of-type\(\d+\)/g, '');
  const m = TAG_TOKEN.exec(last.startsWith('#') ? `div${last}` : last);
  const word = m && TAG_WORDS[m[1]!];
  if (!m || !word) return null;
  const ident = (m[2] || m[3]?.split('.').find(Boolean) || '').replace(/[-_]+/g, ' ');
  return ident ? `${word} “${ident}”` : word;
}

export function spotName(candidates: readonly (string | null | undefined)[]): string {
  for (const c of candidates) {
    const line = (c ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
    const name = line.replace(/\s+/g, ' ').trim();
    if (name) return ellipsis(tagInWords(name) ?? name, 40);
  }
  return '';
}

function spotLine(t: Thread, lost: boolean): string {
  const a = t.anchor;
  if (a.kind === 'page') return `<p class="spot">${icon('page')}<span>Whole page</span></p>`;
  if (lost)
    return `<p class="spot">${icon('target')}<span>Element is no longer on the page</span></p>`;
  const name = spotName([t.label, t.textSnippet, a.selector]);
  const where = a.point ? ` · ${spotWords(a.point)}` : '';
  return `<p class="spot">${icon('target')}<span>${escapeHtml(name)}${where}</span></p>`;
}

const anchorHtml = (t: Thread, lost: boolean, open: boolean) =>
  t.anchor.kind === 'text' ? quoteHtml(t.anchor.quote, lost, open ? 280 : 90) : spotLine(t, lost);

const btn = (act: string, label: string, opts: { icon?: IconName; cls?: string } = {}) =>
  `<button class="btn sm ${opts.cls ?? ''}" data-act="${act}">${opts.icon ? icon(opts.icon) : ''}${label}</button>`;
const ib = (act: string, label: string, name: IconName) =>
  `<button class="ib" data-act="${act}" aria-label="${label}" data-tip="${label}">${icon(name)}</button>`;

export const emojiRowHtml = () =>
  REACTIONS.map(
    (e) =>
      `<button class="emo" data-act="emoji" data-v="${e}" aria-label="React with ${e}">${e}</button>`,
  ).join('');

export const quickBarHtml = (step: 'actions' | 'emoji') =>
  step === 'emoji'
    ? emojiRowHtml()
    : `${ib('sel-comment', 'Add comment', 'comment')}${ib('sel-react', 'Add reaction', 'smile')}`;

const sameEmail = (a: string, b: string) =>
  !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

function reactionsHtml(rs: readonly Reaction[], to: string, o: ThreadOpts, live: boolean): string {
  const chips = rs.map((r) => {
    const names = r.by
      .map((p) => (sameEmail(p.email, o.me) ? 'You' : p.name || p.email))
      .join(', ');
    const act = live
      ? ` data-act="react" data-v="${r.emoji}" data-to="${escapeHtml(to)}" aria-pressed="${!!r.mine}"`
      : ' disabled';
    return `<button class="rc${r.mine ? ' on' : ''}"${act} data-tip="${escapeHtml(names)}" aria-label="${escapeHtml(`${r.emoji} ${r.by.length}: ${names}`)}"><span class="e">${r.emoji}</span>${r.by.length}</button>`;
  });
  const add =
    live && o.open
      ? `<button class="ib add-rx" data-act="react-menu" data-to="${escapeHtml(to)}" aria-label="Add reaction" data-tip="Add reaction">${icon('smile')}</button>`
      : '';
  return chips.length || add ? `<div class="rxs">${chips.join('')}${add}</div>` : '';
}

export interface ThreadOpts {
  open: boolean;
  armed: boolean;
  since: string | undefined;
  lost: boolean;
  me: string;
  surface: 'panel' | 'pop';
  elsewhere: string;
  /** The thread's site when it is not the top page's, else ''. Numbers are per site. */
  site: string;
  /** The agents whose sessions listen on the thread's site (`isListening`). */
  listening?: ReadonlySet<string>;
}

const bodyText = (e: { text: string; mentions: string[] }, o: ThreadOpts) =>
  textHtml(e.text, e.mentions, o.me);

function quickTools(t: Thread): string {
  if (t.kind === 'draft') return `<div class="tools">${ib('publish', 'Publish', 'publish')}</div>`;
  if (t.status === 'deleted') return '';
  const status =
    t.status === 'resolved' ? ib('reopen', 'Reopen', 'reopen') : ib('resolve', 'Resolve', 'check');
  const read = t.unread ? ib('read', 'Mark read', 'read') : ib('unread', 'Mark unread', 'unread');
  return `<div class="tools">${status}${read}</div>`;
}

function statusTag(t: Thread): string {
  if (t.kind === 'draft') return '<span class="tag">Draft</span>';
  if (t.status === 'resolved') return '<span class="tag st">Resolved</span>';
  if (t.status === 'deleted') return '<span class="tag st">Deleted</span>';
  return '';
}

function collapsedMeta(t: Thread, o: ThreadOpts): string {
  if (t.kind === 'draft') {
    const where = o.elsewhere
      ? `On ${escapeHtml(o.elsewhere)}, not published`
      : 'Only in your browser, not published';
    return `<div class="meta"><span>${where}</span>${btn('publish', 'Publish', { cls: 'pri' })}</div>`;
  }
  const me = o.me;
  const parts: string[] = [];
  const n = t.replies.length;
  if (n) parts.push(`${icon('reply')}<span>${n} ${n === 1 ? 'reply' : 'replies'}</span>`);
  const fresh = newReplyCount(t, me);
  if (fresh) parts.push(`<span class="fresh">${fresh} new</span>`);
  if (t.statusBy)
    parts.push(
      `<span>${t.status === 'deleted' ? 'Deleted' : 'Resolved'} by ${escapeHtml(t.statusBy)}</span>`,
    );
  return parts.length
    ? `<p class="meta">${parts.join('<span aria-hidden="true">·</span>')}</p>`
    : '';
}

const reactable = (t: Thread) => t.kind === 'published' && t.status !== 'deleted';

function repliesHtml(t: Thread, o: ThreadOpts): string {
  return t.replies
    .map(
      (r) =>
        `<div class="rp"><div class="row">${authorAvatar(r)}${authorName(r)}${timeHtml(r.createdAt)}${isNewReply(r, o.since, o.me) ? '<span class="new">New</span>' : ''}</div><p class="tx">${bodyText(r, o)}</p>${reactionsHtml(r.reactions, r.id, o, reactable(t))}</div>`,
    )
    .join('');
}

function openFooter(t: Thread, o: ThreadOpts): string {
  if (o.armed) {
    const ask =
      t.kind === 'draft'
        ? 'Discard this draft? It was never published.'
        : 'Delete this thread for everyone?';
    return `<div class="confirm" role="alert"><span>${ask}</span>${btn('disarm', 'Cancel', { cls: 'ghost' })}${btn('confirm-delete', t.kind === 'draft' ? 'Discard' : 'Delete', { cls: 'danger' })}</div>`;
  }
  if (t.kind === 'draft')
    return `<div class="acts">${btn('publish', 'Publish', { cls: 'pri', icon: 'publish' })}${btn('save-draft', 'Save')}${btn('delete', 'Discard', { cls: 'ghost push', icon: 'trash' })}</div>`;
  if (t.status === 'deleted') return '';
  const said = agentStatus(t, o.listening ?? new Set());
  const agent = said
    ? `<p class="agent-st ${said.tone}" role="status">${icon('agent')}<span>${escapeHtml(said.text)}</span></p>`
    : '';
  const reply = `<div class="inp"><textarea rows="1" placeholder="Reply…" aria-label="Reply" data-reply="${escapeHtml(t.id)}" data-keep="reply:${escapeHtml(t.id)}"></textarea><button class="send" data-act="reply" aria-label="Send reply" title="Send (⌘↵)" disabled>${icon('send')}</button></div>`;
  const status =
    t.status === 'resolved'
      ? btn('reopen', 'Reopen', { icon: 'reopen' })
      : btn('resolve', 'Resolve', { icon: 'check' });
  return `${agent}${reply}<div class="acts">${status}${btn('unread', 'Mark unread', { cls: 'ghost', icon: 'unread' })}${btn('delete', 'Delete', { cls: 'ghost push', icon: 'trash' })}</div>`;
}

export function threadHtml(t: Thread, o: ThreadOpts): string {
  const id = escapeHtml(t.id);
  const cls = [
    'th',
    t.unread ? '' : 'read',
    o.open ? 'open' : '',
    t.kind === 'draft' ? 'draft' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const toggle = o.surface === 'pop' ? '' : o.open ? ' data-act="collapse" title="Collapse"' : '';
  const rowAttrs =
    o.surface === 'panel' && !o.open
      ? ` data-act="expand" tabindex="0" role="button" aria-expanded="false" aria-label="${escapeHtml(`${t.unread ? 'Unread. ' : ''}${t.author}${t.reaction ? ` reacted ${t.reaction}` : `: ${ellipsis(t.text, 80)}`}`)}"`
      : '';
  const head = `<div class="row"${toggle}>${authorAvatar(t, t.kind === 'draft')}${authorName(t)}${statusTag(t)}${timeHtml(t.createdAt)}<span class="num">${o.site ? `${escapeHtml(o.site)} ` : ''}#${t.num}</span>${t.unread ? '<span class="dot" role="img" aria-label="Unread"></span>' : ''}</div>`;
  const said = t.reaction
    ? `<div class="rxq"><span class="rxe" role="img" aria-label="Reacted ${t.reaction}">${t.reaction}</span>${anchorHtml(t, o.lost, o.open)}</div>`
    : anchorHtml(t, o.lost, o.open) +
      (t.kind === 'draft' && o.open
        ? `<div class="field"><textarea data-draft="${id}" data-keep="draft:${id}" aria-label="Edit draft"></textarea></div>`
        : `<p class="tx">${bodyText(t, o)}</p>`);
  const body = `<div class="bd">${said}${reactionsHtml(t.reactions, t.id, o, reactable(t))}${o.open ? '' : collapsedMeta(t, o)}</div>`;
  const tools = o.surface === 'panel' && !o.open ? quickTools(t) : '';
  const open = o.open ? `${repliesHtml(t, o)}${openFooter(t, o)}` : '';
  return `<article class="${cls}" data-id="${id}"${rowAttrs}>${tools}${head}${body}${open}</article>`;
}

const FILTER_LABEL: Record<Filter, string> = {
  unread: 'Unread',
  open: 'Open',
  resolved: 'Resolved',
  deleted: 'Deleted',
};

function emptyHtml(filter: Filter, scope: Scope): string {
  const where = scope === 'page' ? 'on this page' : 'on this site';
  const [title, body, name]: [string, string, IconName] =
    filter === 'unread'
      ? ["You're all caught up", `No unread threads ${where}.`, 'check']
      : filter === 'open'
        ? ['No open comments', 'Select text or click anything on the page to leave one.', 'comment']
        : [`No ${filter} comments`, `Nothing ${filter} ${where} yet.`, 'comment'];
  return `<div class="empty"><div class="ring">${icon(name)}</div><strong>${title}</strong>${body}</div>`;
}

const hiddenUnreadHtml = (hidden: PanelView['hiddenUnread']) =>
  hidden
    .map(
      (h) =>
        `<button class="hidden-unread" data-act="filter" data-v="${h.status}"><span class="dot" aria-hidden="true"></span><span>${h.count} unread in ${FILTER_LABEL[h.status]}</span>${icon('arrow')}</button>`,
    )
    .join('');

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The ⋯ menu's header line. Drafts carry status `open` but are not on the server yet. */
export function menuHead(site: string, threads: readonly Thread[]): string {
  const posted = threads.filter((t) => t.kind === 'published');
  const open = posted.filter((t) => t.status === 'open').length;
  const unread = posted.filter((t) => t.unread).length;
  return `${site} · ${open} open · ${unread} unread · ${plural(threads.length - posted.length, 'draft')}`;
}

function footerHtml(drafts: number): string {
  const copyAll = `<button class="btn sm ghost" data-act="copy-all" title="Copy every comment as Markdown for an agent">${icon('copy')}Copy all</button>`;
  if (!drafts) return `<div class="ft">${copyAll}</div>`;
  return `<div class="ft">${copyAll}<span class="ft-n">${plural(drafts, 'draft')}</span>${btn('copy-drafts', 'Copy', { cls: 'ghost' })}${btn('publish-all', 'Publish all', { cls: 'pri', icon: 'publish' })}</div>`;
}

const pageName = (page: string) => {
  const hash = page.indexOf('#');
  const base = hash < 0 ? page : page.slice(0, hash);
  const route = hash < 0 ? '' : page.slice(hash);
  const path = base.split('?')[0]!;
  return (path.endsWith('/') ? base : base.slice(path.lastIndexOf('/') + 1)) + route;
};

function groupHead(g: PageGroup, site: string): string {
  const where = g.site === site ? '' : `${g.site} · `;
  const label = (text: string) =>
    `<div class="grp">${icon('page')}<span>${escapeHtml(text)}</span></div>`;
  if (g.rank === 0) return label('This page');
  if (g.rank > 0) return label(where + pageName(g.page));
  if (!g.page) return label('No page');
  return `<button class="grp" data-act="goto-page" data-v="${escapeHtml(g.page)}" data-site="${escapeHtml(g.site)}" title="Go to ${escapeHtml(g.page)}">${icon('page')}<span>${escapeHtml(where + g.page)}</span>${icon('arrow')}</button>`;
}

export const ANY_AGENT_PICK_NOTE = 'The first agent session listening on this site takes it';
export const agentPickNote = (tool: string) =>
  `Replies here while a teammate's ${tool} session listens`;

/** The @ picker's rows. `index` is the highlighted one. */
export const pickerHtml = (options: readonly PickOption[], index: number) =>
  options
    .map((o, i) => {
      const agent = o.kind === 'agent' ? agentOf(o.id) : undefined;
      const [av, name, sub] =
        o.kind === 'agent'
          ? [
              agentAvatar(o.id),
              agent ? agent.name : 'Any agent',
              agent ? agentPickNote(agent.tool) : ANY_AGENT_PICK_NOTE,
            ]
          : [
              avatar(o.person.name || o.person.email, o.person.email, false, o.person.picture),
              o.person.name || o.person.email,
              o.person.email,
            ];
      return `<div class="po${i === index ? ' on' : ''}${o.kind === 'agent' ? ' agent' : ''}" role="option" id="mp-${i}" aria-selected="${i === index}" data-act="pick-mention" data-v="${i}">${av}<span class="pn"><b>${escapeHtml(name)}</b><small>${escapeHtml(sub)}</small></span></div>`;
    })
    .join('');

/** The Mentions tab: comments that tag the viewer, on every site. `null` while
 *  the first fetch is in flight. */
export function mentionsHtml(items: readonly MentionItem[] | null, site: string): string {
  if (!items) return '<div class="empty">Loading mentions…</div>';
  if (!items.length)
    return `<div class="empty"><div class="ring">${icon('at')}</div><strong>No mentions yet</strong>When a teammate writes @ and your name in a comment, it shows up here.</div>`;
  return items
    .map((m) => {
      const where = m.site === site ? m.page || '/' : `${m.site}${m.page || '/'}`;
      const label = `${m.unread ? 'Unread. ' : ''}${m.author} on ${where}: ${ellipsis(m.text, 80)}`;
      return `<article class="th mr${m.unread ? '' : ' read'}" data-act="open-mention" data-v="${escapeHtml(m.threadId)}" data-site="${escapeHtml(m.site)}" tabindex="0" role="button" aria-label="${escapeHtml(label)}"><div class="row">${agentOf(m.email) ? agentAvatar(m.email) : avatar(m.author || m.email, m.email, false, m.picture)}<span class="nm" title="${escapeHtml(m.email)}">${escapeHtml(m.author || m.email)}</span>${m.site === site ? '' : `<span class="site" title="${escapeHtml(m.site)}">${escapeHtml(m.site)}</span>`}${timeHtml(m.createdAt)}${m.unread ? '<span class="dot push" role="img" aria-label="Unread"></span>' : ''}</div><div class="bd"><p class="tx">${escapeHtml(m.text)}</p><p class="meta">${icon('page')}<span>${escapeHtml(m.page || '/')}</span></p></div></article>`;
    })
    .join('');
}

export interface MentionsTab {
  on: boolean;
  unread: number;
  items: readonly MentionItem[] | null;
}

export function panelHtml(
  view: PanelView,
  state: PanelState,
  ctx: {
    site: string;
    picking: boolean;
    drafts: number;
    thread: (t: Thread) => ThreadOpts;
    mentions?: MentionsTab | null;
  },
): string {
  const m = ctx.mentions;
  const tab = (s: Scope, label: string) => {
    const on = !m?.on && state.scope === s;
    return `<button class="tab${on ? ' on' : ''}" role="tab" aria-selected="${on}" data-act="scope" data-v="${s}">${label} <span class="n">${view.scopeCounts[s]}</span></button>`;
  };
  const mentionsTab = m
    ? `<button class="tab${m.on ? ' on' : ''}" role="tab" aria-selected="${m.on}" data-act="mentions-tab">Mentions <span class="n${m.unread ? ' hot' : ''}">${m.unread}</span></button>`
    : '';
  const chip = (f: Filter) =>
    `<button class="chip${state.filter === f ? ' on' : ''}" aria-pressed="${state.filter === f}" data-act="filter" data-v="${f}">${FILTER_LABEL[f]} <span class="n">${view.filterCounts[f]}</span></button>`;
  const archived: Filter = state.filter === 'deleted' ? 'deleted' : 'resolved';
  const statOn = state.filter === 'resolved' || state.filter === 'deleted';
  const drafts = view.drafts.length
    ? `<div class="grp">${icon('comment')}<span>Your drafts</span><span class="n">${view.drafts.length}</span></div>${view.drafts.map((t) => threadHtml(t, ctx.thread(t))).join('')}`
    : '';
  const headed = state.scope === 'site' || view.groups.length > 1;
  const list = view.groups.length
    ? view.groups
        .map((g) => {
          const head = headed
            ? groupHead(g, ctx.site)
            : drafts
              ? `<div class="grp"><span>${FILTER_LABEL[state.filter]}</span></div>`
              : '';
          return head + g.threads.map((t) => threadHtml(t, ctx.thread(t))).join('');
        })
        .join('')
    : emptyHtml(state.filter, state.scope);
  const hidden = hiddenUnreadHtml(view.hiddenUnread);
  return `<header class="hd"><h2>Comments</h2><span class="site" title="${escapeHtml(ctx.site)}">${escapeHtml(ctx.site)}</span>${ib('more-menu', 'More', 'more')}${ib('close', 'Close', 'x')}</header>
<div class="act">${
    ctx.picking
      ? `<button class="btn" data-act="pick">Cancel</button><span class="hint">Click the page to place it · Esc</span>`
      : `<button class="btn pri" data-act="pick">${icon('plus')}Comment</button><button class="btn" data-act="page-comment">${icon('page')}On this page</button>`
  }</div>
<div class="tabs" role="tablist">${tab('page', 'This page')}${tab('site', 'All pages')}${mentionsTab}</div>
${
  m?.on
    ? `<div class="list">${mentionsHtml(m.items, ctx.site)}</div>`
    : `<div class="flt">${chip('unread')}${chip('open')}<button class="stat${statOn ? ' on' : ''}" data-act="status-menu" aria-haspopup="menu">${FILTER_LABEL[archived]} ${view.filterCounts[archived]}${icon('chev')}</button></div>
<div class="list">${drafts}${list}${hidden}</div>
${footerHtml(ctx.drafts)}`
}`;
}

export type MenuItem =
  | 'sep'
  | {
      act: string;
      label: string;
      icon?: IconName;
      k?: string;
      v?: string;
      on?: boolean;
      armed?: boolean;
    };

export const menuHtml = (items: readonly MenuItem[], head?: string) =>
  (head ? `<div class="mhead">${escapeHtml(head)}</div>` : '') +
  items
    .map((m) =>
      m === 'sep'
        ? '<div class="msep"></div>'
        : `<button class="mi${m.on ? ' on' : ''}${m.armed ? ' armed' : ''}" role="menuitem" data-act="${m.act}"${m.v ? ` data-v="${escapeHtml(m.v)}"` : ''}>${m.icon ? icon(m.icon) : ''}<span>${escapeHtml(m.label)}</span>${m.k ? `<span class="k">${escapeHtml(m.k)}</span>` : ''}</button>`,
    )
    .join('');
