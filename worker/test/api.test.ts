import { SELF, createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createApp, siteUrl } from '../src/app';
import { isValidSiteName, listDeploys, siteFromHost } from '../src/sites';
import { buildCloudflarePlatform } from '../src/platform/cloudflare/platform';
import { version } from '../package.json';
import { runServingParity } from './parity/suite';

const HOST = 'http://localhost';

/** Members get plugin widget tags injected into every served HTML page (even
 *  body-less fragments, where they're appended). Strip them so the serving
 *  assertions here stay about the deployed content itself. */
const stripWidgets = (html: string) =>
  html.replace(/<script src="\/_plugins\/[^"]*"[^>]*><\/script>/g, '');

function deployForm(files: Record<string, string>): FormData {
  const form = new FormData();
  for (const [path, content] of Object.entries(files)) {
    form.append('files', new File([content], path, { type: 'text/html' }));
  }
  return form;
}

const app = createApp((c) => buildCloudflarePlatform(c.env, c.executionCtx));

/** listDeploys takes a Platform now; wrap the shared test D1 so history reads
 *  hit the same rows the app wrote (the throwaway ctx is only for waitUntil,
 *  which a read never uses). */
const listVersions = (site: string) =>
  listDeploys(buildCloudflarePlatform(env, createExecutionContext()), site);

/**
 * Deploy through the app with DEPLOY_HISTORY=on so retention is exercised; the
 * default test env leaves it unset (off). The override keeps the same DB/R2
 * bindings, so `listVersions(site)` and `SELF.fetch` still see the rows.
 */
async function deployWithHistory(site: string, files: Record<string, string>): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`${HOST}/api/deploy/${site}`, { method: 'POST', body: deployForm(files) }),
    { ...env, DEPLOY_HISTORY: 'on' as const },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

describe('site name rules', () => {
  it('accepts plain dns labels and rejects everything else', () => {
    expect(isValidSiteName('my-site')).toBe(true);
    expect(isValidSiteName('a1')).toBe(true);
    expect(isValidSiteName('-nope')).toBe(false);
    expect(isValidSiteName('No.Caps')).toBe(false);
    expect(isValidSiteName('api')).toBe(false); // reserved
  });
});

describe('host routing', () => {
  it('maps subdomains to sites and the bare host to none', () => {
    expect(siteFromHost('foo.brisk.example.com', 'brisk.example.com')).toBe('foo');
    expect(siteFromHost('brisk.example.com', 'brisk.example.com')).toBeNull();
    expect(siteFromHost('a.b.brisk.example.com', 'brisk.example.com')).toBeNull();
    expect(siteFromHost('foo.localhost:8787', '')).toBe('foo');
    expect(siteFromHost('localhost:8787', '')).toBeNull();
  });

  it('keeps *.localhost working even when BASE_HOST points at production', () => {
    expect(siteFromHost('palette.localhost:8787', 'brisk.example.com')).toBe('palette');
    expect(siteFromHost('localhost:8787', 'brisk.example.com')).toBeNull();
  });
});

describe('site urls', () => {
  const conn = (reqUrl: string, BASE_HOST: string, headers: Record<string, string> = {}) =>
    siteUrl(
      { env: { BASE_HOST } as never, req: { url: reqUrl, header: (n: string) => headers[n] } },
      'foo',
    );

  it('uses subdomain form only when reached via BASE_HOST', () => {
    expect(conn('https://brisk.example.com/api/sites', 'brisk.example.com')).toBe(
      'https://foo.brisk.example.com/',
    );
    expect(conn('https://bar.brisk.example.com/x', 'brisk.example.com')).toBe(
      'https://foo.brisk.example.com/',
    );
  });

  it('falls back to path form on any other host (local dev, workers.dev)', () => {
    expect(conn('http://localhost:8787/api/sites', 'brisk.example.com')).toBe(
      'http://localhost:8787/s/foo/',
    );
    expect(conn('https://brisk.acme.workers.dev/api/sites', 'brisk.example.com')).toBe(
      'https://brisk.acme.workers.dev/s/foo/',
    );
    expect(conn('http://localhost:8787/api/sites', '')).toBe('http://localhost:8787/s/foo/');
  });

  it('links https when TLS is terminated upstream', () => {
    // The proxy reaches the worker over plain http, so the request's own scheme
    // would hand out an http:// link to an https-only site — the URL the CLI
    // prints and the dashboard links to right after a deploy.
    expect(conn('http://brisk.example.com/api/deploy/foo', 'brisk.example.com')).toBe(
      'https://foo.brisk.example.com/',
    );
    expect(conn('http://brisk.acme.dev/api/deploy/foo', '')).toBe('https://brisk.acme.dev/s/foo/');
  });

  it('honors X-Forwarded-Proto over the guess, but only http and https', () => {
    const forwarded = (proto: string) =>
      conn('http://brisk.example.com/api/sites', 'brisk.example.com', {
        'x-forwarded-proto': proto,
      });
    expect(forwarded('https')).toBe('https://foo.brisk.example.com/');
    expect(forwarded('http')).toBe('http://foo.brisk.example.com/');
    expect(forwarded('HTTPS, http')).toBe('https://foo.brisk.example.com/');

    // Nothing strips this header on an instance no proxy fronts, and the url
    // lands in an <a href> on the dashboard: a client-chosen scheme must not.
    expect(forwarded('javascript:alert(document.domain);//')).toBe(
      'https://foo.brisk.example.com/',
    );
    expect(forwarded('')).toBe('https://foo.brisk.example.com/');
  });

  it('keeps a plain-http instance on http when TLS is implausible', () => {
    // A self-hosted box reached over http with no proxy in front: guessing https
    // hands out links that don't resolve. No public certificate can name a bare
    // IP or a private-use TLD, so neither is a hidden-TLS candidate.
    expect(conn('http://10.0.0.5:8787/api/sites', '')).toBe('http://10.0.0.5:8787/s/foo/');
    expect(conn('http://[fd00::1]:8787/api/sites', '')).toBe('http://[fd00::1]:8787/s/foo/');
    expect(conn('http://site.localhost:8787/api/sites', '')).toBe(
      'http://site.localhost:8787/s/foo/',
    );
    expect(conn('http://brisk.acme.internal:8788/api/sites', '')).toBe(
      'http://brisk.acme.internal:8788/s/foo/',
    );
    expect(conn('http://brisk.acme.internal/api/sites', 'brisk.acme.internal')).toBe(
      'http://foo.brisk.acme.internal/',
    );
    expect(conn('http://brisk.home.arpa/api/sites', '')).toBe('http://brisk.home.arpa/s/foo/');

    // ...but a request that genuinely arrived over TLS is not a guess at all,
    // so the host heuristic never gets to overrule it.
    expect(conn('https://10.0.0.5:8443/api/sites', '')).toBe('https://10.0.0.5:8443/s/foo/');
  });

  it('judges the host the link names, not the one the request arrived on', () => {
    // A bare `proxy_pass` rewrites Host to the backend address. The path-form
    // link names that IP, so it stays http — while the OAuth origin, which
    // names BASE_HOST, does not (see auth.test.ts).
    expect(conn('http://10.0.0.5:8788/api/sites', 'brisk.example.com')).toBe(
      'http://10.0.0.5:8788/s/foo/',
    );
  });
});

describe('identity', () => {
  it('returns the dev user when auth is off', async () => {
    const res = await SELF.fetch(`${HOST}/api/me`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ email: 'dev@localhost', name: 'Dev' });
  });
});

describe('deploy and serve', () => {
  it('deploys a folder and serves it in subdomain and path mode', async () => {
    const res = await SELF.fetch(`${HOST}/api/deploy/greet`, {
      method: 'POST',
      body: deployForm({ 'index.html': '<h1>hi</h1>', 'about.html': '<h1>about</h1>' }),
    });
    expect(res.status).toBe(200);
    const info = await res.json<{ name: string; files: number }>();
    expect(info).toMatchObject({ name: 'greet', files: 2 });

    const path = await SELF.fetch(`${HOST}/s/greet/`);
    expect(stripWidgets(await path.text())).toBe('<h1>hi</h1>');

    const subdomain = await SELF.fetch('http://greet.localhost/');
    expect(stripWidgets(await subdomain.text())).toBe('<h1>hi</h1>');

    // extensionless resolution
    const about = await SELF.fetch(`${HOST}/s/greet/about`);
    expect(stripWidgets(await about.text())).toBe('<h1>about</h1>');
  });

  it('serves a lone html page at the root and under its own name', async () => {
    await SELF.fetch(`${HOST}/api/deploy/findings`, {
      method: 'POST',
      body: deployForm({ 'db-contention-findings.html': '<h1>findings</h1>' }),
    });

    const root = await SELF.fetch(`${HOST}/s/findings/`);
    expect(root.status).toBe(200);
    expect(stripWidgets(await root.text())).toBe('<h1>findings</h1>');

    const subdomain = await SELF.fetch('http://findings.localhost/');
    expect(stripWidgets(await subdomain.text())).toBe('<h1>findings</h1>');

    const own = await SELF.fetch(`${HOST}/s/findings/db-contention-findings.html`);
    expect(stripWidgets(await own.text())).toBe('<h1>findings</h1>');
  });

  it('serves a lone .htm page as html, widgets and all', async () => {
    // The fallback matches .htm, so the mime table has to as well: stored as
    // application/octet-stream the browser downloads the page instead of
    // rendering it, and widget injection skips anything that isn't text/html.
    await SELF.fetch(`${HOST}/api/deploy/oldschool`, {
      method: 'POST',
      body: deployForm({ 'report.HTM': '<h1>legacy</h1>' }),
    });

    const root = await SELF.fetch(`${HOST}/s/oldschool/`);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const html = await root.text();
    expect(html).toContain('/_plugins/');
    expect(stripWidgets(html)).toBe('<h1>legacy</h1>');
  });

  it('leaves the root a 404 when which page is home is a guess', async () => {
    // Two top-level pages, or one buried in a folder: no obvious front door, so
    // the site keeps saying so instead of picking for you.
    await SELF.fetch(`${HOST}/api/deploy/pair`, {
      method: 'POST',
      body: deployForm({ 'a.html': 'a', 'b.html': 'b' }),
    });
    const pair = await SELF.fetch(`${HOST}/s/pair/`);
    expect(pair.status).toBe(404);
    expect(await pair.text()).toContain('is live');

    await SELF.fetch(`${HOST}/api/deploy/nested`, {
      method: 'POST',
      body: deployForm({ 'docs/page.html': 'buried' }),
    });
    expect((await SELF.fetch(`${HOST}/s/nested/`)).status).toBe(404);
  });

  it('returns an https url from a deploy behind a TLS-terminating proxy', async () => {
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request('http://brisk.example.com/api/deploy/proxied', {
        method: 'POST',
        body: deployForm({ 'index.html': '<h1>hi</h1>' }),
      }),
      { ...env, BASE_HOST: 'brisk.example.com' },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(await res.json<{ url: string }>()).toMatchObject({
      url: 'https://proxied.brisk.example.com/',
    });
  });

  it('atomically replaces the previous deploy', async () => {
    await SELF.fetch(`${HOST}/api/deploy/swap`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'v1', 'old.txt': 'stale' }),
    });
    await SELF.fetch(`${HOST}/api/deploy/swap`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'v2' }),
    });
    expect(stripWidgets(await (await SELF.fetch(`${HOST}/s/swap/`)).text())).toBe('v2');
    expect((await SELF.fetch(`${HOST}/s/swap/old.txt`)).status).toBe(404);
  });

  it('tells a missing path apart from a missing site', async () => {
    await SELF.fetch(`${HOST}/api/deploy/live`, {
      method: 'POST',
      body: deployForm({ 'index.html': '<h1>live</h1>' }),
    });

    // The site exists — a bad path must not invite a deploy that would overwrite it.
    const missingPath = await SELF.fetch(`${HOST}/s/live/nope`);
    expect(missingPath.status).toBe(404);
    const livePage = await missingPath.text();
    expect(livePage).toContain('is live');
    expect(livePage).not.toContain('brisk deploy --site');

    // No such site — here the claim instructions are the right answer.
    const missingSite = await SELF.fetch(`${HOST}/s/ghost/`);
    expect(missingSite.status).toBe(404);
    expect(await missingSite.text()).toContain('brisk deploy --site ghost');

    // Same split on the subdomain route.
    const subMissingPath = await SELF.fetch('http://live.localhost/nope');
    expect(await subMissingPath.text()).toContain('is live');
    const subMissingSite = await SELF.fetch('http://ghost.localhost/');
    expect(await subMissingSite.text()).toContain('brisk deploy --site ghost');
  });

  it('retains every publish as an immutable version, newest first', async () => {
    // DEPLOY_HISTORY=on: both publishes are kept (this also covers the on-retains knob).
    await deployWithHistory('ver', { 'index.html': 'first' });
    await deployWithHistory('ver', { 'index.html': 'second' });

    const deploys = await listVersions('ver');
    expect(deploys).toHaveLength(2);
    expect(deploys.map((d) => d.version)).toEqual([2, 1]);

    // Serving still follows the live pointer, which names the latest publish.
    expect(stripWidgets(await (await SELF.fetch(`${HOST}/s/ver/`)).text())).toBe('second');
  });

  it('keeps versions sequential and distinct under concurrent deploys', async () => {
    // Only the retaining (on) path leaves all versions to inspect deterministically.
    await Promise.all(
      Array.from({ length: 3 }, (_, i) => deployWithHistory('race', { 'index.html': `v${i}` })),
    );
    // The UNIQUE(site,version) index plus the retry-on-collision insert must
    // yield contiguous, non-duplicated versions no matter how the writes interleave.
    const deploys = await listVersions('race');
    expect(deploys).toHaveLength(3);
    expect(deploys.map((d) => d.version).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it('prunes the superseded version when DEPLOY_HISTORY is off (default)', async () => {
    await SELF.fetch(`${HOST}/api/deploy/bounded`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'first', 'v1.txt': 'only-in-first' }),
    });
    await SELF.fetch(`${HOST}/api/deploy/bounded`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'second' }),
    });

    // The superseded row is deleted synchronously, so history holds only v2.
    const deploys = await listVersions('bounded');
    expect(deploys).toHaveLength(1);
    expect(deploys[0]!.version).toBe(2);

    // Serving follows the live pointer, so the first deploy's unique file is gone.
    expect((await SELF.fetch(`${HOST}/s/bounded/v1.txt`)).status).toBe(404);
  });

  it('drops version history on delete so a re-created site restarts at version 1', async () => {
    await SELF.fetch(`${HOST}/api/deploy/reborn`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'first' }),
    });
    const del = await SELF.fetch(`${HOST}/api/sites/reborn`, { method: 'DELETE' });
    expect(del.status).toBe(200);
    expect(await listVersions('reborn')).toHaveLength(0);

    await SELF.fetch(`${HOST}/api/deploy/reborn`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'again' }),
    });
    const deploys = await listVersions('reborn');
    expect(deploys).toHaveLength(1);
    expect(deploys.map((d) => d.version)).toEqual([1]);
  });

  it('rejects reserved and malformed names', async () => {
    for (const name of ['api', 'Bad.Name']) {
      const res = await SELF.fetch(`${HOST}/api/deploy/${name}`, {
        method: 'POST',
        body: deployForm({ 'index.html': 'x' }),
      });
      expect(res.status).toBe(400);
    }
  });

  it('rejects a deploy over the 10 MB site cap', async () => {
    const res = await SELF.fetch(`${HOST}/api/deploy/toobig`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'x'.repeat(11 * 1024 * 1024) }),
    });
    expect(res.status).toBe(413);
  });

  it('lists, exposes raw files, and deletes sites', async () => {
    await SELF.fetch(`${HOST}/api/deploy/temp`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'temp' }),
    });

    const list = await (
      await SELF.fetch(`${HOST}/api/sites`)
    ).json<{ sites: { name: string }[] }>();
    expect(list.sites.map((s) => s.name)).toContain('temp');

    const raw = await SELF.fetch(`${HOST}/api/sites/temp/raw/index.html`);
    expect(await raw.text()).toBe('temp');

    const deleted = await SELF.fetch(`${HOST}/api/sites/temp`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect((await SELF.fetch(`${HOST}/s/temp/`)).status).toBe(404);

    const missing = await SELF.fetch(`${HOST}/api/sites/temp`, { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });
});

describe('site ownership', () => {
  const deployAs = (name: string, who: string | undefined, force = false) =>
    SELF.fetch(`${HOST}/api/deploy/${name}${force ? '?force=1' : ''}`, {
      method: 'POST',
      headers: who ? { 'x-brisk-username': who } : {},
      body: deployForm({ 'index.html': `<h1>${name}</h1>` }),
    });

  const ownerOf = async (name: string): Promise<string | null> =>
    (await (await SELF.fetch(`${HOST}/api/sites/${name}`)).json<{ owner: string | null }>()).owner;

  const updatedByOf = async (name: string): Promise<string | null> =>
    (await (await SELF.fetch(`${HOST}/api/sites/${name}`)).json<{ updatedBy: string | null }>())
      .updatedBy;

  it('attributes the deploy to the asserted deployer, not the auth identity', async () => {
    // On AUTH=none every request resolves to the same 'Dev' user, so the asserted
    // name is the only human attribution there is — it must drive updatedBy (the
    // dashboard's "by" column), not just the set-once owner.
    expect((await deployAs('attributed', 'alice')).status).toBe(200);
    expect(await updatedByOf('attributed')).toBe('alice');

    // A later deployer becomes the latest 'by', even as the owner stays alice.
    expect((await deployAs('attributed', 'bob', true)).status).toBe(200);
    expect(await updatedByOf('attributed')).toBe('bob');
    expect(await ownerOf('attributed')).toBe('alice');
  });

  it('carries both deploy labels on the list endpoint the dashboard reads', async () => {
    // The dashboard's filter matches site.owner and site.updatedBy client-side,
    // and it reads the list, not /api/sites/:name. A forced overwrite splits the
    // two, and typing either name has to keep finding the site.
    expect((await deployAs('ownerlisted', 'alice')).status).toBe(200);
    expect((await deployAs('ownerlisted', 'bob', true)).status).toBe(200);
    const { sites } = await (
      await SELF.fetch(`${HOST}/api/sites`)
    ).json<{ sites: { name: string; owner: string | null; updatedBy: string | null }[] }>();
    const row = sites.find((s) => s.name === 'ownerlisted');
    expect(row?.owner).toBe('alice');
    expect(row?.updatedBy).toBe('bob');
  });

  it('records the deployer as owner and guards overwrites by others', async () => {
    // alice claims the site — she becomes its owner.
    expect((await deployAs('own', 'alice')).status).toBe(200);
    expect(await ownerOf('own')).toBe('alice');

    // alice redeploys her own site: silent, no confirmation.
    expect((await deployAs('own', 'alice')).status).toBe(200);

    // bob can't overwrite without forcing.
    const blocked = await deployAs('own', 'bob');
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: 'owned', owner: 'alice' });
    expect(await ownerOf('own')).toBe('alice'); // untouched

    // bob forces it through; owner is set-once, so it stays alice.
    expect((await deployAs('own', 'bob', true)).status).toBe(200);
    expect(await ownerOf('own')).toBe('alice');
  });

  it('never blocks a deploy over an unowned (NULL-owner) site', async () => {
    // A site from before ownership existed: owner column is NULL.
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO sites (name, active_deploy, files, bytes, created_at, updated_at, updated_by, owner)
       VALUES ('legacy', 'seed', 1, 1, ?, ?, 'old', NULL)`,
    )
      .bind(now, now)
      .run();

    // Anyone may deploy over it, and a plain update never auto-claims it.
    expect((await deployAs('legacy', 'bob')).status).toBe(200);
    expect(await ownerOf('legacy')).toBeNull();
  });
});

describe('version header', () => {
  it('tells API clients which Brisk the instance runs', async () => {
    const res = await SELF.fetch(`${HOST}/api/sites`);
    expect(res.headers.get('x-brisk-version')).toBe(version);
  });

  it('is on early errors, unknown routes and raw file responses too', async () => {
    await SELF.fetch(`${HOST}/api/deploy/versioned`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'x' }),
    });
    const responses = [
      await SELF.fetch(`${HOST}/api/me`, { headers: { 'x-brisk-site': 'INVALID!' } }),
      await SELF.fetch(`${HOST}/api/no-such-route`),
      await SELF.fetch(`${HOST}/api/sites/versioned/raw/index.html`),
    ];
    expect(responses.map((r) => r.status)).toEqual([400, 404, 200]);
    for (const r of responses) expect(r.headers.get('x-brisk-version')).toBe(version);
  });
});

describe('paged site list', () => {
  interface Page {
    sites: { name: string; url: string }[];
    page: number;
    pages: number;
    matching: number;
    total: number;
    labels: { label: string; sites: number }[];
    snapshots: boolean;
  }
  const list = async (query: string) =>
    (await SELF.fetch(`${HOST}/api/sites?${query}`)).json<Page>();
  const names = (page: Page) => page.sites.map((s) => s.name);
  const deploy = (name: string, labels: string[], who = 'Pat') =>
    SELF.fetch(`${HOST}/api/deploy/${name}`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'x' }),
      headers: { 'x-brisk-labels': JSON.stringify(labels), 'x-brisk-username': who },
    });

  it('pages, searches and counts over every site', async () => {
    await deploy('paged-a', ['paged']);
    await deploy('paged-b', ['paged', 'paged-extra'], 'Quinn Paging');
    await deploy('paged-c', ['paged']);
    await env.DB.prepare(
      "UPDATE sites SET updated_at = '2020-01-0' || (instr('cba', substr(name, 7))) WHERE name LIKE 'paged-_'",
    ).run();

    const first = await list('labels=paged&limit=2');
    expect(names(first)).toEqual(['paged-a', 'paged-b']);
    expect(first).toMatchObject({ page: 1, pages: 2, matching: 3, snapshots: false });
    expect(first.total).toBeGreaterThanOrEqual(3);
    expect(first.labels).toEqual([
      { label: 'paged', sites: 3 },
      { label: 'paged-extra', sites: 1 },
    ]);
    expect(first.sites[0]!.url).toBe('http://localhost/s/paged-a/');

    expect(names(await list('labels=paged&limit=2&page=2'))).toEqual(['paged-c']);
    // A site deleted since the link was made can leave the page past the end.
    expect(await list('labels=paged&limit=2&page=9')).toMatchObject({ page: 2 });

    // By name, deployer and label, in any case, wherever the site is in the list.
    expect(names(await list('q=PAGED-C&limit=1'))).toEqual(['paged-c']);
    expect(names(await list('q=quinn&limit=1'))).toEqual(['paged-b']);
    expect(names(await list('q=paged-ex&limit=1'))).toEqual(['paged-b']);
    expect(names(await list('labels=paged,paged-extra&limit=5'))).toEqual(['paged-b']);
    expect(await list('q=no-such-site&limit=5')).toMatchObject({
      sites: [],
      matching: 0,
      pages: 1,
    });
  });

  it('caps a page at 100 and still lists every site without a limit', async () => {
    expect(await list('limit=5000')).toMatchObject({ limit: 100 });
    expect(await list('limit=junk&page=-3')).toMatchObject({ limit: 100, page: 1 });
    const every = await (await SELF.fetch(`${HOST}/api/sites`)).json<Page>();
    expect(Object.keys(every)).toEqual(['sites']);
    expect(every.sites).toHaveLength((await list('limit=1')).total);
  });
});

describe('site labels', () => {
  const deploy = (name: string, labels?: string) =>
    SELF.fetch(`${HOST}/api/deploy/${name}`, {
      method: 'POST',
      body: deployForm({ 'index.html': 'x' }),
      headers: labels === undefined ? {} : { 'x-brisk-labels': labels },
    });
  const labelsOf = async (name: string): Promise<string[]> =>
    (await (await SELF.fetch(`${HOST}/api/sites/${name}`)).json<{ labels: string[] }>()).labels;

  it('normalizes and dedupes labels, and lists them with the site', async () => {
    const res = await deploy('tagged', JSON.stringify(['Launch Kit', 'launch_kit', ' Marketing ']));
    expect(res.status).toBe(200);
    expect((await res.json<{ labels: string[] }>()).labels).toEqual(['launch-kit', 'marketing']);

    const { sites } = await (
      await SELF.fetch(`${HOST}/api/sites`)
    ).json<{
      sites: { name: string; labels: string[] }[];
    }>();
    expect(sites.find((s) => s.name === 'tagged')?.labels).toEqual(['launch-kit', 'marketing']);
  });

  it('keeps labels when a deploy sends none, and clears them on an explicit []', async () => {
    await deploy('kept', JSON.stringify(['dashboard']));
    // A drag-and-drop or an older CLI says nothing about labels.
    expect((await deploy('kept')).status).toBe(200);
    expect(await labelsOf('kept')).toEqual(['dashboard']);

    await deploy('kept', JSON.stringify(['dashboard', 'marketing']));
    expect(await labelsOf('kept')).toEqual(['dashboard', 'marketing']);

    await deploy('kept', '[]');
    expect(await labelsOf('kept')).toEqual([]);
  });

  it('reports [] for a site deployed without ever sending labels', async () => {
    await deploy('unlabelled');
    expect(await labelsOf('unlabelled')).toEqual([]);
  });

  it('rejects bad labels with a 400 and leaves the site untouched', async () => {
    await deploy('strict', JSON.stringify(['ok']));
    const cases = [
      JSON.stringify(['a', 'b', 'c', 'd', 'e', 'f']), // too many
      JSON.stringify(['emoji 🚀']),
      JSON.stringify(['x'.repeat(25)]),
      JSON.stringify(['  ']), // empty once normalized
      JSON.stringify('dashboard'), // not an array
      JSON.stringify([1]),
      'dashboard,marketing', // not JSON
    ];
    for (const labels of cases) {
      const res = await deploy('strict', labels);
      expect(res.status, labels).toBe(400);
    }
    expect(await labelsOf('strict')).toEqual(['ok']);
  });

  it('counts each label across sites, most used first', async () => {
    const counted = async () =>
      (
        await (
          await SELF.fetch(`${HOST}/api/labels`)
        ).json<{
          labels: { label: string; sites: number }[];
        }>()
      ).labels.filter((l) => l.label.startsWith('tally-'));

    await deploy('tally-1', JSON.stringify(['tally-b', 'tally-a']));
    await deploy('tally-2', JSON.stringify(['tally-a']));
    await deploy('tally-3', JSON.stringify(['tally-a', 'tally-c']));
    expect(await counted()).toEqual([
      { label: 'tally-a', sites: 3 },
      { label: 'tally-b', sites: 1 },
      { label: 'tally-c', sites: 1 },
    ]);

    await deploy('tally-3', '[]');
    await SELF.fetch(`${HOST}/api/sites/tally-1`, { method: 'DELETE' });
    expect(await counted()).toEqual([{ label: 'tally-a', sites: 1 }]);
  });

  const relabel = (name: string, method: 'PUT' | 'PATCH', body: unknown) =>
    SELF.fetch(`${HOST}/api/sites/${name}/labels`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('replaces labels without a deploy, and leaves updatedAt alone', async () => {
    await deploy('relabel-put', JSON.stringify(['old']));
    const before = await (
      await SELF.fetch(`${HOST}/api/sites/relabel-put`)
    ).json<{
      updatedAt: string;
    }>();
    const res = await relabel('relabel-put', 'PUT', ['Launch Kit', 'report']);
    expect(res.status).toBe(200);
    const info = await res.json<{ labels: string[]; updatedAt: string; url: string }>();
    expect(info.labels).toEqual(['launch-kit', 'report']);
    expect(info.updatedAt).toBe(before.updatedAt);
    expect(info.url).toContain('relabel-put');
    expect(await labelsOf('relabel-put')).toEqual(['launch-kit', 'report']);

    expect((await relabel('relabel-put', 'PUT', [])).status).toBe(200);
    expect(await labelsOf('relabel-put')).toEqual([]);
  });

  it('adds and removes labels in one PATCH', async () => {
    await deploy('relabel-patch', JSON.stringify(['a', 'b']));
    const res = await relabel('relabel-patch', 'PATCH', { add: ['C', 'a'], remove: ['b'] });
    expect(res.status).toBe(200);
    expect(await labelsOf('relabel-patch')).toEqual(['a', 'c']);
    // Removing a label the site lacks is a no-op, not an error.
    expect((await relabel('relabel-patch', 'PATCH', { remove: ['zzz'] })).status).toBe(200);
    expect(await labelsOf('relabel-patch')).toEqual(['a', 'c']);
  });

  it('refuses bad label changes with a 400 and leaves the labels as they were', async () => {
    await deploy('relabel-strict', JSON.stringify(['a', 'b', 'c', 'd']));
    const cases: ['PUT' | 'PATCH', unknown][] = [
      ['PATCH', { add: ['e', 'f'] }], // would make six
      ['PUT', ['a', 'b', 'c', 'd', 'e', 'f']],
      ['PUT', ['emoji 🚀']],
      ['PUT', 'dashboard'],
      ['PATCH', ['a']], // not { add, remove }
      ['PATCH', { add: 'a' }],
      ['PATCH', { labels: ['e'] }], // the PUT body, sent as a PATCH
      ['PATCH', {}],
      ['PATCH', { add: ['e'], adds: ['f'] }],
    ];
    for (const [method, body] of cases) {
      const res = await relabel('relabel-strict', method, body);
      expect(res.status, `${method} ${JSON.stringify(body)}`).toBe(400);
    }
    const notJson = await SELF.fetch(`${HOST}/api/sites/relabel-strict/labels`, {
      method: 'PUT',
      body: 'a,b',
    });
    expect(notJson.status).toBe(400);
    expect(await labelsOf('relabel-strict')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('removes the listed labels even when the list names more than five', async () => {
    await deploy('relabel-rm6', JSON.stringify(['a', 'b']));
    const res = await relabel('relabel-rm6', 'PATCH', { remove: ['a', 'b', 'c', 'd', 'e', 'f'] });
    expect(res.status).toBe(200);
    expect(await labelsOf('relabel-rm6')).toEqual([]);
  });

  it('keeps every label that concurrent PATCHes report as added', async () => {
    await deploy('relabel-race');
    const added = ['r1', 'r2', 'r3', 'r4'];
    const results = await Promise.all(
      added.map((l) => relabel('relabel-race', 'PATCH', { add: [l] })),
    );
    // A 409 asks the caller to try again; a 200 must never be dropped by another edit.
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const kept = await labelsOf('relabel-race');
    for (const [i, r] of results.entries()) if (r.status === 200) expect(kept).toContain(added[i]);
  });

  it('answers every one of 12 concurrent PUTs with 200', async () => {
    await deploy('relabel-puts');
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => relabel('relabel-puts', 'PUT', [`l${i}`])),
    );
    expect(results.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
  });

  it('answers 404 for a site that does not exist', async () => {
    expect((await relabel('no-such-site-here', 'PUT', ['a'])).status).toBe(404);
    expect((await relabel('no-such-site-here', 'PATCH', { add: ['a'] })).status).toBe(404);
  });

  it('allows exactly five once duplicates collapse', async () => {
    const res = await deploy('five', JSON.stringify(['a', 'b', 'c', 'd', 'e', 'A', 'e ']));
    expect(res.status).toBe(200);
    expect(await labelsOf('five')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('database', () => {
  const headers = { 'content-type': 'application/json', 'x-brisk-site': 'db-test' };

  it('does full crud, namespaced per site', async () => {
    const created = await (
      await SELF.fetch(`${HOST}/api/db/notes`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: 'first', done: false }),
      })
    ).json<{ id: string; text: string }>();
    expect(created.text).toBe('first');

    const updated = await (
      await SELF.fetch(`${HOST}/api/db/notes/${created.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ done: true }),
      })
    ).json<{ done: boolean; text: string }>();
    expect(updated).toMatchObject({ text: 'first', done: true });

    const listed = await (
      await SELF.fetch(`${HOST}/api/db/notes`, { headers })
    ).json<{ docs: { id: string }[] }>();
    expect(listed.docs).toHaveLength(1);

    // a different site sees nothing
    const other = await (
      await SELF.fetch(`${HOST}/api/db/notes`, { headers: { 'x-brisk-site': 'someone-else' } })
    ).json<{ docs: unknown[] }>();
    expect(other.docs).toHaveLength(0);

    const del = await SELF.fetch(`${HOST}/api/db/notes/${created.id}`, {
      method: 'DELETE',
      headers,
    });
    expect((await del.json<{ ok: boolean }>()).ok).toBe(true);
  });

  it('404s on missing docs', async () => {
    const res = await SELF.fetch(`${HOST}/api/db/notes/nope`, { headers });
    expect(res.status).toBe(404);
  });

  it('ignores attempts to forge id/createdAt and bogus limits', async () => {
    const doc = await (
      await SELF.fetch(`${HOST}/api/db/forgery`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'fake', createdAt: '1999-01-01', real: true }),
      })
    ).json<{ id: string; createdAt: string }>();
    expect(doc.id).not.toBe('fake');
    expect(doc.createdAt).not.toBe('1999-01-01');

    // negative limit must not disable the cap (SQLite treats LIMIT -1 as ∞)
    const res = await SELF.fetch(`${HOST}/api/db/forgery?limit=-1`, { headers });
    expect((await res.json<{ docs: unknown[] }>()).docs).toHaveLength(1);
  });

  describe('PUT (upsert under a chosen id)', () => {
    const put = (path: string, body: unknown, h: Record<string, string> = headers) =>
      SELF.fetch(`${HOST}/api/db/${path}`, {
        method: 'PUT',
        headers: h,
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });

    it('creates with 201, then fully replaces with 200 and keeps createdAt', async () => {
      const id = 'v-mw5daksa-cve-2026-116779';
      const first = await put(`reports/${id}`, { title: 'one', severity: 'high', id: 'forged' });
      expect(first.status).toBe(201);
      const created = await first.json<Record<string, unknown>>();
      expect(created).toMatchObject({ id, title: 'one', severity: 'high' });
      expect(created.updatedAt).toBe(created.createdAt);

      const second = await put(`reports/${id}`, { title: 'two' });
      expect(second.status).toBe(200);
      const replaced = await second.json<Record<string, unknown>>();
      expect(replaced).toMatchObject({ id, title: 'two', createdAt: created.createdAt });
      expect(replaced).not.toHaveProperty('severity');
      expect((replaced.updatedAt as string) > (created.updatedAt as string)).toBe(true);

      const third = await (
        await put(`reports/${id}`, { title: 'three' })
      ).json<{
        updatedAt: string;
      }>();
      expect(third.updatedAt > (replaced.updatedAt as string)).toBe(true);

      const got = await (
        await SELF.fetch(`${HOST}/api/db/reports/${id}`, { headers })
      ).json<Record<string, unknown>>();
      expect(got).toEqual(third);
    });

    it('accepts dotted, coloned and month ids', async () => {
      for (const id of ['2026-11', 'months', 'a.b:c_d-e']) {
        expect((await put(`idx/${encodeURIComponent(id)}`, { ok: true })).status).toBe(201);
      }
    });

    it('rejects bad ids and non-object bodies', async () => {
      for (const id of ['-lead', '.hidden', 'has%20space', 'x'.repeat(201), 'slash%2Fid']) {
        expect((await put(`idx/${id}`, { ok: true })).status).toBe(400);
      }
      expect((await put('idx/ok', [1, 2])).status).toBe(400);
      expect((await put('idx/ok', 'null')).status).toBe(400);
      expect((await put('idx/ok', 'not json')).status).toBe(400);
    });

    it('refuses reserved plugin collections', async () => {
      expect((await put('_plugin:comments/x', { createdBy: 'spoofed' })).status).toBe(403);
    });

    it('namespaces the doc by the x-brisk-site header', async () => {
      const mine = { ...headers, 'x-brisk-site': 'put-a' };
      const theirs = { ...headers, 'x-brisk-site': 'put-b' };
      expect((await put('notes/shared-id', { owner: 'a' }, mine)).status).toBe(201);
      // Same collection and id on another site is a separate doc, not a replace.
      expect((await put('notes/shared-id', { owner: 'b' }, theirs)).status).toBe(201);
      const a = await (
        await SELF.fetch(`${HOST}/api/db/notes/shared-id`, { headers: mine })
      ).json<{ owner: string }>();
      expect(a.owner).toBe('a');
    });
  });

  it('rejects malformed x-brisk-site headers', async () => {
    const res = await SELF.fetch(`${HOST}/api/db/notes`, {
      headers: { 'x-brisk-site': 'home/../sneaky' },
    });
    expect(res.status).toBe(400);
  });
});

describe('file uploads', () => {
  it('stores and serves uploads', async () => {
    const form = new FormData();
    form.append('files', new File(['png-bytes'], 'pic.png', { type: 'image/png' }));
    const res = await SELF.fetch(`${HOST}/api/fs/upload`, {
      method: 'POST',
      headers: { 'x-brisk-site': 'uploads-test' },
      body: form,
    });
    const { files } = await res.json<{ files: { url: string; name: string }[] }>();
    expect(files[0]!.name).toBe('pic.png');

    const served = await SELF.fetch(`${HOST}${files[0]!.url}`);
    expect(served.status).toBe(200);
    expect(await served.text()).toBe('png-bytes');
  });
});

// The same range assertions the Node assembly runs, here against R2.
runServingParity((path, init) => SELF.fetch(`${HOST}${path}`, init));

describe('ai', () => {
  it('explains itself when no provider is configured', async () => {
    const res = await SELF.fetch(`${HOST}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(res.status).toBe(501);
  });
});

describe('content-type response headers', () => {
  it('serves each file with the Content-Type its extension implies', async () => {
    // deployForm hardcodes text/html on every File, but deploySite always
    // derives the stored Content-Type from the path extension — so the served
    // header must match contentType(), not the form's File.type.
    await SELF.fetch(`${HOST}/api/deploy/mimes`, {
      method: 'POST',
      body: deployForm({
        'index.html': '<h1>hi</h1>',
        'about.html': '<h1>about</h1>',
        'style.css': 'body{color:red}',
        'app.js': 'console.log(1)',
        'logo.svg': '<svg></svg>',
        'legacy.htm': '<h1>legacy</h1>',
      }),
    });

    const cases: [string, string][] = [
      ['/s/mimes/', 'text/html; charset=utf-8'],
      ['/s/mimes/index.html', 'text/html; charset=utf-8'],
      ['/s/mimes/legacy.htm', 'text/html; charset=utf-8'],
      ['/s/mimes/style.css', 'text/css; charset=utf-8'],
      ['/s/mimes/app.js', 'text/javascript; charset=utf-8'],
      ['/s/mimes/logo.svg', 'image/svg+xml'],
    ];
    for (const [path, type] of cases) {
      const res = await SELF.fetch(`${HOST}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(type);
    }

    // extensionless resolution still lands on about.html as text/html
    const about = await SELF.fetch(`${HOST}/s/mimes/about`);
    expect(about.status).toBe(200);
    expect(about.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(stripWidgets(await about.text())).toBe('<h1>about</h1>');

    // raw endpoint serves the exact file with its content-type
    const raw = await SELF.fetch(`${HOST}/api/sites/mimes/raw/style.css`);
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(await raw.text()).toBe('body{color:red}');
  });

  it('round-trips an upload Content-Type and keeps its safety headers', async () => {
    const form = new FormData();
    form.append('files', new File(['png-bytes'], 'pic.png', { type: 'image/png' }));
    const res = await SELF.fetch(`${HOST}/api/fs/upload`, {
      method: 'POST',
      headers: { 'x-brisk-site': 'mime-uploads' },
      body: form,
    });
    const { files } = await res.json<{ files: { url: string }[] }>();

    const served = await SELF.fetch(`${HOST}${files[0]!.url}`);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    // The refactor must preserve the download-safety headers on apex uploads.
    expect(served.headers.get('content-disposition')).toBe('attachment');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('realtime websocket', () => {
  // A socket wrapper with a queue + a next() that rejects on timeout, so a
  // missing message fails the test fast instead of hanging the whole suite.
  async function openSocket(site: string) {
    const res = await SELF.fetch(`${HOST}/api/ws?site=${site}`, {
      headers: { Upgrade: 'websocket' },
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const queue: unknown[] = [];
    let wake: (() => void) | null = null;
    ws.addEventListener('message', (e: MessageEvent) => {
      queue.push(JSON.parse(e.data as string));
      wake?.();
    });
    ws.accept();
    const next = (timeoutMs = 2000): Promise<any> =>
      new Promise((resolve, reject) => {
        if (queue.length) return resolve(queue.shift());
        const timer = setTimeout(() => {
          wake = null;
          reject(new Error('timed out waiting for a websocket message'));
        }, timeoutMs);
        wake = () => {
          clearTimeout(timer);
          wake = null;
          resolve(queue.shift());
        };
      });
    return { ws, next };
  }

  it('greets with the authenticated identity and delivers db events to the same site', async () => {
    const site = 'ws-db';
    const { ws, next } = await openSocket(site);

    // hello proves identity propagates through rooms.connect (x-brisk-user).
    const hello = await next();
    expect(hello.t).toBe('hello');
    expect(hello.you).toMatchObject({ email: 'dev@localhost', name: 'Dev' });

    ws.send(JSON.stringify({ t: 'db:sub', collection: 'msgs' }));

    // The db POST targets the same room via x-brisk-site (host localhost would
    // otherwise resolve to 'home'); the site and the socket's ?site must match.
    const created = await (
      await SELF.fetch(`${HOST}/api/db/msgs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-brisk-site': site },
        body: JSON.stringify({ text: 'over the wire' }),
      })
    ).json<{ id: string }>();

    const event = await next();
    expect(event).toMatchObject({
      t: 'db',
      event: 'create',
      collection: 'msgs',
      doc: { id: created.id, text: 'over the wire' },
    });

    const put = (text: string) =>
      SELF.fetch(`${HOST}/api/db/msgs/chosen`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-brisk-site': site },
        body: JSON.stringify({ text }),
      });
    await put('new');
    expect(await next()).toMatchObject({ event: 'create', doc: { id: 'chosen', text: 'new' } });
    await put('replaced');
    expect(await next()).toMatchObject({
      event: 'update',
      doc: { id: 'chosen', text: 'replaced' },
    });

    ws.close();
  });

  it('pushes a comment made by the comments action to a socket opened with ?site=', async () => {
    const site = 'ws-comments';
    await SELF.fetch(`${HOST}/api/deploy/${site}`, {
      method: 'POST',
      body: deployForm({ 'index.html': '<h1>x</h1>' }),
    });
    const { ws, next } = await openSocket(site);
    expect((await next()).t).toBe('hello');
    ws.send(JSON.stringify({ t: 'db:sub', collection: '_plugin:comments' }));

    const res = await SELF.fetch(`${HOST}/api/plugins/comments/actions/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ args: { site, text: 'live on every site' } }),
    });
    expect(res.status).toBe(200);
    expect(await next()).toMatchObject({
      t: 'db',
      collection: '_plugin:comments',
      event: 'create',
      doc: { text: 'live on every site', createdBy: 'Dev' },
    });

    ws.close();
  });

  it('relays a channel send with the sender identity to a second socket', async () => {
    const site = 'ws-chan';
    const a = await openSocket(site);
    const b = await openSocket(site);
    expect((await a.next()).t).toBe('hello');
    expect((await b.next()).t).toBe('hello');

    // Both join, then drain the presence broadcasts each join triggers so the
    // queues hold only the channel message we assert on next.
    a.ws.send(JSON.stringify({ t: 'join', channel: 'lobby' }));
    expect((await a.next()).t).toBe('presence');
    b.ws.send(JSON.stringify({ t: 'join', channel: 'lobby' }));
    expect((await a.next()).t).toBe('presence'); // b's join re-broadcasts to a
    expect((await b.next()).t).toBe('presence');

    a.ws.send(JSON.stringify({ t: 'send', channel: 'lobby', data: { hi: 1 } }));
    const msg = await b.next();
    expect(msg).toMatchObject({
      t: 'msg',
      channel: 'lobby',
      data: { hi: 1 },
      from: { email: 'dev@localhost' },
    });

    a.ws.close();
    b.ws.close();
  });
});
