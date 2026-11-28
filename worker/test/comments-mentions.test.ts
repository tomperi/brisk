import { describe, expect, it } from 'vitest';
import {
  claudeListening,
  claudeStatus,
  insertMention,
  mentionHref,
  mentionQuery,
  NOT_LISTENING,
  parseMentionItems,
  pickOptions,
  staleIn,
  tagsClaude,
  takeDeepLink,
  unreadMentionCount,
  type MentionItem,
} from '../src/plugins/comments/mention-ui';
import {
  awaitingClaude,
  followedByClaude,
  handleFor,
  handleMap,
  LISTENING_MS,
  mentionRuns,
  mentionTokens,
  resolveMentions,
} from '../src/plugins/comments/mentions';
import {
  mentionsHtml,
  panelHtml,
  pickerHtml,
  textHtml,
  threadHtml,
  type ThreadOpts,
} from '../src/plugins/comments/panel';
import { buildThreads, panelView, type StoredDoc } from '../src/plugins/comments/threads';

const ME = 'tom@example.com';
const PEOPLE = [
  { email: 'ana@example.com', name: 'Ana Lima' },
  { email: 'bo@example.com', name: 'Bo Chen' },
  { email: 'bo@other.org', name: 'Bo Other' },
  { email: ME, name: 'Tom Peri' },
];
const at = (minute: number) => new Date(Date.UTC(2026, 10, 4, 9, minute)).toISOString();
const doc = (id: string, minute: number, extra: Record<string, unknown> = {}) =>
  ({
    id,
    createdAt: at(minute),
    createdBy: 'ana',
    createdByEmail: 'ana@example.com',
    text: `text ${id}`,
    page: '/',
    ...extra,
  }) as StoredDoc;
const claudeReply = (id: string, minute: number, parentId = 'a') =>
  doc(id, minute, {
    parentId,
    agent: 'claude',
    createdBy: 'Claude',
    createdByEmail: 'claude',
    onBehalfOf: 'bo@example.com',
    onBehalfOfName: 'Bo Chen',
    text: 'Fixed it.',
  });
const threadOf = (docs: StoredDoc[]) => buildThreads({ drafts: [], docs, seen: {}, me: ME })[0]!;
const opts: ThreadOpts = {
  open: true,
  armed: false,
  since: undefined,
  lost: false,
  me: ME,
  surface: 'panel',
  elsewhere: '',
  people: PEOPLE,
  listening: false,
};
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('mention tokens and handles', () => {
  it('reads @handles but never the domain half of a plain email', () => {
    expect(mentionTokens('ping tom@x.com and @Ana. Also @bo@other.org')).toEqual([
      'ana',
      'bo@other.org',
    ]);
  });

  it('keeps a local part only when one person has it, and reserves claude', () => {
    const map = handleMap([...PEOPLE, { email: 'claude@example.com', name: 'Claude Person' }]);
    expect(map.get('ana')).toBe('ana@example.com');
    expect(map.has('bo')).toBe(false);
    expect(map.get('claude')).toBe('claude');
    expect(handleFor('ana@example.com', PEOPLE)).toBe('ana');
    expect(handleFor('bo@other.org', PEOPLE)).toBe('bo@other.org');
  });

  it('resolves each person once, in order, and leaves unknown handles alone', () => {
    expect(resolveMentions('@ana @media @claude @ana', PEOPLE)).toEqual([
      'ana@example.com',
      'claude',
    ]);
  });

  it('highlights only the handles the server stored as mentions', () => {
    const runs = mentionRuns('hi @ana and @bo@example.com', ['ana@example.com'], PEOPLE);
    expect(runs).toEqual([
      { text: 'hi ', mention: null },
      { text: '@ana', mention: 'ana@example.com' },
      { text: ' and @bo@example.com', mention: null },
    ]);
  });
});

describe('awaitingClaude and followedByClaude', () => {
  const top = { createdAt: at(0), mentions: ['claude'] };

  it('waits while a person spoke last after the tag, ignoring reactions and deleted posts', () => {
    expect(awaitingClaude(top, [])).toBe(true);
    expect(awaitingClaude(top, [{ createdAt: at(1), agent: 'claude' }])).toBe(false);
    expect(
      awaitingClaude(top, [
        { createdAt: at(1), agent: 'claude' },
        { createdAt: at(2), reaction: '👍' },
        { createdAt: at(3), deleted: true },
      ]),
    ).toBe(false);
    expect(awaitingClaude(top, [{ createdAt: at(1), agent: 'claude' }, { createdAt: at(2) }])).toBe(
      true,
    );
  });

  it('follows a thread only when a live post tagged claude', () => {
    expect(awaitingClaude({ createdAt: at(0) }, [])).toBe(false);
    expect(
      followedByClaude({ createdAt: at(0) }, [{ createdAt: at(1), mentions: ['claude'] }]),
    ).toBe(true);
    expect(followedByClaude({ ...top, deleted: true }, [])).toBe(false);
  });
});

describe('mentionQuery', () => {
  it('finds the @query that ends at the caret', () => {
    expect(mentionQuery('hey @An', 7)).toEqual({ start: 4, query: 'an' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('(@bo@oth', 8)).toEqual({ start: 1, query: 'bo@oth' });
  });

  it('stays closed inside an email, after a space, or away from the caret', () => {
    expect(mentionQuery('tom@ex', 6)).toBeNull();
    expect(mentionQuery('@ana ', 5)).toBeNull();
    expect(mentionQuery('@ana and more', 13)).toBeNull();
  });
});

describe('pickOptions', () => {
  it('puts Claude first when it matches, then name and email prefixes, never me', () => {
    const empty = pickOptions('', PEOPLE, ME);
    expect(empty[0]).toEqual({ kind: 'claude' });
    expect(empty.map((o) => (o.kind === 'claude' ? 'claude' : o.person.email))).not.toContain(ME);
    expect(pickOptions('cl', PEOPLE, ME)).toEqual([{ kind: 'claude' }]);
  });

  it('ranks a name or email prefix above a later-word match', () => {
    const people = [
      { email: 'zed@example.com', name: 'Zed Chen' },
      { email: 'chen@example.com', name: 'Chen Wu' },
    ];
    expect(
      pickOptions('chen', people, ME).map((o) => o.kind === 'person' && o.person.email),
    ).toEqual(['chen@example.com', 'zed@example.com']);
    expect(pickOptions('nobody', PEOPLE, ME)).toEqual([]);
    expect(pickOptions('', PEOPLE, ME, 2)).toHaveLength(2);
  });
});

describe('insertMention', () => {
  it('replaces the query with the handle and one space', () => {
    expect(insertMention('hi @an', 3, 6, 'ana')).toEqual({ text: 'hi @ana ', caret: 8 });
  });

  it('replaces the rest of a handle the caret sits in, and reuses a space after it', () => {
    expect(insertMention('hi @anx there', 3, 5, 'ana')).toEqual({
      text: 'hi @ana there',
      caret: 8,
    });
  });
});

describe('Claude listening state', () => {
  const now = Date.parse(at(10));

  it('counts a fresh heartbeat as listening and says when it goes stale', () => {
    const beat = { at: new Date(now - 1000).toISOString() };
    expect(claudeListening(beat, now)).toBe(true);
    expect(staleIn(beat, now)).toBe(LISTENING_MS - 1000);
    const old = { at: new Date(now - LISTENING_MS).toISOString() };
    expect(claudeListening(old, now)).toBe(false);
    expect(staleIn(old, now)).toBeNull();
    expect(claudeListening(undefined, now)).toBe(false);
    expect(staleIn({ at: 42 }, now)).toBeNull();
  });

  it('picks the status line from who spoke last and whether Claude listens', () => {
    const asked = threadOf([doc('a', 0, { mentions: ['claude'] })]);
    expect(claudeStatus(asked, true)?.tone).toBe('working');
    expect(claudeStatus(asked, false)).toEqual({ tone: 'waiting', text: NOT_LISTENING });
    const answered = threadOf([doc('a', 0, { mentions: ['claude'] }), claudeReply('r', 1)]);
    expect(claudeStatus(answered, true)?.tone).toBe('following');
    expect(claudeStatus(answered, false)).toBeNull();
    expect(claudeStatus(threadOf([doc('a', 0)]), true)).toBeNull();
    const resolved = threadOf([doc('a', 0, { mentions: ['claude'], resolved: true })]);
    expect(claudeStatus(resolved, true)).toBeNull();
  });

  it('tells when a draft tags Claude', () => {
    expect(tagsClaude('please @Claude look', PEOPLE)).toBe(true);
    expect(tagsClaude('email claude@example.com', PEOPLE)).toBe(false);
  });
});

describe('mention inbox', () => {
  const item = (over: Partial<MentionItem> = {}): MentionItem => ({
    site: 'guestbook',
    threadId: 't1',
    id: 'c1',
    author: 'Ana Lima',
    email: 'ana@example.com',
    text: 'hey @tom',
    page: '/about',
    createdAt: at(0),
    unread: true,
    ...over,
  });

  it('drops malformed rows and counts the unread ones', () => {
    const items = parseMentionItems([
      item(),
      { ...item({ id: 'c2' }), unread: 'yes' },
      { site: 'x' },
      null,
    ]);
    expect(items.map((m) => [m.id, m.unread])).toEqual([
      ['c1', true],
      ['c2', false],
    ]);
    expect(unreadMentionCount(items)).toBe(1);
    expect(parseMentionItems({})).toEqual([]);
  });

  it('links to the thread on subdomain and path-form site URLs', () => {
    expect(mentionHref(item(), 'https://guestbook.brisk.dev/')).toBe(
      'https://guestbook.brisk.dev/about?brisk-comment=t1',
    );
    expect(mentionHref(item({ page: '/s/guestbook/about' }), 'http://host/s/guestbook/')).toBe(
      'http://host/s/guestbook/about?brisk-comment=t1',
    );
    expect(mentionHref(item({ page: '' }), 'http://host/s/guestbook/')).toBe(
      'http://host/s/guestbook/?brisk-comment=t1',
    );
  });

  it('keeps the query and the hash route of the page, with the link in the query', () => {
    expect(
      mentionHref(
        item({ page: '/s/app/?v=a%20b#/campaigns', threadId: 't 1' }),
        'http://host/s/app/',
      ),
    ).toBe('http://host/s/app/?v=a%20b&brisk-comment=t%201#/campaigns');
  });

  it('splits the thread id off the query and leaves the rest byte for byte', () => {
    expect(takeDeepLink('?brisk-comment=t%201')).toEqual({ id: 't 1', search: '' });
    expect(takeDeepLink('?v=a%20b&brisk-comment=t1')).toEqual({ id: 't1', search: '?v=a%20b' });
    expect(takeDeepLink('?brisk-comment=t1&v=2')).toEqual({ id: 't1', search: '?v=2' });
    expect(takeDeepLink('?a=1&brisk-comment=t1&b=2')).toEqual({ id: 't1', search: '?a=1&b=2' });
    expect(takeDeepLink('?v=2')).toEqual({ id: null, search: '?v=2' });
    expect(takeDeepLink('?brisk-comment=')).toEqual({ id: null, search: '' });
    expect(takeDeepLink('?brisk-comment=%E0')).toEqual({ id: null, search: '' });
  });

  it('renders rows with the site only when it is another one, escaped', () => {
    const html = mentionsHtml(
      [item({ text: '<b>hi</b>' }), item({ site: 'docs', id: 'c3', unread: false })],
      'guestbook',
    );
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(html).not.toContain('<b>hi');
    expect(html.match(/class="site"/g)).toHaveLength(1);
    expect(html.match(/class="dot/g)).toHaveLength(1);
    expect(text(mentionsHtml([], 'x'))).toContain('No mentions yet');
    expect(text(mentionsHtml(null, 'x'))).toContain('Loading');
  });
});

describe('mention rendering', () => {
  it('turns stored mentions into chips, the viewer louder, all escaped', () => {
    const html = textHtml(
      '<i>@ana</i> @tom @nobody',
      ['ana@example.com', ME],
      PEOPLE,
      'Tom@Example.com',
    );
    expect(html).toBe(
      '&lt;i&gt;<span class="mn" title="ana@example.com">@ana</span>&lt;/i&gt; <span class="mn me" title="tom@example.com">@tom</span> @nobody',
    );
    expect(textHtml('a < b', [], PEOPLE, ME)).toBe('a &lt; b');
  });

  it('carries mentions and the Claude agent fields through buildThreads', () => {
    const t = threadOf([doc('a', 0, { mentions: ['claude', 7] }), claudeReply('r', 1)]);
    expect(t.mentions).toEqual(['claude']);
    expect(t.replies[0]).toMatchObject({
      agent: 'claude',
      author: 'Claude',
      onBehalfOfName: 'Bo Chen',
      mentions: [],
    });
  });

  it('shows a Claude reply with its icon avatar and who ran it', () => {
    const t = threadOf([doc('a', 0, { mentions: ['claude'] }), claudeReply('r', 1)]);
    const html = threadHtml(t, opts);
    expect(html).toContain('class="av agent"');
    expect(html).toContain('<span class="via">via Bo Chen</span>');
    expect(html).toContain('title="Claude Code, run by Bo Chen"');
  });

  it('puts the Claude status line in the open thread footer', () => {
    const t = threadOf([doc('a', 0, { mentions: ['claude'] })]);
    expect(text(threadHtml(t, opts))).toContain(NOT_LISTENING);
    expect(text(threadHtml(t, { ...opts, listening: true }))).toContain('Claude is working on it…');
    expect(text(threadHtml(t, { ...opts, open: false }))).not.toContain('Claude is');
  });

  it('lists Claude and people in the picker, escaped', () => {
    const html = pickerHtml(
      [{ kind: 'claude' }, { kind: 'person', person: { email: 'x@y.z', name: '<Al>' } }],
      1,
    );
    expect(text(html)).toContain('Claude');
    expect(html).toContain('&lt;Al&gt;');
    expect(html).toMatch(/id="mp-1" aria-selected="true"/);
  });
});

describe('panel Mentions tab', () => {
  const threads = [threadOf([doc('a', 0)])];
  const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
  const ctx = {
    site: 'guestbook',
    picking: false,
    drafts: 0,
    thread: () => ({ ...opts, open: false }),
  };
  const view = panelView(threads, state, () => true);

  it('shows no tab until the inbox has loaded', () => {
    expect(panelHtml(view, state, ctx)).not.toContain('mentions-tab');
  });

  it('swaps the thread list for the inbox when the tab is on', () => {
    const off = panelHtml(view, state, { ...ctx, mentions: { on: false, unread: 2, items: [] } });
    expect(off).toContain('<span class="n hot">2</span>');
    expect(off).toContain('data-act="filter"');
    const on = panelHtml(view, state, { ...ctx, mentions: { on: true, unread: 0, items: [] } });
    expect(on).not.toContain('data-act="filter"');
    expect(on).toMatch(/class="tab on"[^>]*data-act="mentions-tab"/);
    expect(on).toMatch(/class="tab"[^>]*data-v="page"/);
    expect(text(on)).toContain('No mentions yet');
  });
});
