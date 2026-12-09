import { describe, expect, it } from 'vitest';
import {
  agentStatus,
  composeHint,
  insertMention,
  listeningAgents,
  loadSiteMentions,
  mentionHref,
  mentionQuery,
  mentionsMissing,
  mentionsOn,
  mentionsRefresher,
  parseMentionItems,
  personHandle,
  pickOptions,
  staleIn,
  takeDeepLink,
  unreadMentionCount,
  withOtherSites,
  type MentionItem,
} from '../src/plugins/comments/mention-ui';
import {
  awaitingAgent,
  followedByAgent,
  followers,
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
import { apexHref, buildThreads, panelView, type StoredDoc } from '../src/plugins/comments/threads';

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
const threadOf = (docs: StoredDoc[]) => buildThreads({ docs, seen: {}, me: ME })[0]!;
const opts: ThreadOpts = {
  open: true,
  armed: false,
  since: undefined,
  lost: false,
  me: ME,
  surface: 'panel',
  listening: new Set(),
};
const NOT_LISTENING = 'Waiting for Claude — no Claude session is listening on this site.';
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('mention tokens and handles', () => {
  it('reads @handles but never the domain half of a plain email', () => {
    expect(mentionTokens('ping tom@x.com and @Ana. Also @bo@other.org')).toEqual([
      'ana',
      'bo@other.org',
    ]);
  });

  it('keeps a local part only when one person has it, and reserves the agent handles', () => {
    const map = handleMap([...PEOPLE, { email: 'codex@example.com', name: 'Codex Person' }]);
    expect(map.get('ana')).toBe('ana@example.com');
    expect(map.has('bo')).toBe(false);
    for (const h of ['claude', 'codex', 'opencode', 'gemini', 'cursor', 'copilot', 'agent'])
      expect(map.get(h)).toBe(h);
    expect(map.get('codex@example.com')).toBe('codex@example.com');
    expect(handleFor('ana@example.com', PEOPLE)).toBe('ana');
    expect(handleFor('bo@other.org', PEOPLE)).toBe('bo@other.org');
  });

  it('resolves each person once, in order, and leaves unknown handles alone', () => {
    expect(resolveMentions('@ana @media @claude @Codex @agent @ana', PEOPLE)).toEqual([
      'ana@example.com',
      'claude',
      'codex',
      'agent',
    ]);
  });

  it('highlights only the handles the server stored as mentions', () => {
    const runs = mentionRuns('hi @ana and @bo@example.com', ['ana@example.com']);
    expect(runs).toEqual([
      { text: 'hi ', mention: null },
      { text: '@ana', mention: 'ana@example.com' },
      { text: ' and @bo@example.com', mention: null },
    ]);
  });
});

describe('agents following a thread', () => {
  const top = { createdAt: at(0), mentions: ['claude'] };
  const now = Date.parse(at(30));

  it('waits while a person spoke last after the tag, ignoring reactions and deleted posts', () => {
    expect(awaitingAgent('claude', top, [])).toBe(true);
    expect(awaitingAgent('codex', top, [])).toBe(false);
    expect(awaitingAgent('claude', top, [{ createdAt: at(1), agent: 'claude' }])).toBe(false);
    expect(
      awaitingAgent('claude', top, [
        { createdAt: at(1), agent: 'claude' },
        { createdAt: at(2), reaction: '👍' },
        { createdAt: at(3), deleted: true },
      ]),
    ).toBe(false);
    expect(
      awaitingAgent('claude', top, [{ createdAt: at(1), agent: 'claude' }, { createdAt: at(2) }]),
    ).toBe(true);
  });

  it('answers people, never another agent, so two tagged agents cannot loop', () => {
    const both = { createdAt: at(0), mentions: ['claude', 'codex'] };
    expect(awaitingAgent('codex', both, [])).toBe(true);
    expect(awaitingAgent('codex', both, [{ createdAt: at(1), agent: 'claude' }])).toBe(false);
    expect(followers(both, [])).toEqual(['claude', 'codex']);
  });

  it('gives an @agent thread to any agent until one claims or answers it', () => {
    const any = { createdAt: at(0), mentions: ['agent'] };
    expect(followers(any, [], null, now)).toEqual(['agent']);
    expect(awaitingAgent('gemini', any, [], null, now)).toBe(true);
    const claim = { agent: 'codex', at: at(25) };
    expect(followers(any, [], claim, now)).toEqual(['codex']);
    expect(awaitingAgent('gemini', any, [], claim, now)).toBe(false);
    expect(awaitingAgent('codex', any, [], claim, now)).toBe(true);
    // A claim nobody answered lapses, and the thread is open to any agent again.
    expect(followers(any, [], { agent: 'codex', at: at(0) }, now)).toEqual(['agent']);
    const answered = [{ createdAt: at(1), agent: 'cursor' }, { createdAt: at(2) }];
    expect(followers(any, answered, claim, now)).toEqual(['cursor']);
    expect(awaitingAgent('cursor', any, answered, null, now)).toBe(true);
    expect(awaitingAgent('codex', any, answered, null, now)).toBe(false);
  });

  it('follows a thread only when a live post tagged an agent', () => {
    expect(awaitingAgent('claude', { createdAt: at(0) }, [])).toBe(false);
    expect(followedByAgent({ createdAt: at(0) }, [{ createdAt: at(1), mentions: ['agent'] }])).toBe(
      true,
    );
    expect(followedByAgent({ ...top, deleted: true }, [])).toBe(false);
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
  it('puts matching agents first, then name and email prefixes, never me', () => {
    const empty = pickOptions('', PEOPLE, ME);
    expect(empty[0]).toEqual({ kind: 'agent', id: 'agent' });
    expect(empty.filter((o) => o.kind === 'agent')).toHaveLength(1);
    expect(empty.map((o) => (o.kind === 'agent' ? o.id : o.person.email))).not.toContain(ME);
    expect(pickOptions('cl', [], ME)).toEqual([{ kind: 'agent', id: 'claude' }]);
    expect(pickOptions('c', [], ME).map((o) => o.kind === 'agent' && o.id)).toEqual([
      'claude',
      'codex',
      'cursor',
      'copilot',
    ]);
    expect(pickOptions('open', [], ME)).toEqual([{ kind: 'agent', id: 'opencode' }]);
    expect(pickOptions('ag', [], ME)).toEqual([{ kind: 'agent', id: 'agent' }]);
  });

  it('keeps the order the server found people in, and drops me', () => {
    const people = [
      { email: 'zed@example.com', name: 'Zed Chen', handle: 'zed' },
      { email: ME, name: 'Tom Peri' },
      { email: 'chen@example.com', name: 'Chen Wu', handle: 'chen' },
    ];
    expect(
      pickOptions('chen', people, ME).map((o) => o.kind === 'person' && o.person.email),
    ).toEqual(['zed@example.com', 'chen@example.com']);
    expect(pickOptions('nobody', [], ME)).toEqual([]);
    expect(pickOptions('', PEOPLE, ME, 2)).toHaveLength(2);
  });

  it('inserts the server handle, or the email when an agent owns that handle', () => {
    expect(personHandle({ email: 'ana@example.com', name: 'Ana', handle: 'ana' })).toBe('ana');
    expect(personHandle({ email: 'bo@other.org', name: 'Bo' })).toBe('bo@other.org');
    expect(personHandle({ email: 'codex@example.com', name: 'C', handle: 'codex' })).toBe(
      'codex@example.com',
    );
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

describe('agent listening state', () => {
  const now = Date.parse(at(10));
  const fresh = (id: string) => ({ id, at: new Date(now - 1000).toISOString() });

  it('counts fresh heartbeats per agent and says when the first goes stale', () => {
    const old = { id: 'codex', at: new Date(now - LISTENING_MS).toISOString() };
    expect([...listeningAgents([fresh('claude'), old, { id: 'nope', at: at(10) }], now)]).toEqual([
      'claude',
    ]);
    expect(staleIn([fresh('claude'), old], now)).toBe(LISTENING_MS - 1000);
    expect(staleIn([old], now)).toBeNull();
    expect(staleIn([{ at: 42 }], now)).toBeNull();
  });

  it('picks the status line from who spoke last and which agents listen', () => {
    const asked = threadOf([doc('a', 0, { mentions: ['claude'] })]);
    expect(agentStatus(asked, new Set(['claude']))?.text).toBe('Claude is working on it…');
    expect(agentStatus(asked, new Set(['codex']))).toEqual({
      tone: 'waiting',
      text: NOT_LISTENING,
    });
    const answered = threadOf([doc('a', 0, { mentions: ['claude'] }), claudeReply('r', 1)]);
    expect(agentStatus(answered, new Set(['claude']))?.tone).toBe('following');
    expect(agentStatus(answered, new Set())).toBeNull();
    expect(agentStatus(threadOf([doc('a', 0)]), new Set(['claude']))).toBeNull();
    const resolved = threadOf([doc('a', 0, { mentions: ['claude'], resolved: true })]);
    expect(agentStatus(resolved, new Set(['claude']))).toBeNull();
    const two = threadOf([doc('a', 0, { mentions: ['claude', 'codex'] })]);
    expect(agentStatus(two, new Set(['claude', 'codex']))?.text).toBe(
      'Claude and Codex are working on it…',
    );
    expect(agentStatus(two, new Set())?.text).toBe(
      'Waiting for Claude or Codex — no Claude or Codex session is listening on this site.',
    );
    const any = threadOf([doc('a', 0, { mentions: ['agent'] })]);
    expect(agentStatus(any, new Set(['gemini']))?.text).toBe('An agent is picking it up…');
    expect(agentStatus(any, new Set())?.text).toBe(
      'Waiting for an agent — no agent session is listening on this site.',
    );
  });

  it('hints under a box that tags an agent no session listens for', () => {
    expect(composeHint('please @Claude look', new Set())).toContain('No Claude session');
    expect(composeHint('please @claude look', new Set(['claude']))).toBeNull();
    expect(composeHint('@agent anyone?', new Set())).toContain('No agent session');
    expect(composeHint('@agent anyone?', new Set(['codex']))).toBeNull();
    expect(composeHint('email claude@example.com', new Set())).toBeNull();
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

  it('renders rows escaped, with no site tag and a dot only when unread', () => {
    const html = mentionsHtml([item({ text: '<b>hi</b>' }), item({ id: 'c3', unread: false })]);
    expect(html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(html).not.toContain('<b>hi');
    expect(html).not.toContain('class="site"');
    expect(html.match(/class="dot/g)).toHaveLength(1);
    expect(text(mentionsHtml([]))).toContain('No mentions on this site');
    expect(text(mentionsHtml(null))).toContain('Loading');
  });

  it('keeps this site in the tab and counts the other sites apart', () => {
    const split = mentionsOn(
      [
        item(),
        item({ id: 'c2', unread: false }),
        item({ site: 'docs', id: 'c3' }),
        item({ site: 'docs', id: 'c4', unread: false }),
        item({ site: 'blog', id: 'c3' }),
      ],
      'guestbook',
    );
    expect(split.here.map((m) => m.id)).toEqual(['c1', 'c2']);
    expect(split.unread).toBe(1);
    expect(split.elsewhere).toEqual({ total: 3, unread: 2 });
    expect(mentionsOn([item()], 'docs')).toMatchObject({
      here: [],
      unread: 0,
      elsewhere: { total: 1, unread: 1 },
    });
  });

  it('takes this site from its own list and only the other sites from the all-sites list', () => {
    const here = [item({ id: 'old' })];
    const all = [item({ site: 'docs', id: 'c3' }), item({ id: 'c1' })];
    expect(withOtherSites(here, all, 'guestbook').map((m) => `${m.site}/${m.id}`)).toEqual([
      'guestbook/old',
      'docs/c3',
    ]);
  });

  describe('refresh', () => {
    const here = item({ id: 'h1' });
    const there = item({ site: 'docs', id: 'd1' });
    const ok =
      (rows: Record<string, MentionItem[]>) =>
      async (args: Record<string, string>): Promise<MentionItem[]> =>
        rows[JSON.stringify(args)] ?? [];

    it('loads this site and every other site, each with its own query', async () => {
      const calls: Record<string, string>[] = [];
      const load = async (args: Record<string, string>) => {
        calls.push(args);
        return ok({ '{"site":"guestbook"}': [here], '{"notSite":"guestbook"}': [there] })(args);
      };
      const items = await loadSiteMentions(load, 'guestbook', null);
      expect(calls).toEqual([{ site: 'guestbook' }, { notSite: 'guestbook' }]);
      expect(items!.map((m) => m.id)).toEqual(['h1', 'd1']);
    });

    it('keeps the half that loaded when the other fails', async () => {
      const failing = (bad: string) => async (args: Record<string, string>) => {
        if (bad in args) throw new Error('500');
        return args.site ? [here] : [there];
      };
      expect(
        (await loadSiteMentions(failing('notSite'), 'guestbook', null))!.map((m) => m.id),
      ).toEqual(['h1']);
      expect(await loadSiteMentions(failing('site'), 'guestbook', null)).toBeNull();
      const prev = [item({ id: 'h0' }), item({ site: 'blog', id: 'b0' })];
      expect(
        (await loadSiteMentions(failing('site'), 'guestbook', prev))!.map((m) => m.id),
      ).toEqual(['h0', 'd1']);
      expect(
        (await loadSiteMentions(failing('notSite'), 'guestbook', prev))!.map((m) => m.id),
      ).toEqual(['h1', 'b0']);
    });

    it('turns mentions off only when the action itself is missing', () => {
      expect(mentionsMissing('no such action')).toBe(true);
      expect(mentionsMissing('no such plugin')).toBe(true);
      expect(mentionsMissing('no such site: guestbook')).toBe(false);
      expect(mentionsMissing(undefined)).toBe(false);
    });

    it('applies only the newest refresh when an older one lands last', async () => {
      const gates: ((rows: MentionItem[]) => void)[] = [];
      const load = (args: Record<string, string>) =>
        args.site ? new Promise<MentionItem[]>((r) => gates.push(r)) : Promise.resolve([]);
      const applied: string[][] = [];
      const refresh = mentionsRefresher({
        site: 'guestbook',
        load,
        current: () => null,
        epoch: () => 0,
        apply: (items) => applied.push(items.map((m) => m.id)),
      });
      const older = refresh();
      const newer = refresh();
      gates[1]!([item({ id: 'new' })]);
      await newer;
      gates[0]!([item({ id: 'old' })]);
      await older;
      expect(applied).toEqual([['new']]);
    });

    it('loads again when a mention is marked read while it loads', async () => {
      let epoch = 0;
      let calls = 0;
      const applied: boolean[] = [];
      const refresh = mentionsRefresher({
        site: 'guestbook',
        load: async (args) => {
          if (args.site && ++calls === 1) epoch++;
          return args.site ? [item({ unread: calls === 1 })] : [];
        },
        current: () => null,
        epoch: () => epoch,
        apply: (items) => applied.push(items[0]!.unread),
      });
      await refresh();
      expect(applied).toEqual([false]);
    });
  });

  it('shows the other-sites line as plain text when there is no dashboard to link', () => {
    const html = mentionsHtml([item()], { total: 2, unread: 1, dashboard: '' });
    expect(html).not.toContain('<a ');
    expect(html).toContain('class="hidden-unread plain"');
    expect(text(html)).toMatch(/1 unread mention on other sites$/);
  });

  it('ends the tab with a dashboard link for mentions on other sites', () => {
    const dashboard = 'https://brisk.dev/';
    const unread = mentionsHtml([item()], { total: 3, unread: 2, dashboard });
    expect(unread).toMatch(
      /<a class="hidden-unread" href="https:\/\/brisk.dev\/" target="_blank" rel="noopener"[^>]*><span class="dot"/,
    );
    expect(text(unread)).toMatch(/2 unread mentions on other sites$/);
    expect(text(mentionsHtml([item()], { total: 1, unread: 1, dashboard }))).toMatch(
      /1 unread mention on other sites$/,
    );
    const read = mentionsHtml([item()], { total: 2, unread: 0, dashboard });
    expect(text(read)).toMatch(/Mentions on other sites$/);
    expect(read.match(/class="dot/g)).toHaveLength(1);
    expect(mentionsHtml([item()], { total: 0, unread: 0, dashboard })).not.toContain('<a ');
    const none = mentionsHtml([], { total: 1, unread: 1, dashboard });
    expect(text(none)).toContain('No mentions on this site');
    expect(text(none)).toMatch(/1 unread mention on other sites$/);
  });

  it('finds the dashboard at the apex from a subdomain or a path-form site', () => {
    const top = (site: string, hostname: string, pathname = '/') => ({ site, hostname, pathname });
    expect(apexHref(top('docs', 'docs.brisk.dev'), 'https://docs.brisk.dev')).toBe(
      'https://brisk.dev/',
    );
    expect(apexHref(top('docs', 'docs.localhost'), 'http://docs.localhost:8787')).toBe(
      'http://localhost:8787/',
    );
    expect(apexHref(top('docs', 'localhost', '/s/docs/a'), 'http://localhost:8787')).toBe(
      'http://localhost:8787/',
    );
    expect(apexHref(top('brisk', 'brisk.ts.net', '/s/brisk/'), 'https://brisk.ts.net')).toBe(
      'https://brisk.ts.net/',
    );
  });
});

describe('mention rendering', () => {
  it('turns stored mentions into chips, the viewer louder, all escaped', () => {
    const html = textHtml('<i>@ana</i> @tom @nobody', ['ana@example.com', ME], 'Tom@Example.com');
    expect(html).toBe(
      '&lt;i&gt;<span class="mn" title="ana@example.com">@ana</span>&lt;/i&gt; <span class="mn me" title="tom@example.com">@tom</span> @nobody',
    );
    expect(textHtml('a < b', [], ME)).toBe('a &lt; b');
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
    expect(html).toContain('<svg class="logo"');
  });

  it('shows the author sign-in picture over the initials, only from https', () => {
    const t = threadOf([doc('a', 0, { createdByPicture: 'https://lh3.example/p.jpg' })]);
    expect(threadHtml(t, opts)).toContain('<img src="https://lh3.example/p.jpg"');
    const bad = threadOf([doc('a', 0, { createdByPicture: 'javascript:alert(1)' })]);
    expect(threadHtml(bad, opts)).not.toContain('<img');
  });

  it('puts the Claude status line in the open thread footer', () => {
    const t = threadOf([doc('a', 0, { mentions: ['claude'] })]);
    expect(text(threadHtml(t, opts))).toContain(NOT_LISTENING);
    expect(text(threadHtml(t, { ...opts, listening: new Set(['claude']) }))).toContain(
      'Claude is working on it…',
    );
    expect(text(threadHtml(t, { ...opts, open: false }))).not.toContain('Claude is');
  });

  it('lists Claude and people in the picker, escaped', () => {
    const html = pickerHtml(
      [
        { kind: 'agent', id: 'codex' },
        { kind: 'agent', id: 'agent' },
        { kind: 'person', person: { email: 'x@y.z', name: '<Al>' } },
      ],
      2,
    );
    expect(text(html)).toContain('Codex');
    expect(text(html)).toContain('Codex CLI');
    expect(text(html)).toContain('Any agent');
    expect(html).toContain('&lt;Al&gt;');
    expect(html).toMatch(/id="mp-2" aria-selected="true"/);
  });
});

describe('panel Mentions tab', () => {
  const threads = [threadOf([doc('a', 0)])];
  const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
  const ctx = {
    site: 'guestbook',
    picking: false,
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
    expect(text(on)).toContain('No mentions on this site');
  });
});
