import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { submitComment, type NewComment } from '../src/plugins/comments/compose';
import { siteComments } from '../src/plugins/comments/site-comments';

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

let calls: Call[];
let store: Map<string, string>;
let holdActions: Promise<void> | null;
let failActions: boolean;
/** Reads of `path` that answer `docs` once `until` settles, each taken by one read in order. */
let holds: { path: string; until: Promise<void>; docs: unknown[] }[];
let sockets: FakeSocket[];
let page: EventTarget & { visibilityState: string };

/** The browser WebSocket as the room's server would drive it. */
class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  accept() {
    this.onopen?.();
  }
  drop() {
    this.closed = true;
    this.onclose?.();
  }
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

beforeEach(() => {
  calls = [];
  store = new Map();
  holdActions = null;
  failActions = false;
  holds = [];
  sockets = [];
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { protocol: 'http:', host: 'brisk.test' });
  vi.stubGlobal('document', page);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, headers: { ...(init.headers as Record<string, string>) }, body });
    if (method === 'POST') {
      if (holdActions) await holdActions;
      if (failActions) return new Response('down', { status: 503 });
      return Response.json({ result: { id: 'c1', createdAt: '2026-11-11T00:00:00.000Z' } });
    }
    const held = holds.findIndex((h) => url.startsWith(h.path));
    if (held >= 0) {
      const { until, docs } = holds.splice(held, 1)[0]!;
      await until;
      return Response.json({ docs });
    }
    return Response.json({ docs: [] });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = (site: string) =>
  siteComments(site, {
    me: Promise.resolve({ email: 'tom@example.com', name: 'Tom' }),
    changed: () => {},
  });
const settle = () => new Promise((r) => setTimeout(r, 0));
const posts = () => calls.filter((c) => c.method === 'POST');
/** Holds the next read of `path` until the returned release runs. */
const hold = (path: string, docs: unknown[]) => {
  let release!: () => void;
  holds.push({ path, until: new Promise((r) => (release = r)), docs });
  return () => release();
};

describe('siteComments', () => {
  it('reads the comments and the read state of its own site', async () => {
    const s = open('inner');
    await s.loaded;
    await settle();
    const reads = calls.filter((c) => c.method === 'GET');
    expect(reads.map((c) => c.url.split('?')[0])).toEqual(
      expect.arrayContaining(['/api/db/_plugin:comments', '/api/db/_plugin:comments:seen']),
    );
    for (const c of reads) expect(c.headers['x-brisk-site']).toBe('inner');
  });

  it('sends every action to its own site, whatever site the caller passes', async () => {
    const s = open('inner');
    await s.act('reply', { id: 't1', text: 'hi', site: 'outer' });
    expect(posts()).toHaveLength(1);
    expect(posts()[0]!.url).toBe('/api/plugins/comments/actions/reply');
    expect(posts()[0]!.body).toEqual({ args: { id: 't1', text: 'hi', site: 'inner' } });
  });
});

describe('submitComment', () => {
  const at: NewComment = {
    page: '/pricing.html#/plans',
    route: '#/plans',
    anchor: {
      kind: 'text',
      selector: 'main > h1',
      quote: { exact: 'Pro plan', prefix: 'The ', suffix: ' costs' },
      point: { x: 0.25, y: 0.5 },
    },
    label: 'Heading “Pro plan”',
    textSnippet: 'The Pro plan costs $10',
    html: '<h1>The Pro plan costs $10</h1>',
  };
  const composer = (text: string) => ({
    field: { value: text },
    bar: { send: { disabled: false }, cancel: { disabled: false } },
  });
  const creates = () => posts().filter((c) => c.url.endsWith('/actions/create'));

  it('posts one create with the anchor fields, however often it is submitted in flight', async () => {
    const s = open('inner');
    const { field, bar } = composer('  make it bigger ');
    const post = (args: Record<string, string>) => s.act('create', args);
    let release!: () => void;
    holdActions = new Promise((r) => (release = r));
    const first = submitComment(field, bar, post, at);
    const second = submitComment(field, bar, post, at);
    expect(bar.send.disabled).toBe(true);
    release();
    expect([await first, await second]).toEqual(['posted', 'skipped']);
    expect(creates()).toHaveLength(1);
    expect(creates()[0]!.body).toEqual({
      args: {
        text: 'make it bigger',
        page: '/pricing.html#/plans',
        route: '#/plans',
        selector: 'main > h1',
        quote: 'Pro plan',
        quotePrefix: 'The ',
        quoteSuffix: ' costs',
        point: '0.2500,0.5000',
        label: 'Heading “Pro plan”',
        textSnippet: 'The Pro plan costs $10',
        html: '<h1>The Pro plan costs $10</h1>',
        site: 'inner',
      },
    });
  });

  it('keeps the text and lets it be sent again when the post fails', async () => {
    const s = open('inner');
    const { field, bar } = composer('make it bigger');
    const post = (args: Record<string, string>) => s.act('create', args);
    failActions = true;
    expect(await submitComment(field, bar, post, at)).toBe('failed');
    expect(field.value).toBe('make it bigger');
    expect(bar.send.disabled).toBe(false);
    failActions = false;
    expect(await submitComment(field, bar, post, at)).toBe('posted');
    expect(creates()).toHaveLength(2);
  });

  it('cannot be cancelled while the post is in flight, and can once it settles', async () => {
    const s = open('inner');
    const post = (args: Record<string, string>) => s.act('create', args);
    for (const fail of [false, true]) {
      const { field, bar } = composer('make it bigger');
      failActions = fail;
      let release!: () => void;
      holdActions = new Promise((r) => (release = r));
      const sent = submitComment(field, bar, post, at);
      expect(bar.cancel.disabled).toBe(true);
      release();
      expect(await sent).toBe(fail ? 'failed' : 'posted');
      expect(bar.cancel.disabled).toBe(false);
    }
  });
});

describe('siteComments live socket', () => {
  const SUBS = ['_plugin:comments', '_plugin:comments:seen', '_plugin:comments:agent'].map(
    (collection) => ({ t: 'db:sub', collection }),
  );
  const LIST = '/api/db/_plugin:comments?';
  const OLDER = {
    id: 'c1',
    text: 'make the heading bigger',
    createdAt: '2026-11-28T00:00:00.000Z',
  };
  const REPLY = {
    t: 'db',
    collection: '_plugin:comments',
    event: 'create',
    doc: { id: 'c9', text: 'done, see the new heading', createdAt: '2026-11-29T00:00:00.000Z' },
  };
  const listReads = () => calls.filter((c) => c.url.startsWith(LIST));
  const watched = async (site = 'inner') => {
    const s = open(site);
    await s.loaded;
    s.watch(true);
    return s;
  };
  const failThreeDials = async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await watched();
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(500);
    sockets[1]!.drop();
    await vi.advanceTimersByTimeAsync(1000);
    sockets[2]!.drop();
    await vi.advanceTimersByTimeAsync(60_000);
    return s;
  };

  it('shows a comment pushed on the socket without fetching', async () => {
    const s = await watched();
    expect(sockets.map((w) => w.url)).toEqual(['ws://brisk.test/api/ws?site=inner']);
    sockets[0]!.accept();
    await settle();
    expect(s.live()).toBe(true);
    const before = calls.length;
    sockets[0]!.push({
      t: 'db',
      collection: '_plugin:comments',
      event: 'create',
      doc: { id: 'c9', text: 'done, see the new heading', createdAt: '2026-11-29T00:00:00.000Z' },
    });
    expect(s.threads().map((x) => x.text)).toContain('done, see the new heading');
    expect(calls).toHaveLength(before);
  });

  it('subscribes again and re-reads the list each time the socket opens', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await watched();
    sockets[0]!.accept();
    expect(sockets[0]!.sent).toEqual(SUBS);
    sockets[0]!.drop();
    expect(s.live()).toBe(false);
    calls = [];
    await vi.advanceTimersByTimeAsync(500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.accept();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets[1]!.sent).toEqual(SUBS);
    expect(listReads()).toHaveLength(1);
    expect(s.live()).toBe(true);
  });

  it('stops dialing after three dials that close before they open', async () => {
    const s = await failThreeDials();
    expect(sockets).toHaveLength(3);
    expect(s.live()).toBe(false);
  });

  it('keeps dialing through an outage once the socket has opened', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await watched();
    sockets[0]!.accept();
    sockets[0]!.drop();
    for (let i = 1; i <= 5; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sockets).toHaveLength(i + 1);
      sockets[i]!.drop();
    }
    await vi.advanceTimersByTimeAsync(15_000);
    expect(sockets).toHaveLength(7);
  });

  it('waits longer before each dial while sockets close as soon as they open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await watched();
    /** Ms from the last socket's close until the next dial. */
    const nextDial = async (openFor: number) => {
      const n = sockets.length;
      sockets[n - 1]!.accept();
      await vi.advanceTimersByTimeAsync(openFor);
      sockets[n - 1]!.drop();
      let ms = 0;
      while (sockets.length === n && ms < 60_000) {
        await vi.advanceTimersByTimeAsync(100);
        ms += 100;
      }
      return ms;
    };
    expect([await nextDial(0), await nextDial(0), await nextDial(0), await nextDial(0)]).toEqual([
      500, 1000, 2000, 4000,
    ]);
    expect(await nextDial(10_000)).toBe(500);
  });

  it('keeps a comment pushed while a list read is in flight once that read lands', async () => {
    const s = await watched();
    const release = hold(LIST, [OLDER]);
    sockets[0]!.accept();
    sockets[0]!.push(REPLY);
    release();
    await settle();
    expect(s.threads().map((x) => x.text)).toEqual(
      expect.arrayContaining(['make the heading bigger', 'done, see the new heading']),
    );
  });

  it('keeps a heartbeat pushed while a heartbeat read is in flight once that read lands', async () => {
    const s = await watched();
    const release = hold('/api/db/_plugin:comments:agent?', []);
    sockets[0]!.accept();
    const beat = { id: 'claude', createdAt: '2026-11-29T00:00:00.000Z' };
    sockets[0]!.push({ t: 'db', collection: '_plugin:comments:agent', event: 'update', doc: beat });
    release();
    await settle();
    expect(calls.filter((c) => c.url.startsWith('/api/db/_plugin:comments:agent?'))).toHaveLength(
      2,
    );
    expect(s.beats().get('claude')).toEqual(beat);
  });

  it('re-reads the list when the site comes back on screen, not when first shown', async () => {
    const s = open('inner');
    await s.loaded;
    calls = [];
    s.watch(true);
    expect(listReads()).toHaveLength(0);
    s.watch(false);
    s.watch(true);
    expect(listReads()).toHaveLength(1);
  });

  it('dials again when the tab becomes visible after it stopped', async () => {
    await failThreeDials();
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(sockets).toHaveLength(3);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(sockets).toHaveLength(4);
  });

  it('closes the socket and stops redialing when the site leaves the screen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await watched();
    sockets[0]!.accept();
    s.watch(false);
    expect(sockets[0]!.closed).toBe(true);
    expect(s.live()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });

  it.each([
    ['first', 'before either lands'],
    ['first', 'between the two'],
    ['second', 'before either lands'],
    ['second', 'between the two'],
  ])(
    'keeps a comment pushed during two overlapping list reads, the %s landing first, pushed %s',
    async (firstLands, when) => {
      const s = await watched();
      sockets[0]!.accept();
      await settle();
      const releases = [hold(LIST, [OLDER]), hold(LIST, [OLDER])];
      void s.refresh();
      void s.refresh();
      if (firstLands === 'second') releases.reverse();
      if (when === 'before either lands') sockets[0]!.push(REPLY);
      releases[0]!();
      await settle();
      if (when === 'between the two') sockets[0]!.push(REPLY);
      releases[1]!();
      await settle();
      expect(holds).toHaveLength(0);
      expect(s.threads().map((x) => x.text)).toEqual(
        expect.arrayContaining(['make the heading bigger', 'done, see the new heading']),
      );
    },
  );

  it('re-reads the list after an action only while the socket is not open', async () => {
    const s = await watched();
    calls = [];
    await s.act('reply', { id: 'c1', text: 'hi' });
    await settle();
    expect(listReads()).toHaveLength(1);
    sockets[0]!.accept();
    await settle();
    calls = [];
    await s.act('reply', { id: 'c1', text: 'hi again' });
    await settle();
    expect(listReads()).toHaveLength(0);
  });

  it('neither re-reads nor dials again when a watched site is watched again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = await watched();
    sockets[0]!.accept();
    await vi.advanceTimersByTimeAsync(0);
    calls = [];
    s.watch(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it('neither re-reads nor dials again when a stopped site is watched again', async () => {
    const s = await failThreeDials();
    calls = [];
    s.watch(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(3);
    expect(calls).toHaveLength(0);
  });

  it('does not dial while the tab is hidden, and dials when it becomes visible', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await watched();
    sockets[0]!.accept();
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(sockets).toHaveLength(1);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(sockets).toHaveLength(2);
    for (let i = 1; i <= 4; i++) {
      sockets[i]!.drop();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sockets).toHaveLength(i + 2);
    }
  });
});
