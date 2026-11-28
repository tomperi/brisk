import { describe, expect, it } from 'vitest';
import {
  buildThreads,
  canonicalPath,
  isNewReply,
  newReplyCount,
  onPage,
  pageHref,
  panelView,
  parseFilter,
  pinShown,
  routeOf,
  type Draft,
  type Expanded,
  type StoredDoc,
} from '../src/plugins/comments/threads';

const ME = 'tom@example.com';
const at = (minute: number) => new Date(Date.UTC(2026, 10, 4, 9, minute)).toISOString();
const doc = (id: string, email: string, minute: number, extra: Record<string, unknown> = {}) =>
  ({
    id,
    createdAt: at(minute),
    createdBy: email.split('@')[0],
    createdByEmail: email,
    text: `text ${id}`,
    page: '/',
    ...extra,
  }) as StoredDoc;
const draft = (id: string, minute: number, page = '/'): Draft => ({
  id,
  text: `draft ${id}`,
  page,
  label: 'p',
  textSnippet: '',
  html: '',
  createdAt: at(minute),
});
const rankOf = (t: { page: string }) => (t.page === '/' ? 0 : -1);
const threadsOf = (docs: StoredDoc[], seen: Record<string, string> = {}, drafts: Draft[] = []) =>
  buildThreads({ site: 's', drafts, docs, seen, me: ME });
const ids = (view: ReturnType<typeof panelView>) =>
  view.groups.flatMap((g) => g.threads.map((t) => t.id));

describe('buildThreads', () => {
  it('joins replies to their thread oldest first and hides deleted ones', () => {
    const [t] = threadsOf([
      doc('a', 'ana@example.com', 0),
      doc('r2', ME, 5, { parentId: 'a' }),
      doc('r1', 'bo@example.com', 2, { parentId: 'a' }),
      doc('r3', 'bo@example.com', 7, { parentId: 'a', deleted: true }),
    ]);
    expect(t!.replies.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(t!.activityAt).toBe(at(5));
  });

  it('marks unread from the seen stamps and never a draft', () => {
    const threads = threadsOf(
      [doc('a', 'ana@example.com', 0), doc('b', 'ana@example.com', 1)],
      { a: at(3) },
      [draft('d', 2)],
    );
    expect(Object.fromEntries(threads.map((t) => [t.id, t.unread]))).toEqual({
      a: false,
      b: true,
      d: false,
    });
  });

  it('numbers published threads once per site by creation, then drafts after them', () => {
    const threads = threadsOf(
      [
        doc('c', ME, 3, { page: '/pricing' }),
        doc('a', ME, 0),
        doc('b', 'ana@example.com', 1, { deleted: true }),
        doc('tie-y', 'bo@example.com', 2),
        doc('tie-x', 'ana@example.com', 2, { resolved: true }),
        doc('r', 'ana@example.com', 4, { parentId: 'a' }),
      ],
      {},
      [draft('d2', 9), draft('d1', 1)],
    );
    expect(Object.fromEntries(threads.map((t) => [t.id, t.num]))).toEqual({
      a: 1,
      b: 2,
      'tie-x': 3,
      'tie-y': 4,
      c: 5,
      d1: 6,
      d2: 7,
    });
  });

  it('stamps every thread with its site and numbers each site from 1', () => {
    const of = (site: string) =>
      buildThreads({
        site,
        drafts: [draft(`${site}-d`, 9)],
        docs: [doc(`${site}-a`, ME, 0), doc(`${site}-b`, ME, 1)],
        seen: {},
        me: ME,
      }).map((t) => [t.id, t.site, t.num]);
    expect([...of('a'), ...of('b')]).toEqual([
      ['a-d', 'a', 3],
      ['a-a', 'a', 1],
      ['a-b', 'a', 2],
      ['b-d', 'b', 3],
      ['b-a', 'b', 1],
      ['b-b', 'b', 2],
    ]);
  });

  it('keeps a published number when a draft is published after it', () => {
    const before = threadsOf([doc('a', ME, 0), doc('b', 'ana@example.com', 5)], {}, [
      draft('d', 3),
    ]);
    const after = threadsOf([doc('a', ME, 0), doc('b', 'ana@example.com', 5), doc('p', ME, 6)]);
    expect(before.find((t) => t.id === 'b')!.num).toBe(2);
    expect(after.find((t) => t.id === 'b')!.num).toBe(2);
    expect(after.find((t) => t.id === 'p')!.num).toBe(3);
  });

  it('keeps reactions out of replies, activity and unread, and groups them per target', () => {
    const rx = (id: string, email: string, minute: number, emoji: string, to: string, extra = {}) =>
      doc(id, email, minute, { parentId: 't', reaction: emoji, reactTo: to, text: '', ...extra });
    const [t] = threadsOf(
      [
        doc('t', ME, 0),
        doc('r', ME, 1, { parentId: 't' }),
        rx('x1', 'ana@example.com', 5, '👍', 't'),
        rx('x2', ME, 6, '👍', 't'),
        rx('x3', 'bo@example.com', 7, '🎉', 't'),
        rx('x4', 'bo@example.com', 8, '🎉', 't', { deleted: true }),
        rx('x5', 'ana@example.com', 9, '❤️', 'r'),
      ],
      { t: at(2) },
    );
    expect(t!.replies.map((r) => r.id)).toEqual(['r']);
    expect(t!.activityAt).toBe(at(1));
    expect(t!.unread).toBe(false);
    expect(t!.reactions).toEqual([
      {
        emoji: '👍',
        by: [
          { name: 'ana', email: 'ana@example.com' },
          { name: 'tom', email: ME },
        ],
        mine: 'x2',
      },
      { emoji: '🎉', by: [{ name: 'bo', email: 'bo@example.com' }], mine: null },
    ]);
    expect(t!.replies[0]!.reactions.map((r) => [r.emoji, r.by.length, r.mine])).toEqual([
      ['❤️', 1, null],
    ]);
  });

  it('makes a reaction on the page its own numbered thread, unread like a comment', () => {
    const [c, r] = threadsOf([
      doc('c', ME, 0),
      doc('r', 'ana@example.com', 1, { reaction: '🔥', text: '', selector: 'p', quote: 'ships' }),
    ]);
    expect([c!.reaction, r!.reaction, r!.num, r!.unread]).toEqual([null, '🔥', 2, true]);
    expect(r!.anchor.kind).toBe('text');
  });

  it('reads status and who set it', () => {
    const [r, d] = threadsOf([
      doc('r', ME, 0, { resolved: true, resolvedBy: 'Ana' }),
      doc('d', ME, 1, { deleted: true, deletedBy: 'Bo' }),
    ]);
    expect([r!.status, r!.statusBy, d!.status, d!.statusBy]).toEqual([
      'resolved',
      'Ana',
      'deleted',
      'Bo',
    ]);
  });
});

describe('panelView', () => {
  const docs = [
    doc('old-unread', 'ana@example.com', 0),
    doc('new-read', 'ana@example.com', 9),
    doc('mid-unread', 'ana@example.com', 5),
    doc('done', 'ana@example.com', 6, { resolved: true }),
    doc('elsewhere', 'ana@example.com', 7, { page: '/pricing' }),
  ];
  const seen = { 'new-read': at(10), done: at(10) };
  const state = { scope: 'page' as const, filter: 'open' as const, expanded: null };

  it('lists unread first, then newest', () => {
    expect(ids(panelView(threadsOf(docs, seen), state, rankOf))).toEqual([
      'mid-unread',
      'old-unread',
      'new-read',
    ]);
  });

  it('counts each scope under the filter and each filter under the scope', () => {
    const view = panelView(threadsOf(docs, seen), state, rankOf);
    expect(view.scopeCounts).toEqual({ page: 3, site: 4 });
    expect(view.filterCounts).toEqual({ unread: 2, open: 3, resolved: 1, deleted: 0 });
  });

  it('groups All pages by page with this page first', () => {
    const view = panelView(threadsOf(docs, seen), { ...state, scope: 'site' }, rankOf);
    expect(view.groups.map((g) => [g.page, g.rank, g.threads.length])).toEqual([
      ['/', 0, 3],
      ['/pricing', -1, 1],
    ]);
  });

  it('lists drafts in scope under every filter and counts only published threads', () => {
    const threads = threadsOf(docs, seen, [draft('mine', 12), draft('there', 13, '/pricing')]);
    for (const filter of ['unread', 'open', 'resolved', 'deleted'] as const) {
      expect(panelView(threads, { ...state, filter }, rankOf).drafts.map((t) => t.id)).toEqual([
        'mine',
      ]);
    }
    const site = panelView(threads, { ...state, scope: 'site' }, rankOf);
    expect(site.drafts.map((t) => t.id)).toEqual(['mine', 'there']);
    expect(ids(site)).not.toContain('mine');
    expect(site.filterCounts.open).toBe(4);
  });

  it('keeps a thread with no page out of this page group', () => {
    const view = panelView(
      threadsOf([doc('a', ME, 0), doc('b', ME, 1, { page: '' })]),
      { ...state, scope: 'site' },
      rankOf,
    );
    expect(view.groups.map((g) => [g.page, g.rank])).toEqual([
      ['/', 0],
      ['', -1],
    ]);
  });

  it('groups by where each page is on screen: top, then frames in order, then other pages', () => {
    const shown: Record<string, number> = {
      'a /s/a/': 0,
      'a /s/a/?tab=2': 0,
      'b /s/b/x.html': 1,
      'a /s/a/f.html': 2,
    };
    const of = (site: string, docs: StoredDoc[]) =>
      buildThreads({ site, drafts: [], docs, seen: {}, me: ME });
    const threads = [
      ...of('a', [
        doc('elsewhere', ME, 9, { page: '/s/a/other.html' }),
        doc('frame-a', ME, 8, { page: '/s/a/f.html' }),
        doc('top-query', ME, 7, { page: '/s/a/?tab=2' }),
        doc('top-bare', ME, 6, { page: '/s/a/' }),
      ]),
      ...of('b', [
        doc('frame-b', ME, 5, { page: '/s/b/x.html' }),
        doc('b-elsewhere', ME, 4, { page: '/s/b/y.html' }),
      ]),
    ];
    const view = panelView(
      threads,
      { ...state, scope: 'site' },
      (t) => shown[`${t.site} ${t.page}`] ?? -1,
    );
    expect(view.groups.map((g) => [g.site, g.rank, g.threads.map((t) => t.id)])).toEqual([
      ['a', 0, ['top-query', 'top-bare']],
      ['b', 1, ['frame-b']],
      ['a', 2, ['frame-a']],
      ['a', -1, ['elsewhere']],
      ['b', -1, ['b-elsewhere']],
    ]);
    expect(
      panelView(threads, state, (t) => shown[`${t.site} ${t.page}`] ?? -1).scopeCounts,
    ).toEqual({ page: 4, site: 6 });
  });

  it('keeps the open thread in Unread, in place, after opening marks it read', () => {
    const opened = { ...seen, 'old-unread': at(11) };
    const expanded: Expanded = { id: 'old-unread', since: undefined, wasUnread: true };
    const view = panelView(
      threadsOf(docs, opened),
      { ...state, filter: 'unread', expanded },
      rankOf,
    );
    expect(ids(view)).toEqual(['mid-unread', 'old-unread']);
    expect(ids(panelView(threadsOf(docs, opened), { ...state, filter: 'unread' }, rankOf))).toEqual(
      ['mid-unread'],
    );
  });

  it('shows a thread I marked unread in Unread even when only I posted', () => {
    const view = panelView(
      threadsOf([doc('mine', ME, 0)], { mine: '' }),
      {
        ...state,
        filter: 'unread',
      },
      rankOf,
    );
    expect(ids(view)).toEqual(['mine']);
  });

  it('names the unread threads the active filter hides, by status', () => {
    const withUnreadResolved = [
      ...docs,
      doc('reopened-talk', 'ana@example.com', 8, { resolved: true }),
    ];
    const threads = threadsOf(withUnreadResolved, seen);
    expect(panelView(threads, state, rankOf).hiddenUnread).toEqual([
      { status: 'resolved', count: 1 },
    ]);
    expect(panelView(threads, { ...state, filter: 'resolved' }, rankOf).hiddenUnread).toEqual([
      { status: 'open', count: 2 },
    ]);
    expect(panelView(threads, { ...state, filter: 'unread' }, rankOf).hiddenUnread).toEqual([]);
    expect(panelView(threadsOf(docs, seen), state, rankOf).hiddenUnread).toEqual([]);
  });
});

describe('filters and pins', () => {
  it('falls back to Open for a stored filter it does not know', () => {
    expect([parseFilter('all'), parseFilter(null), parseFilter('resolved')]).toEqual([
      'open',
      'open',
      'resolved',
    ]);
  });

  it('shows open pins under Unread and Open, resolved pins only under Resolved', () => {
    const [open, done] = threadsOf([doc('o', ME, 0), doc('r', ME, 1, { resolved: true })]);
    expect([pinShown(open!, 'unread'), pinShown(done!, 'unread')]).toEqual([true, false]);
    expect([pinShown(open!, 'resolved'), pinShown(done!, 'resolved')]).toEqual([false, true]);
  });
});

describe('isNewReply', () => {
  const reply = (email: string, minute: number) => ({
    id: 'r',
    author: '',
    email,
    text: '',
    createdAt: at(minute),
  });
  it('flags replies by others after my last visit, never mine or a first visit', () => {
    expect(isNewReply(reply('ana@example.com', 5), at(3), ME)).toBe(true);
    expect(isNewReply(reply('ana@example.com', 2), at(3), ME)).toBe(false);
    expect(isNewReply(reply(ME, 5), at(3), ME)).toBe(false);
    expect(isNewReply(reply('ana@example.com', 5), undefined, ME)).toBe(false);
  });
});

describe('newReplyCount', () => {
  it('counts replies by others since my last visit, only while the thread is unread', () => {
    const docs = [
      doc('t', ME, 0),
      doc('r1', 'ana@example.com', 2, { parentId: 't' }),
      doc('r2', ME, 6, { parentId: 't' }),
      doc('r3', 'ana@example.com', 7, { parentId: 't' }),
      doc('r4', 'bo@example.com', 8, { parentId: 't' }),
    ];
    expect(newReplyCount(threadsOf(docs, { t: at(5) })[0]!, ME)).toBe(2);
    expect(newReplyCount(threadsOf(docs, { t: at(9) })[0]!, ME)).toBe(0);
    expect(newReplyCount(threadsOf(docs, { t: '' })[0]!, ME)).toBe(0);
    expect(newReplyCount(threadsOf(docs)[0]!, ME)).toBe(0);
  });
});

describe('canonicalPath', () => {
  const sub = { site: 'a', hostname: 'a.brisk.example.com', pathname: '/x.html' };
  const path = { site: 'a', hostname: 'brisk.example.com', pathname: '/s/a/x.html' };

  it('drops the /s/<site> prefix of a framed page when the top page is on its subdomain', () => {
    expect(canonicalPath('/s/b/y.html', 'b', sub)).toBe('/y.html');
    expect(canonicalPath('/s/b/', 'b', sub)).toBe('/');
    expect(canonicalPath('/x.html', 'a', sub)).toBe('/x.html');
    expect(canonicalPath('/s/c/y.html', 'b', sub)).toBe('/s/c/y.html');
  });

  it('keeps raw paths in path mode and on the apex', () => {
    expect(canonicalPath('/s/b/y.html', 'b', path)).toBe('/s/b/y.html');
    expect(canonicalPath('/s/a/x.html', 'a', path)).toBe('/s/a/x.html');
    const onBase = { site: 'a', hostname: 'a.brisk.example.com', pathname: '/s/a/x.html' };
    expect(canonicalPath('/s/b/y.html', 'b', onBase)).toBe('/s/b/y.html');
    const apex = { site: 'home', hostname: 'home.example.com', pathname: '/' };
    expect(canonicalPath('/s/b/y.html', 'b', apex)).toBe('/s/b/y.html');
  });

  it('pageHref navigates back to the framed page canonicalPath shortened', () => {
    expect(pageHref(canonicalPath('/s/b/y.html', 'b', sub), 'b', sub)).toBe('/s/b/y.html');
    expect(pageHref('/x.html', 'a', sub)).toBe('/x.html');
    expect(pageHref('/s/b/y.html', 'b', path)).toBe('/s/b/y.html');
  });
});

describe('routeOf', () => {
  it('keeps a #/ or #!/ route and drops a plain anchor', () => {
    expect(routeOf('#/access-reviews')).toBe('#/access-reviews');
    expect(routeOf('#!/campaigns?tab=2')).toBe('#!/campaigns?tab=2');
    expect(routeOf('#pricing')).toBe('');
    expect(routeOf('#')).toBe('');
    expect(routeOf('')).toBe('');
  });
});

describe('onPage', () => {
  const at = { page: '/s/a/?v=2#/reviews', bare: '/s/a/?v=2', path: '/s/a/' };
  it('shows a comment only on its own route', () => {
    expect(onPage({ page: '/s/a/?v=2#/reviews', route: '#/reviews' }, at)).toBe(true);
    expect(onPage({ page: '/s/a/?v=2#/campaigns', route: '#/campaigns' }, at)).toBe(false);
    expect(onPage({ page: '/s/a/#/reviews', route: '#/reviews' }, at)).toBe(false);
  });
  it('keeps a comment made where there was no route off the routes', () => {
    expect(onPage({ page: '/s/a/?v=2', route: '' }, at)).toBe(false);
    expect(onPage({ page: '/s/a/', route: '' }, at)).toBe(false);
    expect(onPage({ page: '/s/a/?v=2', route: '' }, { ...at, page: at.bare })).toBe(true);
  });
  it('shows a comment saved before routes counted on every query and route of its path', () => {
    expect(onPage({ page: '/s/a/?v=2' }, at)).toBe(true);
    expect(onPage({ page: '/s/a/' }, at)).toBe(true);
    expect(onPage({ page: '/s/b/' }, at)).toBe(false);
  });
});

describe('buildThreads route', () => {
  it('carries a stored route, and none for a comment saved before routes counted', () => {
    const [routed, old] = buildThreads({
      site: 's',
      drafts: [],
      docs: [doc('r', ME, 0, { page: '/#/a', route: '#/a' }), doc('o', ME, 1)],
      seen: {},
      me: ME,
    });
    expect(routed!.route).toBe('#/a');
    expect(old!.route).toBeUndefined();
  });
});
