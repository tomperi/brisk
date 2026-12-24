import { Hono, type Context, type Handler, type MiddlewareHandler } from 'hono';
import { AiNotConfiguredError, chat } from './ai';
import {
  auth,
  authRoutes,
  cliConsent,
  cliMint,
  inOnlyAsOpenPage,
  isSnapshot,
  isVisitor,
  OPEN_PAGES,
  publicScheme,
  SHELL_ASSETS,
  snapshotCookie,
  type SchemeSource,
} from './auth';
import { DocStore, isValidDocId } from './docs';
import { MAX_DESCRIPTION, SuggestNotConfiguredError, suggestLabels } from './suggest';
import { contentType } from './mime';
import {
  deleteSite,
  deploySite,
  getFile,
  getSite,
  isValidSiteName,
  listFiles,
  listLabels,
  listSites,
  MAX_LABELS,
  normalizeLabel,
  pageOfSites,
  parseLabels,
  serveSite,
  siteFromHost,
  sitePlugins,
  updateLabels,
  type DeployFile,
  type SiteInfo,
} from './sites';
import type { AppEnv, Env } from './env';
import { version } from '../package.json';
import type { DbEvent, Platform } from './platform/types';
import { snapshotKey, takeSnapshot } from './snapshots';
import { notModified, parseRange, serveStored } from './range';
import { PLUGINS } from './plugins';
import { resolveEnabled, withMandatory } from './plugins/resolve';
import { registerPluginRoutes } from './plugins/routes';
import { recordUser, searchUsers, UserSearchError } from './users';
import { injectWidgets } from './plugins/inject';
import { PLUGIN_COLLECTION_PREFIX, type Plugin } from './plugins/types';

const MAX_DEPLOY_FILES = 2000;

/** A site's files (one deploy) and any single upload both cap at 10 MB — keeps
 *  a leaked token or runaway script from filling the R2 free tier. */
const MAX_SITE_BYTES = 10 * 1024 * 1024;
const tooLarge = (bytes: number): boolean => bytes > MAX_SITE_BYTES;

/** Every File in the form's `files` field, whatever Hono parsed it into. */
function formFiles(body: Record<string, unknown>): File[] {
  const raw = body['files'];
  return (Array.isArray(raw) ? raw : [raw]).filter((f): f is File => f instanceof File);
}

/** The site's brisk.json `plugins` map, sent by the CLI as an x-brisk-plugins
 *  header. Malformed input is ignored (deploys never fail over a bad map). */
function parseRequestedPlugins(header: string | undefined): Record<string, boolean> {
  if (!header) return {};
  try {
    const value = JSON.parse(header);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, boolean> = {};
    for (const [id, on] of Object.entries(value)) if (typeof on === 'boolean') out[id] = on;
    return out;
  } catch {
    return {};
  }
}

/** The site's labels, sent as an x-brisk-labels JSON array. Unlike plugins, a
 *  bad value fails the deploy: labels are typed by people, and silently dropping
 *  a typo would hide it. No header = `undefined` = keep the current labels. */
function requestedLabels(header: string | undefined): { labels?: string[] } | { error: string } {
  if (header === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    return { error: 'x-brisk-labels must be a JSON array of strings' };
  }
  return parseLabels(value);
}

/**
 * Site URLs adapt to however the requester reached the instance: subdomain
 * form only when the request actually came through BASE_HOST, path form on
 * any other host (localhost, workers.dev, a self-hoster's alternate domain).
 * Otherwise local dev would hand out production links. The scheme comes from
 * publicScheme, not the request — behind a TLS-terminating proxy the request
 * arrives over http, and these URLs are what the CLI prints and the dashboard
 * links to after a deploy.
 */
export function siteUrl(c: { env: Env } & SchemeSource, site: string): string {
  const url = new URL(c.req.url);
  const base = c.env.BASE_HOST;
  const viaBase = base && (url.host === base || url.host.endsWith(`.${base}`));
  // Judge the host this link will name, not the one the request arrived on:
  // reached at a bare IP while BASE_HOST is set, the path-form link names the
  // IP — so it is the IP's scheme that decides, not BASE_HOST's.
  const named = viaBase ? `${site}.${base}` : url.host;
  const scheme = publicScheme(c, named);
  return viaBase ? `${scheme}://${named}/` : `${scheme}://${named}/s/${site}/`;
}

const snapshotsOn = (env: Env): boolean => env.SNAPSHOTS === 'on';

const snapshotRequest = async (c: Context<AppEnv>, site: string) => ({
  url: siteUrl(c, site),
  cookie: await snapshotCookie(c.env),
  baseHost: c.env.BASE_HOST,
});

/** A site as the API reports it. The snapshot fields exist only while SNAPSHOTS
 *  is on, which is how the dashboard knows whether there is a gallery. */
function siteJson(c: Context<AppEnv>, info: SiteInfo) {
  const { snapshot, snapshotStale, ...site } = info;
  const json = { ...site, url: siteUrl(c, site.name) };
  if (!snapshotsOn(c.env)) return json;
  const size = snapshot?.match(/-(\d+)x(\d+)$/);
  return {
    ...json,
    snapshot: snapshot && {
      url: `/api/sites/${site.name}/snapshot?v=${snapshot}`,
      width: Number(size?.[1]),
      height: Number(size?.[2]),
    },
    snapshotStale,
  };
}

/**
 * Visitors on a public instance get edge-cached responses, so a busy demo
 * costs ~zero R2/D1 operations; members always see fresh data. The cache key
 * drops the query string — site files and the sites list don't vary by it, and
 * keeping it would let `?x=<random>` bust the cache on every request.
 */
async function visitorCached(
  c: Context<AppEnv>,
  build: () => Promise<Response | null>,
  maxAge = 300,
  cacheSite = '',
): Promise<Response | null> {
  if (!isVisitor(c.var.user)) return build();
  const url = new URL(c.req.raw.url);
  url.search = '';
  // Key on the actually-served site, not just the URL. Otherwise a visitor who
  // picks a site via x-brisk-site could cache its content under another site's
  // URL, and the next header-less visitor would be served the poisoned copy.
  if (cacheSite) url.searchParams.set('__site', cacheSite);
  // Site urls in the body carry the derived scheme, which comes from a request
  // header — so it varies the response and has to vary the key, or one visitor's
  // X-Forwarded-Proto rewrites the links every other visitor is handed. It goes
  // in a search param rather than url.protocol: the protocol setter drops a port
  // that is the new scheme's default, so `host:443` would collapse onto the
  // clean host's key and serve it that visitor's body.
  url.searchParams.set('__proto', publicScheme(c, url.host));
  const key = url.toString();
  const cache = c.var.platform.cache;
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await build();
  if (!res) return null;
  // Buffer the body so the cached copy doesn't keep the storage stream open.
  const body = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  headers.set('cache-control', `public, max-age=${maxAge}`);
  c.var.platform.waitUntil(cache.put(key, new Response(body.slice(0), { headers })));
  return new Response(body, { headers });
}

export function createApp(
  makePlatform: (c: Context<AppEnv>) => Platform,
  wsRoute?: MiddlewareHandler<AppEnv>,
  plugins: Plugin[] = PLUGINS,
): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  // The CLI compares this with its own version and says when to update. Set on
  // the final response so early returns, raw Responses and cache hits carry it.
  app.use('/api/*', async (c, next) => {
    await next();
    if (c.res.status === 101) return;
    try {
      c.res.headers.set('x-brisk-version', version);
    } catch {
      c.res = new Response(c.res.body, c.res);
      c.res.headers.set('x-brisk-version', version);
    }
  });

  // Inject the platform first so every route — including the mounted auth
  // routes — can reach storage/db/rooms/cache via c.var.platform.
  app.use('*', async (c, next) => {
    c.set('platform', makePlatform(c));
    return next();
  });

  app.route('', authRoutes());

  // Site context: explicit header (set by the SDK) beats subdomain; the bare
  // host is the dashboard, which is itself just a site named `home`.
  app.use('*', async (c, next) => {
    const fromHeader = c.req.header('x-brisk-site');
    if (fromHeader && fromHeader !== 'home' && !isValidSiteName(fromHeader)) {
      return c.json({ error: 'invalid x-brisk-site header' }, 400);
    }
    const fromHost = siteFromHost(new URL(c.req.url).host, c.env.BASE_HOST);
    c.set('site', fromHeader || fromHost || 'home');
    return next();
  });

  // Harden the JSON API and auth surfaces: never sniff, never be framed. (User
  // sites are deliberately excluded — serving arbitrary framable HTML is the
  // product; the dashboard assets get their own headers in the catch-all.)
  const denyFrameNoSniff = async (c: Context<AppEnv>, next: () => Promise<void>) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    await next();
  };
  app.use('/api/*', denyFrameNoSniff);
  app.use('/auth/*', denyFrameNoSniff);

  app.use('*', auth());

  app.use('*', async (c, next) => {
    c.var.platform.waitUntil(
      recordUser(c.var.platform.db, c.var.user).catch((err: unknown) =>
        console.error('[brisk] could not record user (is migration 0006 applied?):', err),
      ),
    );
    return next();
  });

  // ---- identity ----------------------------------------------------------

  app.get('/api/me', (c) => c.json(c.var.user));

  app.get('/api/users', async (c) => {
    const limit = c.req.query('limit');
    try {
      return c.json(
        await searchUsers(c.var.platform.db, {
          q: c.req.query('q'),
          cursor: c.req.query('cursor'),
          limit: limit === undefined ? undefined : Number(limit),
        }),
      );
    } catch (err) {
      if (err instanceof UserSearchError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });

  // Behind the auth gate on purpose: `brisk login` needs the user resolved.
  // GET confirms (consent page for browser sessions); POST mints the token.
  app.get('/auth/cli', cliConsent());
  app.post('/auth/cli', cliMint());

  // ---- database ----------------------------------------------------------

  const publish = (c: Context<AppEnv>, site: string, event: DbEvent) => {
    c.var.platform.waitUntil(c.var.platform.rooms.publish(site, event));
  };

  registerPluginRoutes(app, plugins, publish);

  app.get('/api/db', async (c) => {
    const store = new DocStore(c.var.platform.db);
    return c.json({ collections: await store.collections(c.var.site) });
  });

  app.get('/api/db/:collection', async (c) => {
    const store = new DocStore(c.var.platform.db);
    const docs = await store.list(c.var.site, c.req.param('collection'), {
      limit: Number(c.req.query('limit')) || undefined,
      sort: c.req.query('sort'),
    });
    return c.json({ docs });
  });

  // Plugin-owned collections (`_plugin:*`) are writable only through their
  // plugin's action handlers, which server-stamp the author and keep the audit
  // trail append-only. The generic db routes may read them — the widget
  // subscribes that way — but refuse direct writes, or any teammate could forge
  // an author, hard-delete past the soft-delete, or fabricate audit events. A
  // namespace reservation, not a permission: everyone uses the plugin equally
  // through its actions.
  const isPluginCollection = (name: string) => name.startsWith(PLUGIN_COLLECTION_PREFIX);
  const reservedCollection = (c: Context<AppEnv>) => c.json({ error: 'reserved collection' }, 403);

  app.post('/api/db/:collection', async (c) => {
    const collection = c.req.param('collection');
    if (isPluginCollection(collection)) return reservedCollection(c);
    const fields = await c.req.json<Record<string, unknown>>();
    const doc = await new DocStore(c.var.platform.db).create(c.var.site, collection, fields);
    publish(c, c.var.site, { collection, event: 'create', doc });
    return c.json(doc, 201);
  });

  app.get('/api/db/:collection/:id', async (c) => {
    const doc = await new DocStore(c.var.platform.db).get(
      c.var.site,
      c.req.param('collection'),
      c.req.param('id'),
    );
    return doc ? c.json(doc) : c.json({ error: 'not found' }, 404);
  });

  app.patch('/api/db/:collection/:id', async (c) => {
    const collection = c.req.param('collection');
    if (isPluginCollection(collection)) return reservedCollection(c);
    const fields = await c.req.json<Record<string, unknown>>();
    const doc = await new DocStore(c.var.platform.db).update(
      c.var.site,
      collection,
      c.req.param('id'),
      fields,
    );
    if (!doc) return c.json({ error: 'not found' }, 404);
    publish(c, c.var.site, { collection, event: 'update', doc });
    return c.json(doc);
  });

  // Upsert under a caller-chosen id: a full replace, unlike PATCH's merge.
  app.put('/api/db/:collection/:id', async (c) => {
    const collection = c.req.param('collection');
    if (isPluginCollection(collection)) return reservedCollection(c);
    const id = c.req.param('id');
    if (!isValidDocId(id)) return c.json({ error: 'invalid id' }, 400);
    const fields = await c.req.json<unknown>().catch(() => null);
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
      return c.json({ error: 'body must be a JSON object' }, 400);
    }
    const { doc, created } = await new DocStore(c.var.platform.db).set(
      c.var.site,
      collection,
      id,
      fields as Record<string, unknown>,
    );
    publish(c, c.var.site, { collection, event: created ? 'create' : 'update', doc });
    return c.json(doc, created ? 201 : 200);
  });

  app.delete('/api/db/:collection/:id', async (c) => {
    const collection = c.req.param('collection');
    if (isPluginCollection(collection)) return reservedCollection(c);
    const id = c.req.param('id');
    const deleted = await new DocStore(c.var.platform.db).delete(c.var.site, collection, id);
    if (!deleted) return c.json({ error: 'not found' }, 404);
    publish(c, c.var.site, { collection, event: 'delete', id });
    return c.json({ ok: true });
  });

  // ---- file uploads ------------------------------------------------------

  app.post('/api/fs/upload', async (c) => {
    const files = formFiles(await c.req.parseBody({ all: true }));
    if (!files.length) return c.json({ error: 'no files in form field "files"' }, 400);
    if (tooLarge(files.reduce((n, f) => n + f.size, 0))) {
      return c.json({ error: 'upload too large (max 10 MB)' }, 413);
    }

    const uploaded = await Promise.all(
      files.map(async (file) => {
        const id = crypto.randomUUID().slice(0, 8);
        const name = file.name.replaceAll('/', '_') || 'file';
        await c.var.platform.storage.put(`uploads/${c.var.site}/${id}/${name}`, file.stream(), {
          contentType: file.type || contentType(name),
        });
        return {
          name,
          url: `/files/${c.var.site}/${id}/${encodeURIComponent(name)}`,
          size: file.size,
          type: file.type,
        };
      }),
    );
    return c.json({ files: uploaded });
  });

  app.get('/files/:site/:id/:name', async (c) => {
    const { site, id, name } = c.req.param();
    const res = await serveStored(
      c.var.platform.storage,
      `uploads/${site}/${id}/${name}`,
      c.req.raw.headers,
      (stored) => stored,
    );
    if (!res) return c.notFound();
    res.headers.set('cache-control', 'public, max-age=31536000, immutable');
    // Uploads carry a client-supplied Content-Type and are served from the apex
    // origin. Never let one render inline as a document: don't sniff, and force
    // a download. Subresource use (<img>, <script src>) is unaffected.
    res.headers.set('x-content-type-options', 'nosniff');
    res.headers.set('content-disposition', 'attachment');
    return res;
  });

  // ---- ai ----------------------------------------------------------------

  app.post('/api/ai/chat', async (c) => {
    const req = await c.req.json().catch(() => null);
    try {
      // A bare string is shorthand for one user message — nice from curl.
      if (typeof req === 'string') {
        return c.json(await chat(c.env, { messages: [{ role: 'user', content: req }] }));
      }
      if (!Array.isArray(req?.messages)) {
        return c.json({ error: 'expected { messages: [...] } or a string' }, 400);
      }
      const { messages, system, model, maxTokens } = req;
      return c.json(await chat(c.env, { messages, system, model, maxTokens }));
    } catch (err) {
      if (err instanceof AiNotConfiguredError) return c.json({ error: err.message }, 501);
      throw err;
    }
  });

  // ---- sites & deploys ---------------------------------------------------

  // The one /api/ route visitors may hit (the dashboard's list). Cache it for
  // them too — uncached it's a full-table D1 read on every anonymous request.
  // With `limit` it answers one page of a search; without, every site (older CLIs, the comments widget).
  app.get('/api/sites', async (c) => {
    const everySite = async () =>
      (await visitorCached(
        c,
        async () => c.json({ sites: (await listSites(c.var.platform)).map((s) => siteJson(c, s)) }),
        60,
      ))!; // build() never returns null here
    const { q, labels, page, limit } = c.req.query();
    if (limit === undefined) return everySite();

    const search = {
      q,
      labels: labels?.split(',').map(normalizeLabel).filter(Boolean),
      page: Number(page),
      limit: Number(limit),
    };
    const snapshots = snapshotsOn(c.env);
    if (!isVisitor(c.var.user)) {
      const found = pageOfSites(await listSites(c.var.platform), search);
      return c.json({ ...found, sites: found.sites.map((s) => siteJson(c, s)), snapshots });
    }
    // Searching the cached list keeps a visitor's random `q` away from D1.
    const all = await (await everySite()).json<{ sites: SiteInfo[] }>();
    c.header('cache-control', 'public, max-age=60');
    return c.json({ ...pageOfSites(all.sites, search), snapshots });
  });

  app.get('/api/labels', async (c) => c.json({ labels: await listLabels(c.var.platform) }));

  app.get('/api/labels/suggested', async (c) => {
    const description = (c.req.query('description') ?? '').trim();
    if (!description) return c.json({ error: 'pass ?description=<what the site is>' }, 400);
    if (description.length > MAX_DESCRIPTION) {
      return c.json({ error: `description is over ${MAX_DESCRIPTION} characters` }, 400);
    }
    try {
      const labels = await suggestLabels(c.env, description, await listLabels(c.var.platform));
      return c.json({ labels, match: labels.length > 0 });
    } catch (err) {
      if (err instanceof SuggestNotConfiguredError) return c.json({ error: err.message }, 501);
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  // Labels change without a deploy: PUT replaces them, PATCH adds and removes.
  const labelsBody = async (c: Context<AppEnv>): Promise<unknown> =>
    c.req.json().catch(() => undefined);
  const labelsResponse = (
    c: Context<AppEnv>,
    result: SiteInfo | { error: string } | null,
  ): Response => {
    if (!result) return c.json({ error: 'site not found' }, 404);
    if ('error' in result) return c.json({ error: result.error }, 'conflict' in result ? 409 : 400);
    return c.json(siteJson(c, result));
  };

  app.put('/api/sites/:name/labels', async (c) => {
    const parsed = parseLabels(await labelsBody(c));
    if ('error' in parsed) return c.json({ error: parsed.error }, 400);
    return labelsResponse(
      c,
      await updateLabels(c.var.platform, c.req.param('name'), () => parsed, { guarded: false }),
    );
  });

  app.patch('/api/sites/:name/labels', async (c) => {
    const body = await labelsBody(c);
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    if (!keys.length || keys.some((k) => k !== 'add' && k !== 'remove')) {
      return c.json({ error: 'expected { "add": [...], "remove": [...] }' }, 400);
    }
    const { add = [], remove = [] } = body as { add?: unknown; remove?: unknown };
    const adding = parseLabels(add);
    if ('error' in adding) return c.json({ error: adding.error }, 400);
    const removing = parseLabels(remove, { capped: false });
    if ('error' in removing) return c.json({ error: removing.error }, 400);
    return labelsResponse(
      c,
      await updateLabels(c.var.platform, c.req.param('name'), (current) => {
        const kept = current.filter((l) => !removing.labels.includes(l));
        const labels = [...new Set([...kept, ...adding.labels])];
        return labels.length > MAX_LABELS
          ? { error: `too many labels (max ${MAX_LABELS})` }
          : { labels };
      }),
    );
  });

  app.get('/api/sites/:name', async (c) => {
    const site = await getSite(c.var.platform, c.req.param('name'));
    return site ? c.json(siteJson(c, site)) : c.json({ error: 'not found' }, 404);
  });

  app.get('/api/sites/:name/snapshot', async (c) => {
    const name = c.req.param('name');
    const image = await visitorCached(c, async () => {
      const id = snapshotsOn(c.env) && (await getSite(c.var.platform, name))?.snapshot;
      const stored = id && (await c.var.platform.storage.get(snapshotKey(name, id)));
      if (!stored) return null;
      return new Response(stored.body, {
        headers: {
          'content-type': stored.contentType ?? 'image/jpeg',
          'cache-control':
            c.req.query('v') === id ? 'private, max-age=31536000, immutable' : 'no-cache',
        },
      });
    });
    return image ?? c.json({ error: 'no snapshot' }, 404);
  });

  // Takes one now: for sites deployed before SNAPSHOTS was on, or whose content
  // moved on without a deploy.
  app.post('/api/sites/:name/snapshot', async (c) => {
    if (!snapshotsOn(c.env)) return c.json({ error: 'snapshots are off (SNAPSHOTS=on)' }, 501);
    const { platform } = c.var;
    const name = c.req.param('name');
    if (!(await getSite(platform, name))) return c.json({ error: 'site not found' }, 404);
    try {
      await takeSnapshot(platform, name, { ...(await snapshotRequest(c, name)), settleMs: 0 });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
    const site = await getSite(platform, name);
    return site ? c.json(siteJson(c, site)) : c.json({ error: 'site not found' }, 404);
  });

  app.get('/api/sites/:name/files', async (c) =>
    c.json({ files: await listFiles(c.var.platform, c.req.param('name')) }),
  );

  // Exact file from a site's live deploy — lets `brisk pull` remix any site.
  app.get('/api/sites/:name/raw/*', async (c) => {
    const name = c.req.param('name');
    const path = new URL(c.req.url).pathname.slice(`/api/sites/${name}/raw/`.length);
    const file = await getFile(c.var.platform, name, decodeURIComponent(path));
    return file ?? c.json({ error: 'not found' }, 404);
  });

  app.delete('/api/sites/:name', async (c) => {
    const existed = await deleteSite(c.var.platform, c.req.param('name'));
    if (!existed) return c.json({ error: 'site not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/deploy/:name', async (c) => {
    const site = c.req.param('name');
    if (!isValidSiteName(site)) {
      return c.json({ error: 'site names are lowercase letters, digits, and dashes' }, 400);
    }
    const files: DeployFile[] = formFiles(await c.req.parseBody({ all: true }))
      .map((file) => ({ path: file.name.replace(/^\/+/, ''), file }))
      .filter(({ path }) => path && !path.split('/').includes('..'));
    if (!files.length) return c.json({ error: 'no files in form field "files"' }, 400);
    const labelled = requestedLabels(c.req.header('x-brisk-labels'));
    if ('error' in labelled) return c.json({ error: labelled.error }, 400);
    if (files.length > MAX_DEPLOY_FILES) {
      return c.json({ error: `too many files (max ${MAX_DEPLOY_FILES})` }, 400);
    }
    if (tooLarge(files.reduce((n, { file }) => n + file.size, 0))) {
      return c.json({ error: 'site too large (max 10 MB)' }, 413);
    }

    // The self-asserted deployer identity (spoofable by design). On AUTH=none
    // everyone is 'Dev', so ownership only has teeth on AUTH=google.
    const who = c.req.header('x-brisk-username') || c.var.user.name || c.var.user.email;
    const force = ['1', 'true'].includes(c.req.query('force') ?? '');
    // A trust-based footgun guard, never a permission: deploying over someone
    // else's site needs an explicit --force. NULL/unowned sites never block.
    const existing = await getSite(c.var.platform, site);
    if (existing?.owner && existing.owner !== who && !force) {
      return c.json(
        {
          error: `site "${site}" is owned by ${existing.owner} — pass --force to overwrite`,
          code: 'owned',
          owner: existing.owner,
        },
        409,
      );
    }

    // Resolve the retention flag here (the route has c.env); deploySite itself
    // is platform-only and takes the decision as a boolean.
    const requested = parseRequestedPlugins(c.req.header('x-brisk-plugins'));
    const enabled = resolveEnabled(plugins, requested);
    const info = await deploySite(
      c.var.platform,
      site,
      files,
      who,
      c.env.DEPLOY_HISTORY === 'on',
      enabled,
      labelled.labels,
    );
    if (snapshotsOn(c.env)) {
      c.var.platform.waitUntil(
        takeSnapshot(c.var.platform, site, await snapshotRequest(c, site)).catch((err: unknown) =>
          console.error(`[brisk] no snapshot of ${site} (is migration 0007 applied?):`, err),
        ),
      );
    }
    return c.json(siteJson(c, info));
  });

  // ---- realtime ----------------------------------------------------------

  // The websocket route is the one genuinely platform-specific handler: on
  // Cloudflare the upgrade is answered in-band (101 Response); on Node it arrives
  // on the HTTP 'upgrade' event and is handled by an upgradeWebSocket middleware.
  // Cloudflare uses this default; the Node entry passes an override.
  const defaultWsRoute: Handler<AppEnv> = (c) => {
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
      return c.json({ error: 'expected a websocket upgrade' }, 426);
    }
    // Browsers can't set headers on websocket connects, so path-mode pages
    // pass their site as a query param instead — validated like the header.
    const fromQuery = c.req.query('site');
    if (fromQuery && !isValidSiteName(fromQuery)) {
      return c.json({ error: 'invalid site' }, 400);
    }
    const site = fromQuery || c.var.site;
    return c.var.platform.rooms.connect(site, c.req.raw, c.var.user);
  };
  app.get('/api/ws', wsRoute ?? defaultWsRoute);

  // ---- static serving ----------------------------------------------------

  const serveSiteFor = async (
    c: Context<AppEnv>,
    site: string,
    path: string,
  ): Promise<Response | null> => {
    const build = async (): Promise<Response | null> => {
      const res = await serveSite(c.var.platform, site, path, c.req.raw.headers);
      // Members get widgets; visitors (edge-cached, signed-out) never do — the
      // widget is behind auth, and comments are internal review tooling. Nor does
      // the screenshot browser: a picture shows the site, not the tools on it.
      if (!res || isVisitor(c.var.user) || isSnapshot(c.var.user)) return res;
      // A legacy site (plugins column NULL) never had a set resolved; fall back
      // to the registry defaults so default-on plugins appear without a
      // re-deploy. An explicit stored [] (opt-out) is respected as-is.
      const stored =
        (await sitePlugins(c.var.platform, site)).plugins ?? resolveEnabled(plugins, {});
      // Fold in any (now-)mandatory plugin the stored set predates, so
      // "mandatory is always on" holds without a redeploy.
      const enabled = withMandatory(plugins, stored);
      return injectWidgets(res, plugins, enabled, site);
    };
    // The visitor cache holds whole files under a key that ignores Range, so a
    // slice must neither be stored there (it would be served as the full file)
    // nor answered from it. A seek goes to storage, uncached.
    const res = parseRange(c.req.header('range'))
      ? await build()
      : await visitorCached(c, build, 300, site);
    return res && notModified(c.req.raw.headers, res);
  };

  // Plugin widget bundles: authed (see visitorAllowed), served from worker
  // assets at /plugins/<id>/widget.js — the one fixed name the widget builder
  // emits. Registered before the catch-all.
  app.get('/_plugins/:id/widget.js', async (c) => {
    const id = c.req.param('id');
    if (!plugins.some((p) => p.id === id && p.widget)) return c.notFound();
    const asset = await c.var.platform.assets.fetch(`/plugins/${id}/widget.js`);
    if (!asset.ok) return c.notFound();
    return securedAsset(asset);
  });

  // Path mode: /s/<site>/... works on any host (workers.dev, local dev).
  app.get('/s/:site/*', async (c) => {
    const site = c.req.param('site');
    const path = new URL(c.req.url).pathname.slice(`/s/${site}`.length);
    const deployed = await serveSiteFor(c, site, path);
    if (deployed) return deployed;
    const exists = Boolean(await getSite(c.var.platform, site));
    return notFoundPage(site, path, exists, `/s/${site}/`);
  });
  app.get('/s/:site', (c) => c.redirect(`/s/${c.req.param('site')}/`));

  // The open pages (OPEN_PAGES in auth.ts) are readable with no login, so they
  // come from the worker's own assets and never from a deployed site: through
  // the catch-all, a site named `home` could publish a file under one of these
  // names — or its `.html` twin — to the whole internet, and the visitor cache
  // would keep serving it after the site was deleted. Apex only; on a site's
  // own host the path falls through to that site's file, for members.
  for (const path of OPEN_PAGES) {
    app.get(path, async (c, next) => {
      if (siteFromHost(new URL(c.req.url).host, c.env.BASE_HOST) !== null) return next();
      if (SHELL_ASSETS.has(path) && !inOnlyAsOpenPage(c)) return next();
      const asset = await c.var.platform.assets.fetch(path);
      return asset.ok ? securedAsset(asset) : c.notFound();
    });
  }

  // Everything else: serve the request's site. The dashboard ships as worker
  // assets and acts as the default `home` site until someone deploys over it.
  app.get('*', async (c) => {
    const path = new URL(c.req.url).pathname;
    // Static page serving keys off the host (or the /s/<site>/ route above),
    // never the x-brisk-site header. That header is only for SDK API calls;
    // honoring it here let a visitor serve — and cache — another site's content
    // under this URL (cross-site defacement / stored XSS).
    const site = siteFromHost(new URL(c.req.url).host, c.env.BASE_HOST) ?? 'home';

    const deployed = await serveSiteFor(c, site, path);
    if (deployed) return deployed;

    if (site === 'home') {
      const asset = await c.var.platform.assets.fetch(path);
      if (asset.ok) return securedAsset(asset);
    }
    // The SDK is available on every site, deployed or not.
    if (path === '/brisk.js') {
      const asset = await c.var.platform.assets.fetch('/brisk.js');
      if (asset.ok) return securedAsset(asset);
    }
    // `home` is the dashboard, not a deployed site — a miss there is just a bad URL.
    const exists = site !== 'home' && Boolean(await getSite(c.var.platform, site));
    return notFoundPage(site, path, exists, '/');
  });

  return app;
}

/**
 * Dashboard assets (the `home` site UI, docs, brisk.js) are served from the
 * apex origin and hold the session, so they must never be framed or sniffed.
 * Asset responses have immutable headers, so re-wrap to add them.
 */
function securedAsset(asset: Response): Response {
  const headers = new Headers(asset.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  return new Response(asset.body, {
    status: asset.status,
    statusText: asset.statusText,
    headers,
  });
}

/**
 * The catch-all 404, in three shapes — "no such site" and "the site is live but
 * this path isn't" are different answers. Telling someone to `brisk deploy
 * --site X` when X is already live would invite them to overwrite it.
 */
function notFoundPage(site: string, path: string, exists: boolean, root: string): Response {
  const body = exists
    ? `<h1><em>${escapeHtml(site)}</em> is live, but there's no page at <code>${escapeHtml(path)}</code></h1>
<p><a href="${escapeHtml(root)}">← back to ${escapeHtml(site)}</a></p>`
    : site === 'home'
      ? `<h1>Nothing here</h1><p>That page doesn't exist.</p>`
      : `<h1>Nothing at <em>${escapeHtml(site)}</em> yet</h1>
<p>Claim it from any folder:</p><p><code>brisk deploy --site ${escapeHtml(site)}</code></p>`;
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>${exists ? 'Page not found' : 'Nothing here yet'}</title>
<style>body{font:16px/1.6 ui-monospace,monospace;display:grid;place-items:center;min-height:100vh;margin:0;background:#0c0c0f;color:#e8e6e0}main{text-align:center;padding:2rem}h1{font-size:1.4rem}code{background:#1c1c22;padding:.2em .5em;border-radius:6px;color:#9ee493}a{color:#9ee493}</style>
<main>${body}</main>`,
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}
