import { describe, expect, it } from 'vitest';
import {
  menuHead,
  panelHtml,
  spotName,
  threadHtml,
  type ThreadOpts,
} from '../src/plugins/comments/panel';
import { buildThreads, panelView, type StoredDoc } from '../src/plugins/comments/threads';

const ME = 'tom@example.com';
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
const opts: ThreadOpts = {
  open: false,
  armed: false,
  since: undefined,
  lost: false,
  me: ME,
  surface: 'panel',
  site: '',
};
const threadOf = (d: StoredDoc[], seen: Record<string, string> = {}) =>
  buildThreads({ site: 's', docs: d, seen, me: ME })[0]!;
const text = (html: string) => html.replace(/<[^>]+>/g, '');

describe('spotName', () => {
  it('takes the first non-blank candidate, cut at its first line break', () => {
    expect(spotName([null, '  ', 'Enterprise\n  Custom pricing', 'div.card'])).toBe('Enterprise');
    expect(spotName(['A'.repeat(60)])).toBe(`${'A'.repeat(40)}…`);
    expect(spotName([])).toBe('');
  });

  it('says a stored tag label or selector in words, never as code', () => {
    expect(spotName(['', undefined, 'div#big.card'])).toBe('Section “big”');
    expect(spotName(['p'])).toBe('Paragraph');
    expect(spotName(['button.cta-primary'])).toBe('Button “cta primary”');
    expect(spotName(['body > main > p:nth-of-type(3)'])).toBe('Paragraph');
    expect(spotName(['#pricing-card'])).toBe('Section “pricing card”');
    expect(spotName(['faq'])).toBe('faq');
    expect(spotName(['Watch the video'])).toBe('Watch the video');
    expect(spotName(['Skip to main'])).toBe('Skip to main');
  });
});

describe('threadHtml', () => {
  it('names an element spot by its label and never its live text', () => {
    const html = threadHtml(
      threadOf([
        doc('t', 0, {
          selector: '#big',
          point: '0.9,0.1',
          label: 'Enterprise',
          textSnippet: 'Enterprise Custom pricing, SSO',
        }),
      ]),
      opts,
    );
    expect(text(html)).toContain('Enterprise · top right');
    expect(text(html)).not.toContain('Custom pricing');
  });

  it('falls back to the stored text, first line only, for an unlabelled old comment', () => {
    const html = threadHtml(
      threadOf([doc('t', 0, { selector: '#x', textSnippet: 'Hello' })]),
      opts,
    );
    expect(text(html)).toContain('Hello');
  });

  it('marks how many replies are new since my last visit', () => {
    const thread = threadOf(
      [
        doc('t', 0),
        doc('r1', 2, { parentId: 't' }),
        doc('r2', 7, { parentId: 't' }),
        doc('r3', 8, { parentId: 't' }),
      ],
      { t: at(5) },
    );
    expect(text(threadHtml(thread, opts))).toContain('3 replies·2 new');
  });

  it('gives each time a machine datetime and a full date on hover', () => {
    const html = threadHtml(threadOf([doc('t', 0)]), opts);
    expect(html).toMatch(
      new RegExp(`<time class="tm" datetime="${at(0)}" title="[^"]*2026[^"]*">`),
    );
  });
});

describe('reactions', () => {
  const rx = (id: string, email: string, emoji: string, to: string) =>
    doc(id, 5, {
      parentId: 't',
      reaction: emoji,
      reactTo: to,
      text: '',
      createdByEmail: email,
      createdBy: email.split('@')[0],
    });
  const docs = [
    doc('t', 0),
    doc('r', 1, { parentId: 't', text: 'a reply' }),
    rx('x1', 'ana@example.com', '👍', 't'),
    rx('x2', ME, '👍', 't'),
    rx('x3', 'bo@example.com', '🎉', 'r'),
  ];

  it('shows a chip per emoji with its count and who, pressed when one is mine', () => {
    const html = threadHtml(threadOf(docs), opts);
    expect(html).toMatch(
      /class="rc on" data-act="react" data-v="👍" data-to="t" aria-pressed="true" data-tip="ana, You"/,
    );
    expect(text(html)).toContain('👍2');
    expect(text(html)).toContain('1 reply');
    expect(html).not.toContain('data-act="react-menu"');
  });

  it('offers Add reaction on the open comment and on each reply', () => {
    const html = threadHtml(threadOf(docs), { ...opts, open: true });
    expect(html).toContain('data-act="react-menu" data-to="t"');
    expect(html).toContain('data-act="react-menu" data-to="r"');
    expect(html).toMatch(
      /class="rc" data-act="react" data-v="🎉" data-to="r" aria-pressed="false"/,
    );
  });

  it('renders a chip for an emoji outside the quick eight the same way', () => {
    const html = threadHtml(threadOf([...docs, rx('x4', 'bo@example.com', '🦊', 't')]), opts);
    expect(html).toMatch(
      /class="rc" data-act="react" data-v="🦊" data-to="t" aria-pressed="false" data-tip="bo"/,
    );
    expect(text(html)).toContain('🦊1');
  });

  it('puts an Add emoji button beside the reply field', () => {
    const html = threadHtml(threadOf(docs), { ...opts, open: true });
    expect(html).toMatch(/data-act="emoji-insert"[^>]*aria-label="Add emoji"[^]*class="send"/);
  });

  it('keeps any stored reaction on read and escapes it wherever it prints', () => {
    const html = threadHtml(threadOf([...docs, rx('x5', 'bo@example.com', '<i>x</i>', 't')]), opts);
    expect(html).toContain('<span class="e">&lt;i&gt;x&lt;/i&gt;</span>1');
    expect(html).not.toContain('<i>x</i>');
    const page = threadHtml(
      threadOf([doc('p', 0, { reaction: '<b>hi</b>', text: '', selector: 'p', quote: 'q' })]),
      opts,
    );
    expect(page).toContain(
      'aria-label="Reacted &lt;b&gt;hi&lt;/b&gt;">&lt;b&gt;hi&lt;/b&gt;</span>',
    );
    expect(page).not.toContain('<b>hi</b>');
  });

  it('freezes the chips on a deleted thread', () => {
    const html = threadHtml(threadOf([{ ...docs[0]!, deleted: true }, ...docs.slice(1)]), {
      ...opts,
      open: true,
    });
    expect(html).not.toContain('data-act="react"');
    expect(html).toContain('disabled');
  });

  it('renders a reaction on the page as its emoji beside the quote, with no text', () => {
    const html = threadHtml(
      threadOf([doc('p', 0, { reaction: '🔥', text: '', selector: 'p', quote: 'ships today' })]),
      opts,
    );
    expect(text(html)).toContain('🔥“ships today”');
    expect(html).not.toContain('class="tx"');
    expect(html).toContain('aria-label="Unread. ana reacted 🔥"');
  });
});

describe('panelHtml', () => {
  it('points to unread threads the active filter hides', () => {
    const threads = buildThreads({
      site: 's',
      docs: [doc('open', 0), doc('done', 1, { resolved: true })],
      seen: { open: at(3) },
      me: ME,
    });
    const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
    const html = panelHtml(
      panelView(threads, state, () => 0),
      state,
      {
        site: 's',
        picking: false,
        thread: () => opts,
      },
    );
    expect(html).toContain('data-act="filter" data-v="resolved"');
    expect(text(html)).toContain('1 unread in Resolved');
  });

  it('keeps Copy all in the footer', () => {
    const state = { open: true, scope: 'page' as const, filter: 'unread' as const, expanded: null };
    const html = panelHtml(
      panelView([], state, () => 0),
      state,
      {
        site: 's',
        picking: false,
        thread: () => opts,
      },
    );
    expect(html).toContain('data-act="copy-all"');
    expect(text(html)).toContain("You're all caught up");
  });

  it('heads each framed page on This page, and marks a thread from another site', () => {
    const of = (site: string, docs: StoredDoc[]) => buildThreads({ site, docs, seen: {}, me: ME });
    const threads = [
      ...of('s', [doc('top', 0), doc('tab', 1, { page: '/s/s/tab.html' })]),
      ...of('b', [doc('other', 2, { page: '/s/b/x.html?v=2' })]),
    ];
    const ranks: Record<string, number> = { '/': 0, '/s/s/tab.html': 1, '/s/b/x.html?v=2': 2 };
    const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
    const html = panelHtml(
      panelView(threads, state, (t) => ranks[t.page] ?? -1),
      state,
      {
        site: 's',
        picking: false,
        thread: (t) => ({ ...opts, site: t.site === 's' ? '' : t.site }),
      },
    );
    const heads = [...html.matchAll(/<div class="grp">.*?<span>(.*?)<\/span>/g)].map((m) => m[1]);
    expect(heads).toEqual(['This page', 'tab.html', 'b · x.html?v=2']);
    expect(text(html)).toContain('b #1');
    expect(text(html)).not.toContain('s #1');
  });

  it('names a framed page by its file and hash route', () => {
    const threads = buildThreads({
      site: 's',
      docs: [doc('top', 0), doc('a', 1, { page: '/s/s/app.html?v=2#/campaigns' })],
      seen: {},
      me: ME,
    });
    const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
    const html = panelHtml(
      panelView(threads, state, (t) => (t.page === '/' ? 0 : 1)),
      state,
      { site: 's', picking: false, thread: () => opts },
    );
    const heads = [...html.matchAll(/<div class="grp">.*?<span>(.*?)<\/span>/g)].map((m) => m[1]);
    expect(heads).toEqual(['This page', 'app.html?v=2#/campaigns']);
  });

  it('offers a whole-page comment beside Comment', () => {
    const state = { open: true, scope: 'page' as const, filter: 'open' as const, expanded: null };
    const html = panelHtml(
      panelView([], state, () => 0),
      state,
      {
        site: 's',
        picking: false,
        thread: () => opts,
      },
    );
    expect(html).toContain('data-act="page-comment"');
    expect(text(html)).toContain('On this page');
  });
});

describe('menuHead', () => {
  it('counts the threads that are open and unread', () => {
    const threads = buildThreads({
      site: 's',
      docs: [doc('a', 0), doc('b', 1), doc('c', 2, { resolved: true })],
      seen: { b: at(5) },
      me: ME,
    });
    expect(menuHead('s', threads)).toBe('s · 2 open · 2 unread');
  });
});
