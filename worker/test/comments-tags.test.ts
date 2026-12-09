import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { createApp } from '../src/app';
import type { AppEnv } from '../src/env';
import { buildCloudflarePlatform } from '../src/platform/cloudflare/platform';
import { comments, COMMENTS } from '../src/plugins/comments';
import {
  loadSiteMentions,
  mentionsOn,
  parseMentionItems,
} from '../src/plugins/comments/mention-ui';
import { recordUser, searchUsers } from '../src/users';

const cfMake = (c: Context<AppEnv>) => buildCloudflarePlatform(c.env, c.executionCtx);
const app = createApp(cfMake, undefined, [comments]);
const cc = async (path: string, init?: RequestInit) => {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(`http://localhost${path}`, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
};

const platform = () => buildCloudflarePlatform(env, createExecutionContext());
const as = (email: string, name = email.split('@')[0]!) => ({
  platform: platform(),
  user: { email, name },
  publish: vi.fn(),
});
type Doc = Record<string, unknown> & { id: string };
const run = (email: string, action: string, args: Record<string, string>) =>
  comments.actions![action]!.handler(as(email), args) as Promise<unknown>;

const SITES = [
  'tagsite',
  'inboxa',
  'inboxb',
  'inboxold',
  'inboxbusy',
  'elsefar',
  'elsenear',
  'claudesite',
  'claudewait',
  'anysite',
];

beforeAll(async () => {
  for (const site of SITES) {
    const form = new FormData();
    form.append('files', new File(['<h1>x</h1>'], 'index.html', { type: 'text/html' }));
    await cc(`/api/deploy/${site}`, { method: 'POST', body: form });
  }
  for (const email of [
    'alice@team.com',
    'alice@other.com',
    'bob@team.com',
    'carol@team.com',
    'dana@team.com',
    'erin@team.com',
  ])
    await recordUser(platform().db, { email, name: email.split('@')[0]! });
});

describe('user list', () => {
  it('records whoever makes a request and lists everyone by name', async () => {
    await cc('/api/me');
    const res = await cc('/api/users');
    expect(res.status).toBe(200);
    const { users } = await res.json<{ users: { email: string; lastSeen: string }[] }>();
    const emails = users.map((u) => u.email);
    expect(users.length).toBeLessThanOrEqual(20);
    expect(emails).toContain('dev@localhost');
    expect(emails).toContain('bob@team.com');
    expect(users.every((u) => typeof u.lastSeen === 'string')).toBe(true);
  });

  it('never records the visitor or the CI token, and lowercases emails', async () => {
    const db = platform().db;
    await recordUser(db, { email: 'visitor', name: 'Visitor' });
    await recordUser(db, { email: 'ci@brisk', name: 'CI' });
    await recordUser(db, { email: 'Eve@Team.com', name: 'Eve' });
    const emails = (await searchUsers(db, { limit: 100 })).users.map((u) => u.email);
    expect(emails).not.toContain('visitor');
    expect(emails).not.toContain('ci@brisk');
    expect(emails).toContain('eve@team.com');
  });
});

describe('people search', () => {
  type Page = { users: { email: string; handle: string; picture?: string }[]; next: string | null };
  const get = async (query: string) => (await cc(`/api/users?${query}`)).json<Page>();

  beforeAll(async () => {
    const db = platform().db;
    for (const [email, name] of [
      ['sam.lee@team.com', 'Samantha Lee'],
      ['sam@other.com', 'Sam Other'],
      ['tamsin@team.com', 'Tamsin Ray'],
      ['mosa@team.com', 'Mo Saunders'],
    ] as const)
      await recordUser(db, { email, name, picture: `https://pics.example/${name[0]}.png` });
  });

  it('ranks an exact handle, then prefixes, then letters in order', async () => {
    const { users } = await get('q=sam');
    const emails = users.map((u) => u.email);
    expect(emails.slice(0, 2)).toEqual(['sam@other.com', 'sam.lee@team.com']);
    // "mosa@" holds s, a, m in order: a fuzzy match, ranked after the prefixes.
    expect(emails).toContain('mosa@team.com');
    expect(emails.indexOf('mosa@team.com')).toBeGreaterThan(1);
    expect((await get('q=tmsn')).users.map((u) => u.email)).toEqual(['tamsin@team.com']);
    expect((await get('q=zzzz')).users).toEqual([]);
  });

  it('pages with a cursor until next is null, with no row twice', async () => {
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 20; i++) {
      const page = await get(`limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      expect(page.users.length).toBeLessThanOrEqual(2);
      seen.push(...page.users.map((u) => u.email));
      if (!page.next) break;
      cursor = page.next;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(
      expect.arrayContaining(['bob@team.com', 'tamsin@team.com', 'sam@other.com']),
    );
    expect((await cc('/api/users?cursor=nope')).status).toBe(400);
    expect((await get('limit=5000')).users.length).toBeLessThanOrEqual(100);
  });

  it('gives each person a handle: the local part only when no one else has it', async () => {
    const { users } = await get('q=alice');
    expect(users.map((u) => u.handle).sort()).toEqual(['alice@other.com', 'alice@team.com']);
    expect((await get('q=tamsin')).users[0]).toMatchObject({
      handle: 'tamsin',
      picture: 'https://pics.example/T.png',
    });
  });
});

describe('mentions on comments', () => {
  it('stores who the text tags, resolving short handles only when unambiguous', async () => {
    const doc = (await run('dana@team.com', 'create', {
      site: 'tagsite',
      text: '@bob and @alice@other.com, ask @claude or @agent. Not @alice, not mail x@bob.com, not @nobody.',
    })) as Doc;
    expect(doc.mentions).toEqual(['bob@team.com', 'alice@other.com', 'claude', 'agent']);
  });

  it('posts a reply as Claude, labelled with the person whose session sent it', async () => {
    const top = (await run('dana@team.com', 'create', {
      site: 'tagsite',
      text: 'hi @claude',
    })) as Doc;
    const reply = (await run('bob@team.com', 'reply', {
      site: 'tagsite',
      id: top.id,
      text: 'done',
      as: 'claude',
    })) as Doc;
    expect(reply).toMatchObject({
      agent: 'claude',
      createdBy: 'Claude',
      createdByEmail: 'claude',
      onBehalfOf: 'bob@team.com',
      onBehalfOfName: 'bob',
    });
    const codex = (await run('bob@team.com', 'reply', {
      site: 'tagsite',
      id: top.id,
      text: 'also done',
      as: 'codex',
    })) as Doc;
    expect(codex).toMatchObject({ agent: 'codex', createdBy: 'Codex', createdByEmail: 'codex' });
    await expect(
      run('bob@team.com', 'reply', { site: 'tagsite', id: top.id, text: 'x', as: 'agent' }),
    ).rejects.toThrow('unknown as');
  });
});

describe('mentions inbox', () => {
  it('lists mentions of me from every site, unread until I open the thread', async () => {
    const a = (await run('bob@team.com', 'create', { site: 'inboxa', text: '@carol look' })) as Doc;
    const b = (await run('dana@team.com', 'create', { site: 'inboxb', text: 'top' })) as Doc;
    await run('dana@team.com', 'reply', { site: 'inboxb', id: b.id, text: 'cc @carol' });
    await run('carol@team.com', 'create', { site: 'inboxa', text: 'note to self @carol' });

    type Row = { site: string; threadId: string; author: string; unread: boolean };
    const before = (await run('carol@team.com', 'mentions', {})) as Row[];
    expect(before.map((r) => r.site).sort()).toEqual(['inboxa', 'inboxb']);
    expect(before.find((r) => r.site === 'inboxb')).toMatchObject({ threadId: b.id, unread: true });

    await run('carol@team.com', 'seen', { site: 'inboxa', id: a.id });
    const after = (await run('carol@team.com', 'mentions', {})) as Row[];
    expect(after.find((r) => r.site === 'inboxa')!.unread).toBe(false);
    expect(after.find((r) => r.site === 'inboxb')!.unread).toBe(true);

    const onA = (await run('carol@team.com', 'mentions', { site: 'inboxa' })) as Row[];
    expect(onA.map((r) => [r.site, r.threadId, r.unread])).toEqual([['inboxa', a.id, false]]);
  });

  it("lists a site's mentions with site, even under 200 newer ones elsewhere", async () => {
    const old = (await run('bob@team.com', 'create', {
      site: 'inboxold',
      text: '@dana an old one',
    })) as Doc;
    const db = platform().db;
    const later = Date.now() + 60_000;
    const insert = db.prepare(
      'INSERT INTO docs (site, collection, id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    await db.batch(
      Array.from({ length: 200 }, (_, i) => {
        const at = new Date(later + i * 1000).toISOString();
        const data = {
          text: `@dana busy ${i}`,
          createdByEmail: 'bob@team.com',
          mentions: ['dana@team.com'],
        };
        return insert.bind('inboxbusy', COMMENTS, `busy${i}`, JSON.stringify(data), at, at);
      }),
    );

    type Row = { site: string; id: string; unread: boolean };
    const all = (await run('dana@team.com', 'mentions', {})) as Row[];
    expect(all).toHaveLength(200);
    expect(all.every((r) => r.site === 'inboxbusy')).toBe(true);

    const onOld = (await run('dana@team.com', 'mentions', { site: 'inboxold' })) as Row[];
    expect(onOld.map((r) => [r.site, r.id, r.unread])).toEqual([['inboxold', old.id, true]]);
    await run('dana@team.com', 'seen', { site: 'inboxold', id: old.id });
    const read = (await run('dana@team.com', 'mentions', { site: 'inboxold' })) as Row[];
    expect(read[0]!.unread).toBe(false);
  });

  it('counts an older mention on another site under 200 newer ones on this site', async () => {
    const far = (await run('bob@team.com', 'create', {
      site: 'elsefar',
      text: '@erin on the other site',
    })) as Doc;
    const db = platform().db;
    const later = Date.now() + 600_000;
    const insert = db.prepare(
      'INSERT INTO docs (site, collection, id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    await db.batch(
      Array.from({ length: 200 }, (_, i) => {
        const at = new Date(later + i * 1000).toISOString();
        const data = {
          text: `@erin ${i}`,
          createdByEmail: 'bob@team.com',
          mentions: ['erin@team.com'],
        };
        return insert.bind('elsenear', COMMENTS, `near${i}`, JSON.stringify(data), at, at);
      }),
    );
    // What the widget on elsenear loads.
    const load = async (args: Record<string, string>) =>
      parseMentionItems(await run('erin@team.com', 'mentions', args));
    const items = await loadSiteMentions(load, 'elsenear', null);
    const tab = mentionsOn(items!, 'elsenear');
    expect(tab.here).toHaveLength(200);
    expect(tab.elsewhere).toEqual({ total: 1, unread: 1 });

    type Row = { site: string; id: string };
    const notNear = (await run('erin@team.com', 'mentions', { notSite: 'elsenear' })) as Row[];
    expect(notNear.map((r) => [r.site, r.id])).toEqual([['elsefar', far.id]]);
  });
});

describe('agent listen loop', () => {
  const listen = (site: string, wait = '0', agent = 'claude') =>
    run('bob@team.com', 'listen', { site, agent, wait }) as Promise<string>;

  it('returns only threads where a person spoke last after an @claude tag', async () => {
    const site = 'claudesite';
    await run('dana@team.com', 'create', { site, text: 'no tag here' });
    expect(await listen(site)).toBe('');

    const t = (await run('dana@team.com', 'create', {
      site,
      text: '@claude fix the heading',
    })) as Doc;
    expect(await listen(site)).toContain(`[${t.id}]`);

    await run('bob@team.com', 'reply', { site, id: t.id, text: 'fixed', as: 'claude' });
    expect(await listen(site)).toBe('');

    // Claude follows the thread: a reply with no new tag still needs an answer.
    await run('dana@team.com', 'reply', { site, id: t.id, text: 'now make it blue' });
    expect(await listen(site)).toContain('now make it blue');

    await run('dana@team.com', 'resolve', { site, id: t.id });
    expect(await listen(site)).toBe('');
  });

  it('lists a thread only for the agents it tagged', async () => {
    const site = 'claudesite';
    const t = (await run('dana@team.com', 'create', { site, text: '@codex look' })) as Doc;
    expect(await listen(site, '0', 'codex')).toContain(`[${t.id}]`);
    expect(await listen(site, '0', 'codex')).toContain('Reply as Codex:');
    expect(await listen(site, '0', 'claude')).not.toContain(`[${t.id}]`);
    await expect(listen(site, '0', 'agent')).rejects.toThrow('unknown agent');
    await run('dana@team.com', 'resolve', { site, id: t.id });
  });

  it('gives an @agent thread to the first session that asks, and only to it', async () => {
    const site = 'anysite';
    const t = (await run('dana@team.com', 'create', { site, text: '@agent anyone?' })) as Doc;
    expect(await listen(site, '0', 'gemini')).toContain(`[${t.id}]`);
    expect(await listen(site, '0', 'codex')).toBe('');
    // The claim holds across polls for its own session.
    expect(await listen(site, '0', 'gemini')).toContain(`[${t.id}]`);
    await run('bob@team.com', 'reply', { site, id: t.id, text: 'on it', as: 'gemini' });
    await run('dana@team.com', 'reply', { site, id: t.id, text: 'thanks, one more thing' });
    expect(await listen(site, '0', 'codex')).toBe('');
    expect(await listen(site, '0', 'gemini')).toContain('one more thing');
  });

  it('keeps a heartbeat so the widget can tell Claude is listening', async () => {
    await listen('claudesite');
    const res = await cc('/api/db/_plugin:comments:agent/claude', {
      headers: { 'x-brisk-site': 'claudesite' },
    });
    expect(await res.json()).toMatchObject({ by: 'bob', byEmail: 'bob@team.com' });
  });

  it('holds the request until work arrives, then returns it', async () => {
    const site = 'claudewait';
    const started = Date.now();
    const pending = listen(site, '10');
    await new Promise((r) => setTimeout(r, 300));
    await run('dana@team.com', 'create', { site, text: '@claude hello' });
    expect(await pending).toContain('@claude hello');
    expect(Date.now() - started).toBeLessThan(8_000);
  });
});
