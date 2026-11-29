import { beforeEach, describe, expect, it, vi } from 'vitest';
import { oldDrafts } from '../src/plugins/comments/old-drafts';

let store: Map<string, string>;
let posted: { site: string; args: Record<string, string> }[];
let down: Set<string>;

beforeEach(() => {
  store = new Map();
  posted = [];
  down = new Set();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  });
});

const draft = (id: string, extra: Record<string, string> = {}) => ({
  id,
  text: `fix ${id}`,
  page: '/pricing.html',
  selector: 'main > h1',
  quote: 'Pro plan',
  quotePrefix: 'The ',
  quoteSuffix: ' costs',
  label: 'Heading',
  textSnippet: 'The Pro plan costs',
  html: '<h1>The Pro plan costs</h1>',
  createdAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});
const saved = (site: string, ...drafts: ReturnType<typeof draft>[]) =>
  store.set(`brisk:comments:${site}:drafts`, JSON.stringify(drafts));
const left = (site: string) =>
  JSON.parse(store.get(`brisk:comments:${site}:drafts`) ?? '[]').map((d: { id: string }) => d.id);
const notice = () =>
  oldDrafts(
    () => [
      { site: 'inner', page: '/pricing.html' },
      { site: 'outer', page: '/' },
    ],
    async (site, args) => {
      if (down.has(args.text!)) throw new Error('503');
      posted.push({ site, args });
    },
  );
const text = (html: string) => html.replace(/<[^>]+>/g, ' ');

describe('oldDrafts', () => {
  it('counts the drafts of the sites on screen, and shows nothing without any', () => {
    expect(notice().html()).toBe('');
    saved('inner', draft('a'), draft('b'));
    saved('outer', draft('c'));
    saved('elsewhere', draft('d'));
    const n = notice();
    expect(n.count()).toBe(3);
    expect(text(n.html())).toContain('3 unsent comments from an older version');
  });

  it('lists each one read-only, with its page when it is not on screen', () => {
    saved('inner', draft('a'), draft('b', { page: '/faq.html', text: 'ask <b>@agent</b>' }));
    saved('outer', draft('c', { page: '/' }));
    const lines = [
      ...notice()
        .html()
        .matchAll(/<li>(.*?)<\/li>/g),
    ].map((m) => text(m[1]!).trim());
    expect(lines).toEqual(['fix a', 'ask &lt;b&gt;@agent&lt;/b&gt;  /faq.html', 'fix c']);
    expect(notice().html()).not.toMatch(/<li>[^]*data-act/);
  });

  it('Publish all posts each as publish did and keeps only the ones that failed', async () => {
    saved('inner', draft('a', { route: '#/plans' }), draft('b'));
    saved('outer', draft('c'));
    down.add('fix b');
    const n = notice();
    expect(await n.publish()).toEqual({ posted: 2, failed: 1 });
    expect(posted.map((p) => [p.site, p.args.text])).toEqual([
      ['inner', 'fix a'],
      ['outer', 'fix c'],
    ]);
    expect(posted[0]!.args).toEqual({
      text: 'fix a',
      page: '/pricing.html',
      route: '#/plans',
      selector: 'main > h1',
      quote: 'Pro plan',
      quotePrefix: 'The ',
      quoteSuffix: ' costs',
      label: 'Heading',
      textSnippet: 'The Pro plan costs',
      html: '<h1>The Pro plan costs</h1>',
    });
    expect(posted[1]!.args).not.toHaveProperty('route');
    expect(left('inner')).toEqual(['b']);
    expect(left('outer')).toEqual([]);
    expect(n.count()).toBe(1);
  });

  it('posts each once when Publish all is clicked again while it runs', async () => {
    saved('inner', draft('a'));
    const n = notice();
    await Promise.all([n.publish(), n.publish()]);
    expect(posted).toHaveLength(1);
  });

  it('Discard all asks for a second click, then clears them', () => {
    saved('inner', draft('a'));
    saved('outer', draft('c'));
    const n = notice();
    expect(n.discard()).toBe(false);
    expect(n.count()).toBe(2);
    expect(text(n.html())).toContain('Click again to discard');
    expect(n.discard()).toBe(true);
    expect(n.count()).toBe(0);
    expect(store.size).toBe(0);
  });

  it('forgets the first Discard click after any other action', () => {
    saved('inner', draft('a'));
    const n = notice();
    n.discard();
    expect(n.disarm()).toBe(true);
    expect(n.discard()).toBe(false);
    expect(n.count()).toBe(1);
  });
});
