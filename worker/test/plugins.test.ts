import { SELF, createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { DocStore } from '../src/docs';
import { buildCloudflarePlatform } from '../src/platform/cloudflare/platform';
import type { AppEnv } from '../src/env';
import type { Context } from 'hono';
import { comments } from '../src/plugins/comments';
import { resolveEnabled, withMandatory } from '../src/plugins/resolve';
import { toManifest, type Plugin } from '../src/plugins/types';

const cfMake = (c: Context<AppEnv>) => buildCloudflarePlatform(c.env, c.executionCtx);

const p = (id: string, requirement: Plugin['requirement']): Plugin => ({
  id,
  name: id,
  description: `${id} plugin`,
  requirement,
});

const registry: Plugin[] = [p('mand', 'mandatory'), p('def', 'default'), p('opt', 'optional')];

describe('resolveEnabled', () => {
  it('applies requirement defaults when nothing is requested', () => {
    expect(resolveEnabled(registry, {}).sort()).toEqual(['def', 'mand']);
  });

  it('lets requests toggle default/optional but never mandatory', () => {
    expect(resolveEnabled(registry, { mand: false, def: false, opt: true }).sort()).toEqual([
      'mand',
      'opt',
    ]);
  });

  it('ignores unknown requested ids', () => {
    expect(resolveEnabled(registry, { ghost: true }).sort()).toEqual(['def', 'mand']);
  });
});

describe('withMandatory', () => {
  it('folds mandatory ids into a stored set, keeping the rest', () => {
    expect(withMandatory(registry, []).sort()).toEqual(['mand']);
    expect(withMandatory(registry, ['opt']).sort()).toEqual(['mand', 'opt']);
  });

  it('is idempotent when mandatory is already present', () => {
    expect(withMandatory(registry, ['mand', 'def']).sort()).toEqual(['def', 'mand']);
  });
});

describe('toManifest', () => {
  it('drops handlers and fills action defaults', () => {
    const plugin: Plugin = {
      id: 'echo',
      name: 'Echo',
      description: 'test',
      requirement: 'default',
      widget: true,
      actions: {
        say: {
          summary: 'echo it back',
          args: [{ name: 'message', required: true }],
          render: 'text',
          handler: async (_ctx, args) => args.message,
        },
      },
    };
    const manifest = toManifest(plugin);
    expect(manifest.actions.say).toEqual({
      summary: 'echo it back',
      args: [{ name: 'message', required: true }],
      render: 'text',
    });
    expect('handler' in manifest.actions.say).toBe(false);
    expect(manifest.widget).toBe(true);
  });
});

describe('enablement persists per site', () => {
  const deploy = (name: string, plugins?: Record<string, boolean>) => {
    const form = new FormData();
    form.append('files', new File(['<h1>x</h1>'], 'index.html', { type: 'text/html' }));
    return SELF.fetch(`http://localhost/api/deploy/${name}`, {
      method: 'POST',
      headers: plugins ? { 'x-brisk-plugins': JSON.stringify(plugins) } : {},
      body: form,
    });
  };

  it('stores the resolved enabled set and echoes it on the site', async () => {
    // Deploy with comments explicitly OFF so the expected set is [] whether or
    // not the real registry has the (default-on) comments plugin — keeps this
    // round-trip test stable once comments is registered in Phase 2.
    const res = await deploy('plug-a', { comments: false });
    expect(res.status).toBe(200);
    expect(await res.json<{ plugins: string[] }>()).toMatchObject({ plugins: [] });

    const site = await (
      await SELF.fetch('http://localhost/api/sites/plug-a')
    ).json<{
      plugins: string[];
    }>();
    expect(site.plugins).toEqual([]);
  });
});

const fixture: Plugin = {
  id: 'echo',
  name: 'Echo',
  description: 'echoes arguments back',
  requirement: 'default',
  widget: true,
  actions: {
    say: {
      summary: 'echo a message',
      args: [{ name: 'message', required: true }],
      render: 'text',
      handler: async (_ctx, args) => `you said: ${args.message}`,
    },
  },
};

const fixtureApp = createApp(cfMake, undefined, [fixture]);
const call = (path: string, init?: RequestInit) => {
  const ctx = createExecutionContext();
  return fixtureApp
    .fetch(new Request(`http://localhost${path}`, init), env, ctx)
    .then(async (res) => {
      await waitOnExecutionContext(ctx);
      return res;
    });
};

describe('plugin API', () => {
  it('lists installed plugins', async () => {
    const res = await call('/api/plugins');
    expect(await res.json()).toEqual({
      plugins: [
        { id: 'echo', name: 'Echo', description: 'echoes arguments back', requirement: 'default' },
      ],
    });
  });

  it('serves a manifest without leaking the handler', async () => {
    const manifest = await (
      await call('/api/plugins/echo')
    ).json<{ actions: Record<string, unknown> }>();
    expect(manifest.actions.say).toMatchObject({ summary: 'echo a message', render: 'text' });
    expect(JSON.stringify(manifest)).not.toContain('handler');
  });

  it('404s an unknown plugin', async () => {
    expect((await call('/api/plugins/ghost')).status).toBe(404);
  });

  it('runs an action and returns its result', async () => {
    const res = await call('/api/plugins/echo/actions/say', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { message: 'hi' } }),
    });
    expect(await res.json()).toEqual({ result: 'you said: hi' });
  });

  it('400s a missing required argument', async () => {
    const res = await call('/api/plugins/echo/actions/say', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: {} }),
    });
    expect(res.status).toBe(400);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('message'),
    });
  });

  it('400s a site argument that is not a valid site name', async () => {
    const res = await call('/api/plugins/echo/actions/say', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { message: 'hi', site: '../Evil Name' } }),
    });
    expect(res.status).toBe(400);
    expect(await res.json<{ error: string }>()).toMatchObject({ error: 'invalid site' });
  });

  it('404s an unknown action and lists the real ones', async () => {
    const res = await call('/api/plugins/echo/actions/nope', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: {} }),
    });
    expect(res.status).toBe(404);
    expect(await res.json<{ actions: string[] }>()).toMatchObject({ actions: ['say'] });
  });
});

describe('reserved plugin collections', () => {
  const json = (method: string, body?: unknown) => ({
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it('refuses direct writes to _plugin:* but keeps reads and normal writes open', async () => {
    // A forged author must not reach the plugin's collection through the front door.
    const forged = await call('/api/db/_plugin:comments', json('POST', { createdBy: 'spoofed' }));
    expect(forged.status).toBe(403);

    // Reads stay open — the widget subscribes to the collection this way.
    expect((await call('/api/db/_plugin:comments')).status).toBe(200);

    // The guard is prefix-scoped: an ordinary collection still writes fine.
    expect((await call('/api/db/notes', json('POST', { text: 'hi' }))).status).toBe(201);
  });

  it('refuses PATCH and DELETE on _plugin:* collections', async () => {
    expect(
      (await call('/api/db/_plugin:comments/x', json('PATCH', { resolved: true }))).status,
    ).toBe(403);
    expect((await call('/api/db/_plugin:comments/x', json('DELETE'))).status).toBe(403);
  });
});

describe('mandatory plugins reach already-deployed sites', () => {
  const widget = (requirement: Plugin['requirement']): Plugin => ({
    id: 'wid',
    name: 'Wid',
    description: 'a widget plugin',
    requirement,
    widget: true,
  });

  const run = (app: ReturnType<typeof createApp>, req: Request) => {
    const ctx = createExecutionContext();
    return app.fetch(req, env, ctx).then(async (res) => {
      await waitOnExecutionContext(ctx);
      return res;
    });
  };

  it('injects a now-mandatory plugin a site deployed without', async () => {
    // Deploy while `wid` is merely optional and unrequested → stored set is [].
    const form = new FormData();
    form.append(
      'files',
      new File(['<!doctype html><html><body>x</body></html>'], 'index.html', {
        type: 'text/html',
      }),
    );
    await run(
      createApp(cfMake, undefined, [widget('optional')]),
      new Request('http://localhost/api/deploy/mand-site', { method: 'POST', body: form }),
    );

    // `wid` is mandatory now. Serving must fold it in without a re-deploy.
    const page = await run(
      createApp(cfMake, undefined, [widget('mandatory')]),
      new Request('http://localhost/s/mand-site/'),
    );
    expect(await page.text()).toContain('/_plugins/wid/widget.js');
  });
});

describe('widget injection', () => {
  const deployHtml = (name: string, html: string) => {
    const form = new FormData();
    form.append('files', new File([html], 'index.html', { type: 'text/html' }));
    form.append('files', new File(['body{}'], 'style.css', { type: 'text/css' }));
    const ctx = createExecutionContext();
    return fixtureApp
      .fetch(
        new Request(`http://localhost/api/deploy/${name}`, { method: 'POST', body: form }),
        env,
        ctx,
      )
      .then(async (res) => {
        await waitOnExecutionContext(ctx);
        return res;
      });
  };

  it('appends the enabled widget tag to HTML pages for members', async () => {
    await deployHtml('wtest', '<!doctype html><html><body><h1>hi</h1></body></html>');
    const page = await call('/s/wtest/');
    const html = await page.text();
    expect(html).toContain('<script src="/_plugins/echo/widget.js"');
    expect(html).toContain('data-brisk-site="wtest"');
    expect(html).toContain('<h1>hi</h1>');
  });

  it('does not touch non-HTML assets', async () => {
    await deployHtml('wtest2', '<!doctype html><html><body>x</body></html>');
    const css = await call('/s/wtest2/style.css');
    expect(await css.text()).toBe('body{}');
  });

  it('appends the widget when a page has no </body>', async () => {
    await deployHtml('wnobody', '<!doctype html><h1>bare</h1>');
    const html = await (await call('/s/wnobody/')).text();
    expect(html).toContain('<h1>bare</h1>');
    expect(html).toMatch(/<script src="\/_plugins\/echo\/widget\.js"[^>]*><\/script>$/);
  });

  it('matches </BODY> case-insensitively', async () => {
    await deployHtml('wupper', '<!doctype html><html><BODY>x</BODY></html>');
    const html = await (await call('/s/wupper/')).text();
    expect(html.indexOf('<script src="/_plugins/echo/')).toBeLessThan(html.indexOf('</BODY>'));
  });

  it('ignores a literal </body> inside an inline script before the real close', async () => {
    // Last-match semantics: the common hazard is a literal "</body>" in page
    // JS ahead of the real closing tag. (The inverse — literal text after the
    // real close — is a documented limit of string injection; see inject.ts.)
    await deployHtml(
      'wliteral',
      '<!doctype html><html><body><script>var x = "</body>";</script>done</body></html>',
    );
    const html = await (await call('/s/wliteral/')).text();
    expect(html).toContain('var x = "</body>";');
    expect(html).toContain('done<script src="/_plugins/echo/widget.js"');
  });

  it('splices at the right offset when case-folding changes string length', async () => {
    // 'İ'.toLowerCase() is two code units — a lowercased-copy index search
    // would land the tags one char late, splitting the closing tag.
    await deployHtml('wturkish', '<!doctype html><html><body>İİİ</body></html>');
    const html = await (await call('/s/wturkish/')).text();
    expect(html).toContain('İİİ<script src="/_plugins/echo/widget.js"');
    expect(html).toContain('</body></html>');
  });

  it('keeps an entity tag on an injected page, so a reload can be a 304', async () => {
    await deployHtml('wetag', '<!doctype html><html><body><h1>hi</h1></body></html>');
    const page = await call('/s/wetag/');
    const etag = page.headers.get('etag')!;
    // Weak: it names the stored file plus what was injected, not the bytes sent.
    expect(etag).toMatch(/^W\/"[^"]+"$/);
    expect(await page.text()).toContain('/_plugins/echo/widget.js');

    const again = await call('/s/wetag/', { headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);
    expect(again.headers.get('etag')).toBe(etag);
    expect(await again.text()).toBe('');
  });

  it('retags a page when the widgets injected into it change', async () => {
    // One deploy throughout, so the stored file and its etag never change: any
    // difference in the page's tag comes from the injected widgets alone. This
    // is the guard on the derived tag — were it blind to them, a member holding
    // the old page would be told "not modified" about the new one.
    await deployHtml('wretag', '<!doctype html><html><body><h1>hi</h1></body></html>');
    const through = async (
      registry: Plugin[] | undefined,
      headers: Record<string, string> = {},
    ) => {
      const ctx = createExecutionContext();
      const app = registry ? createApp(cfMake, undefined, registry) : fixtureApp;
      const res = await app.fetch(new Request('http://localhost/s/wretag/', { headers }), env, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    };
    const other: Plugin = {
      id: 'wid',
      name: 'Wid',
      description: 'another widget plugin',
      requirement: 'mandatory',
      widget: true,
    };

    const withEcho = (await through(undefined)).headers.get('etag')!;
    const withOther = (await through([other])).headers.get('etag')!;
    const bare = (await through([])).headers.get('etag')!;
    expect(new Set([withEcho, withOther, bare]).size).toBe(3);
    // With nothing injected the page is the stored file, under the stored tag.
    expect(bare).not.toMatch(/^W\//);

    const stale = await through([other], { 'if-none-match': withEcho });
    expect(stale.status).toBe(200);
    expect(await stale.text()).toContain('/_plugins/wid/widget.js');
  });

  it('falls back to registry defaults on a legacy site (plugins column NULL)', async () => {
    // A site from before the plugins column existed: a live deploy pointer, but
    // plugins NULL. Default-on widgets should still inject without a re-deploy.
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO sites (name, active_deploy, files, bytes, created_at, updated_at, updated_by, owner, plugins)
       VALUES ('legacyui', 'seed', 1, 1, ?, ?, 'old', NULL, NULL)`,
    )
      .bind(now, now)
      .run();
    await env.BUCKET.put(
      'deploys/legacyui/seed/index.html',
      '<!doctype html><html><body>legacy</body></html>',
      { httpMetadata: { contentType: 'text/html' } },
    );
    const html = await (await call('/s/legacyui/')).text();
    expect(html).toContain('/_plugins/echo/widget.js');

    // ...and the API reports its plugins as null (defaults resolved at serve
    // time), not [] — the latter would read as "plugins off" for a site that is
    // in fact injecting the default widget.
    const info = await (await call('/api/sites/legacyui')).json<{ plugins: string[] | null }>();
    expect(info.plugins).toBeNull();
  });

  it('respects an explicit empty set (opt-out is not treated as legacy)', async () => {
    const form = new FormData();
    form.append(
      'files',
      new File(['<!doctype html><html><body>x</body></html>'], 'index.html', {
        type: 'text/html',
      }),
    );
    const ctx = createExecutionContext();
    await fixtureApp.fetch(
      new Request('http://localhost/api/deploy/optout', {
        method: 'POST',
        headers: { 'x-brisk-plugins': JSON.stringify({ echo: false }) },
        body: form,
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const html = await (await call('/s/optout/')).text();
    expect(html).not.toContain('/_plugins/echo/widget.js');
  });
});

describe('widget auth gate', () => {
  const publicEnv = {
    ...env,
    AUTH: 'google' as const,
    VISIBILITY: 'public' as const,
    SESSION_SECRET: 'test-secret',
    DEPLOY_TOKEN: 'ci-token',
  };
  const asEnv = (authEnv: typeof env, path: string, init?: RequestInit) => {
    const ctx = createExecutionContext();
    return fixtureApp
      .fetch(new Request(`http://localhost${path}`, init), authEnv, ctx)
      .then(async (res) => {
        await waitOnExecutionContext(ctx);
        return res;
      });
  };

  it('blocks the bundle and omits the tag for signed-out visitors', async () => {
    const form = new FormData();
    form.append(
      'files',
      new File(['<!doctype html><html><body>hi</body></html>'], 'index.html', {
        type: 'text/html',
      }),
    );
    await asEnv(publicEnv, '/api/deploy/demo', {
      method: 'POST',
      headers: { authorization: 'Bearer ci-token' },
      body: form,
    });

    const visitorPage = await asEnv(publicEnv, '/s/demo/');
    expect(await visitorPage.text()).not.toContain('/_plugins/echo/widget.js');

    const bundle = await asEnv(publicEnv, '/_plugins/echo/widget.js');
    expect(bundle.status).toBe(401);
  });
});

const commentsApp = createApp(cfMake, undefined, [comments]);
const cc = (path: string, init?: RequestInit) => {
  const ctx = createExecutionContext();
  return commentsApp
    .fetch(new Request(`http://localhost${path}`, init), env, ctx)
    .then(async (res) => {
      await waitOnExecutionContext(ctx);
      return res;
    });
};
const act = async (name: string, args: Record<string, string>) =>
  (
    await cc(`/api/plugins/comments/actions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args }),
    })
  ).json<{ result: Record<string, unknown> }>();

// Actions only run against sites that exist with the plugin enabled, so every
// site the comments tests touch is deployed up front (comments is default-on,
// so a plain deploy enables it).
beforeAll(async () => {
  for (const site of [
    'csite',
    'routesite',
    'evsite',
    'nested',
    'frozen',
    'dsite',
    'rsite',
    'xsite',
    'hsite',
    'qsite',
    'seensite',
    'rxsite',
  ]) {
    const form = new FormData();
    form.append('files', new File(['<h1>x</h1>'], 'index.html', { type: 'text/html' }));
    await cc(`/api/deploy/${site}`, { method: 'POST', body: form });
  }
});

describe('action enablement', () => {
  const create = (site: string) =>
    cc('/api/plugins/comments/actions/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site, text: 'hi' } }),
    });

  it('404s an action against a site that was never deployed', async () => {
    const res = await create('ghost-site');
    expect(res.status).toBe(404);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('no such site'),
    });
  });

  it('403s an action against a site that opted out of the plugin', async () => {
    const form = new FormData();
    form.append('files', new File(['<h1>x</h1>'], 'index.html', { type: 'text/html' }));
    await cc('/api/deploy/nocomm', {
      method: 'POST',
      headers: { 'x-brisk-plugins': JSON.stringify({ comments: false }) },
      body: form,
    });
    const res = await create('nocomm');
    expect(res.status).toBe(403);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('not enabled'),
    });
  });

  it('allows actions on a legacy site (plugins NULL resolves to registry defaults)', async () => {
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO sites (name, active_deploy, files, bytes, created_at, updated_at, updated_by, owner, plugins)
       VALUES ('legacyact', 'seed', 1, 1, ?, ?, 'old', NULL, NULL)`,
    )
      .bind(now, now)
      .run();
    const { result } = await act('create', { site: 'legacyact', text: 'works' });
    expect(result).toMatchObject({ text: 'works' });
  });
});

describe('comments write actions', () => {
  it('creates a comment with a server-stamped author, ignoring a forged one', async () => {
    const { result } = await act('create', {
      site: 'csite',
      text: 'fix this heading',
      page: '/',
      selector: 'h1',
      createdBy: 'not-me',
    });
    expect(result).toMatchObject({
      text: 'fix this heading',
      createdBy: 'Dev',
      resolved: false,
      deleted: false,
    });
    expect(result.createdBy).not.toBe('not-me');
  });

  it('stores the route a comment was saved on, and rejects one that is not a route', async () => {
    const { result } = await act('create', {
      site: 'routesite',
      text: 'home',
      page: '/a/',
      route: '',
    });
    expect(result).toMatchObject({ page: '/a/', route: '' });
    const { result: old } = await act('create', { site: 'routesite', text: 'old', page: '/a/' });
    expect(old).not.toHaveProperty('route');
    const res = await cc('/api/plugins/comments/actions/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: 'routesite', text: 'x', page: '/a/#s', route: '#s' } }),
    });
    expect(res.status).toBe(400);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('route must be'),
    });
  });

  it('records an append-only event per mutation', async () => {
    const { result: c } = await act('create', { site: 'evsite', text: 'hi' });
    await act('resolve', { site: 'evsite', id: String(c.id) });
    const events = await (
      await cc('/api/db/_plugin:comments:events', { headers: { 'x-brisk-site': 'evsite' } })
    ).json<{ docs: { commentId: string; action: string; by: string }[] }>();
    const forThis = events.docs.filter((e) => e.commentId === c.id).map((e) => e.action);
    expect(forThis).toContain('create');
    expect(forThis).toContain('resolve');
  });

  it('rejects a reply to a reply (threads are one level deep)', async () => {
    const { result: top } = await act('create', { site: 'nested', text: 'top' });
    const { result: r1 } = await act('reply', { site: 'nested', id: String(top.id), text: 'a' });
    const res = await cc('/api/plugins/comments/actions/reply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: 'nested', id: String(r1.id), text: 'b' } }),
    });
    expect(res.status).toBe(400);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('is itself a reply'),
    });
  });

  it('refuses to resolve a deleted comment', async () => {
    const { result: c } = await act('create', { site: 'frozen', text: 'x' });
    await act('delete', { site: 'frozen', id: String(c.id) });
    const res = await cc('/api/plugins/comments/actions/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: 'frozen', id: String(c.id) } }),
    });
    expect(res.status).toBe(400);
  });

  it('soft-deletes rather than destroying the record', async () => {
    const { result: c } = await act('create', { site: 'dsite', text: 'temp' });
    const { result: d } = await act('delete', { site: 'dsite', id: String(c.id) });
    expect(d).toMatchObject({ deleted: true, deletedBy: 'Dev' });
    const still = await (
      await cc(`/api/db/_plugin:comments/${c.id}`, { headers: { 'x-brisk-site': 'dsite' } })
    ).json<{ deleted: boolean }>();
    expect(still.deleted).toBe(true);
  });
});

describe('comments read actions', () => {
  it('lists top-level comments filtered by status', async () => {
    const { result: open } = await act('create', { site: 'rsite', text: 'open one' });
    const { result: done } = await act('create', { site: 'rsite', text: 'done one' });
    await act('resolve', { site: 'rsite', id: String(done.id) });
    await act('reply', { site: 'rsite', id: String(open.id), text: 'a reply' });

    const listed = await act('list', { site: 'rsite', status: 'open' });
    const rows = listed.result as unknown as { id: string; status: string; text: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'open', text: 'open one' });

    const all = (await act('list', { site: 'rsite', status: 'all' }))
      .result as unknown as unknown[];
    expect(all.length).toBe(2);
  });

  it('errors on an unknown status instead of filtering everything out', async () => {
    const res = await cc('/api/plugins/comments/actions/list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: 'rsite', status: 'opne' } }),
    });
    expect(res.status).toBe(400);
    expect(await res.json<{ error: string }>()).toMatchObject({
      error: expect.stringContaining('unknown status'),
    });
  });

  it('exports matching comments as markdown', async () => {
    const { result: c } = await act('create', {
      site: 'xsite',
      text: 'sentence-case this',
      page: '/about',
      selector: 'main > h2',
    });
    const md = (await act('export', { site: 'xsite' })).result as unknown as string;
    expect(md).toContain('sentence-case this');
    expect(md).toContain('main > h2');
    expect(md).toContain(String(c.id));
  });

  it('shows a comment history trail', async () => {
    const { result: c } = await act('create', { site: 'hsite', text: 'x' });
    await act('resolve', { site: 'hsite', id: String(c.id) });
    await act('reopen', { site: 'hsite', id: String(c.id) });
    const hist = (await act('history', { site: 'hsite', id: String(c.id) })).result as unknown as {
      action: string;
    }[];
    expect(hist.map((h) => h.action)).toEqual(['create', 'resolve', 'reopen']);
  });
});

describe('comments seen state', () => {
  const SITE = 'seensite';
  type Seen = { id: string; user: string; seen: Record<string, string> };
  const readSeen = async (email: string) => {
    const res = await cc(`/api/db/_plugin:comments:seen/${encodeURIComponent(email)}`, {
      headers: { 'x-brisk-site': SITE },
    });
    return res.status === 404 ? null : res.json<Seen>();
  };
  const listSeen = async () =>
    (
      await (
        await cc('/api/db/_plugin:comments:seen', { headers: { 'x-brisk-site': SITE } })
      ).json<{ docs: Seen[] }>()
    ).docs;
  const comment = async () => String((await act('create', { site: SITE, text: 'x' })).result.id);
  const as = (email: string, publish = vi.fn()) => ({
    platform: buildCloudflarePlatform(env, createExecutionContext()),
    user: { email, name: email },
    publish,
  });
  const actAs = (email: string, name: 'seen' | 'unseen', id: string) =>
    comments.actions![name]!.handler(as(email), { site: SITE, id }) as Promise<Seen>;

  it('marks a comment seen for me, readable through the db route, and unseen again', async () => {
    const id = await comment();
    const { result } = await act('seen', { site: SITE, id });
    expect(result).toMatchObject({ user: 'dev@localhost', seen: { [id]: expect.any(String) } });
    expect((await readSeen('dev@localhost'))!.seen[id]).toBe((result as Seen).seen[id]);

    await act('unseen', { site: SITE, id });
    expect((await readSeen('dev@localhost'))!.seen[id]).toBe('');
  });

  it('lists to nothing before anyone reads a thread, then holds my doc under my email', async () => {
    // The widget's first read: an empty list, never a 404 for a doc not yet made.
    const fresh = await cc('/api/db/_plugin:comments:seen?limit=500', {
      headers: { 'x-brisk-site': 'seenfresh' },
    });
    expect(fresh.status).toBe(200);
    expect((await fresh.json<{ docs: Seen[] }>()).docs).toEqual([]);

    const id = await comment();
    await actAs('List@Example.com', 'seen', id);
    const mine = (await listSeen()).find((d) => d.id === 'list@example.com');
    expect(mine?.seen).toHaveProperty(id);
  });

  it('records an explicit unread for a thread I never opened', async () => {
    const id = await comment();
    const doc = await actAs('fresh@example.com', 'unseen', id);
    expect(doc.seen[id]).toBe('');
    expect((await readSeen('fresh@example.com'))!.seen[id]).toBe('');
  });

  it('is idempotent and keeps one doc per person', async () => {
    const id = await comment();
    await actAs('idem@example.com', 'seen', id);
    await actAs('idem@example.com', 'seen', id);
    expect((await listSeen()).filter((d) => d.user === 'idem@example.com')).toHaveLength(1);

    await actAs('idem@example.com', 'unseen', id);
    const again = await actAs('idem@example.com', 'unseen', id);
    expect(again.seen[id]).toBe('');
    expect((await listSeen()).filter((d) => d.user === 'idem@example.com')).toHaveLength(1);
  });

  it('keeps each person to their own seen doc', async () => {
    const id = await comment();
    await actAs('ana@example.com', 'seen', id);
    await actAs('bo@example.com', 'seen', id);
    await actAs('bo@example.com', 'unseen', id);
    expect((await readSeen('ana@example.com'))!.seen).toHaveProperty(id);
    expect((await readSeen('bo@example.com'))!.seen[id]).toBe('');
  });

  it('stamps the session user, never a user named in the args', async () => {
    const id = await comment();
    await comments.actions!.seen!.handler(as('real@example.com'), {
      site: SITE,
      id,
      user: 'forged@example.com',
    });
    expect(await readSeen('forged@example.com')).toBeNull();
    expect((await readSeen('real@example.com'))!.seen).toHaveProperty(id);
  });

  it('rejects an id that is not a top-level comment on the site', async () => {
    const id = await comment();
    const { result: r } = await act('reply', { site: SITE, id, text: 'r' });
    for (const bad of ['nope', String(r.id)]) {
      const res = await cc('/api/plugins/comments/actions/seen', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ args: { site: SITE, id: bad } }),
      });
      expect(res.status).toBe(400);
    }
  });

  it('keeps both ids when one person marks two comments at once', async () => {
    const [a, b, c] = [await comment(), await comment(), await comment()];
    await Promise.all([a, b, c].map((id) => actAs('race@example.com', 'seen', id)));
    expect(Object.keys((await readSeen('race@example.com'))!.seen).sort()).toEqual(
      [a, b, c].sort(),
    );
  });

  it("publishes the person's seen doc so their other tabs update", async () => {
    const id = await comment();
    const publish = vi.fn();
    await comments.actions!.seen!.handler(as('pub@example.com', publish), { site: SITE, id });
    expect(publish).toHaveBeenCalledWith(SITE, {
      collection: '_plugin:comments:seen',
      event: expect.stringMatching(/^(create|update)$/),
      doc: expect.objectContaining({ user: 'pub@example.com', seen: { [id]: expect.any(String) } }),
    });
  });
});

describe('comment reactions', () => {
  const SITE = 'rxsite';
  const post = (name: string, args: Record<string, unknown>) =>
    cc(`/api/plugins/comments/actions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: SITE, ...args } }),
    });
  const thread = async () => {
    const { result: head } = await act('create', { site: SITE, text: 'head' });
    const { result: reply } = await act('reply', { site: SITE, id: String(head.id), text: 'r' });
    return { head: String(head.id), reply: String(reply.id) };
  };

  it('stores a reaction on a comment and on a reply under the thread', async () => {
    const { head, reply } = await thread();
    const { result: onHead } = await act('react', { site: SITE, id: head, emoji: '👍' });
    const { result: onReply } = await act('react', { site: SITE, id: reply, emoji: '🎉' });
    expect(onHead).toMatchObject({ reaction: '👍', parentId: head, reactTo: head, text: '' });
    expect(onReply).toMatchObject({ reaction: '🎉', parentId: head, reactTo: reply });
  });

  it('keeps one record per person, emoji and target, and revives a removed one', async () => {
    const { head } = await thread();
    const { result: first } = await act('react', { site: SITE, id: head, emoji: '👀' });
    const { result: again } = await act('react', { site: SITE, id: head, emoji: '👀' });
    expect(again.id).toBe(first.id);
    await act('delete', { site: SITE, id: String(first.id) });
    const { result: back } = await act('react', { site: SITE, id: head, emoji: '👀' });
    expect(back).toMatchObject({ id: first.id, deleted: false });
    const { result: other } = await act('react', { site: SITE, id: head, emoji: '🔥' });
    expect(other.id).not.toBe(first.id);
  });

  it.each([
    [{ reaction: 'ok', text: '' }, 'one emoji'],
    [{ reaction: '👍👍', text: '' }, 'one emoji'],
    [{ reaction: '👍', text: 'hi' }, 'no text'],
    [{ text: '' }, 'text are required'],
    [{ text: 'x', reactTo: 'abc' }, 'reactTo needs'],
  ])('400s a bad reaction create %#', async (args, error) => {
    const res = await post('create', args);
    expect(res.status).toBe(400);
    expect((await res.json<{ error: string }>()).error).toContain(error);
  });

  it('takes any one emoji, not only the quick eight, and stores a text-style one as emoji', async () => {
    const { head, reply } = await thread();
    const { result: fox } = await act('react', { site: SITE, id: head, emoji: '🦊' });
    const { result: dev } = await act('react', { site: SITE, id: reply, emoji: '👩🏽‍💻' });
    const { result: heart } = await act('react', { site: SITE, id: head, emoji: '❤' });
    expect(fox).toMatchObject({ reaction: '🦊', reactTo: head });
    expect(dev).toMatchObject({ reaction: '👩🏽‍💻', reactTo: reply });
    expect(heart.reaction).toBe('❤️');
    const { result: again } = await act('react', { site: SITE, id: head, emoji: '❤️' });
    expect(again.id).toBe(heart.id);
    const shown = (await act('show', { site: SITE, id: head })).result as unknown as string;
    expect(shown).toContain('🦊 ×1 (Dev)');
    const res = await post('react', { id: head, emoji: 'lol' });
    expect(res.status).toBe(400);
  });

  it('refuses a reactTo outside the thread and a reaction to a reaction', async () => {
    const a = await thread();
    const b = await thread();
    const res = await post('create', {
      text: '',
      reaction: '👍',
      parentId: a.head,
      reactTo: b.reply,
    });
    expect((await res.json<{ error: string }>()).error).toContain('not a comment in thread');
    const { result: r } = await act('react', { site: SITE, id: a.head, emoji: '❤️' });
    const res2 = await post('react', { id: String(r.id), emoji: '👍' });
    expect(res2.status).toBe(400);
  });

  it('exports and shows reactions under the comment and the reply, and page reactions with their quote', async () => {
    const { head, reply } = await thread();
    await act('react', { site: SITE, id: head, emoji: '✅' });
    await act('react', { site: SITE, id: reply, emoji: '😂' });
    const { result: onPage } = await act('create', {
      site: SITE,
      text: '',
      reaction: '🔥',
      selector: 'main > p',
      quote: 'ships today',
    });
    const md = (await act('export', { site: SITE })).result as unknown as string;
    const block = (id: string) => md.slice(md.indexOf(`[${id}]`)).split('\n## ')[0]!;
    expect(block(head)).toContain('- reactions: ✅ ×1 (Dev)');
    expect(block(head)).toContain('- reply (Dev): r\n  - reactions: 😂 ×1 (Dev)');
    expect(block(String(onPage.id))).toContain('(open) 🔥 reaction');
    expect(block(String(onPage.id))).toContain('- quote: "ships today"');
    expect(md).not.toContain(
      `[${String((await act('react', { site: SITE, id: head, emoji: '✅' })).result.id)}]`,
    );

    const shown = (await act('show', { site: SITE, id: head })).result as unknown as string;
    expect(shown).toContain('reactions: ✅ ×1 (Dev)');
    expect(shown).toContain('↳ Dev: r\n    reactions: 😂 ×1 (Dev)');
  });
});

describe('comment anchors', () => {
  const post = (args: Record<string, unknown>) =>
    cc('/api/plugins/comments/actions/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site: 'qsite', text: 'x', ...args } }),
    });

  it('stores a quote normalized and a point as sent', async () => {
    const { result } = await act('create', {
      site: 'qsite',
      text: 'say per user',
      page: '/pricing',
      selector: '#plans > p',
      quote: 'starts at $9   per\nseat',
      quotePrefix: 'For small teams,\u00a0pricing ',
      quoteSuffix: ', billed monthly.',
      point: '0.4213,0.8800',
    });
    expect(result).toMatchObject({
      selector: '#plans > p',
      quote: 'starts at $9 per seat',
      quotePrefix: 'For small teams, pricing ',
      quoteSuffix: ', billed monthly.',
      point: '0.4213,0.8800',
    });
    const stored = await (
      await cc(`/api/db/_plugin:comments/${String(result.id)}`, {
        headers: { 'x-brisk-site': 'qsite' },
      })
    ).json<Record<string, unknown>>();
    expect(stored.quote).toBe('starts at $9 per seat');
  });

  it.each([
    [{ selector: 'p', quote: 'a'.repeat(501) }, 'quote'],
    [{ selector: 'p', point: '1.5,0' }, 'point'],
    [{ quote: 'orphan words' }, 'selector'],
    [{ selector: 'p', quote: 42 }, 'quote'],
  ])('400s a bad anchor %#, naming the field', async (args, field) => {
    const res = await post(args);
    expect(res.status).toBe(400);
    expect((await res.json<{ error: string }>()).error).toContain(field);
  });

  it('stores no anchor fields for a legacy create', async () => {
    const { result } = await act('create', {
      site: 'qsite',
      text: 'old style',
      page: '/',
      selector: 'h1',
    });
    expect(result.selector).toBe('h1');
    for (const k of ['quote', 'quotePrefix', 'quoteSuffix', 'point'])
      expect(result).not.toHaveProperty(k);
  });

  it('exports the quote, its context, and the spot', async () => {
    await act('create', {
      site: 'qsite',
      text: 'quoted one',
      selector: 'main > p',
      quote: 'per "seat"',
      quotePrefix: 'at $9 ',
      quoteSuffix: ', billed',
    });
    await act('create', { site: 'qsite', text: 'spot one', selector: 'svg', point: '0.82,0.12' });
    const md = (await act('export', { site: 'qsite' })).result as unknown as string;
    const block = (title: string) => md.slice(md.indexOf(title)).split('\n## ')[0]!;
    expect(block('quoted one')).toContain(
      '- selector: `main > p`\n- quote: "per \\"seat\\""\n- before: "at $9 "\n- after: ", billed"\n',
    );
    expect(block('spot one')).toContain('- spot: 82% from left, 12% from top of the element\n');
  });

  it('keeps the first seven create args in place and appends the anchor fields, then reaction', async () => {
    const manifest = await (
      await cc('/api/plugins/comments')
    ).json<{
      actions: { create: { args: { name: string }[] } };
    }>();
    expect(manifest.actions.create.args.map((a) => a.name)).toEqual([
      'site',
      'text',
      'page',
      'selector',
      'label',
      'textSnippet',
      'html',
      'quote',
      'quotePrefix',
      'quoteSuffix',
      'point',
      'reaction',
      'route',
    ]);
  });
});

describe('registry', () => {
  it('installs comments by default', async () => {
    const res = await SELF.fetch('http://localhost/api/plugins');
    const { plugins } = await res.json<{ plugins: { id: string }[] }>();
    expect(plugins.map((p) => p.id)).toContain('comments');
  });
});

describe('DocStore optimistic concurrency', () => {
  const store = () => new DocStore(buildCloudflarePlatform(env, createExecutionContext()).db);

  it('refuses an update whose snapshot went stale (ifUpdatedAt)', async () => {
    const s = store();
    const doc = await s.create('cas', 'c', { v: 1 });
    expect(await s.update('cas', 'c', doc.id, { v: 2 })).not.toBeNull();

    const stale = await s.update('cas', 'c', doc.id, { v: 3 }, { ifUpdatedAt: doc.updatedAt });
    expect(stale).toBeNull();
    expect(await s.get('cas', 'c', doc.id)).toMatchObject({ v: 2 });
  });

  it('creates under a caller-chosen id exactly once', async () => {
    const s = store();
    expect(await s.create('cas', 'fixed', { v: 1 }, { id: 'only' })).toMatchObject({ id: 'only' });
    await expect(s.create('cas', 'fixed', { v: 2 }, { id: 'only' })).rejects.toThrow();
    expect(await s.get('cas', 'fixed', 'only')).toMatchObject({ v: 1 });
  });

  it('applies an update whose snapshot is current', async () => {
    const s = store();
    const doc = await s.create('cas', 'c2', { v: 1 });
    const updated = await s.update('cas', 'c2', doc.id, { v: 2 }, { ifUpdatedAt: doc.updatedAt });
    expect(updated).toMatchObject({ v: 2 });
  });

  it('moves the CAS token even when a write lands in the same millisecond', async () => {
    // Frozen clock: create and update share one wall-clock millisecond, the
    // exact case where a timestamp token would stand still and let a stale
    // snapshot's guard pass (resurrecting a raced soft-delete).
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const s = store();
      const doc = await s.create('cas', 'c3', { v: 1 });
      const winner = await s.update('cas', 'c3', doc.id, { v: 2 });
      expect(winner!.updatedAt).not.toBe(doc.updatedAt);

      const stale = await s.update('cas', 'c3', doc.id, { v: 3 }, { ifUpdatedAt: doc.updatedAt });
      expect(stale).toBeNull();
      expect(await s.get('cas', 'c3', doc.id)).toMatchObject({ v: 2 });
    } finally {
      vi.useRealTimers();
    }
  });
});
