import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';
import { createApp } from '../src/app';
import type { AppEnv } from '../src/env';
import { buildCloudflarePlatform } from '../src/platform/cloudflare/platform';
import { comments } from '../src/plugins/comments';
import { listUsers, recordUser } from '../src/users';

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

const SITES = ['tagsite', 'inboxa', 'inboxb', 'claudesite', 'claudewait', 'anysite'];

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
    expect(emails).toContain('dev@localhost');
    expect(emails).toContain('bob@team.com');
    expect(users.every((u) => typeof u.lastSeen === 'string')).toBe(true);
  });

  it('never records the visitor or the CI token, and lowercases emails', async () => {
    const db = platform().db;
    await recordUser(db, { email: 'visitor', name: 'Visitor' });
    await recordUser(db, { email: 'ci@brisk', name: 'CI' });
    await recordUser(db, { email: 'Eve@Team.com', name: 'Eve' });
    const emails = (await listUsers(db)).map((u) => u.email);
    expect(emails).not.toContain('visitor');
    expect(emails).not.toContain('ci@brisk');
    expect(emails).toContain('eve@team.com');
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
