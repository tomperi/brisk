import { contentType } from './mime';
import type { Platform } from './platform/types';
import { serveStored } from './range';

export interface SiteInfo {
  name: string;
  files: number;
  bytes: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  /** Self-asserted, spoofable label set once at creation. A footgun guard,
   *  never a permission — NULL (legacy/unowned) never blocks a deploy. */
  owner: string | null;
  /** Enabled plugin ids, resolved against the registry at deploy time — or
   *  `null` for a legacy site deployed before the plugins column, which serving
   *  treats as "registry defaults", not "nothing enabled". Distinct from `[]`
   *  (an explicit opt-out), so the API doesn't report a widget-injecting legacy
   *  site as having plugins off. */
  plugins: string[] | null;
  /** Free-form tags for finding sites on the dashboard; `[]` when none. */
  labels: string[];
  /** Id of the site's picture, or `null` when none was taken yet. */
  snapshot: string | null;
  /** The live deploy has no picture yet, so `snapshot` shows an older one. */
  snapshotStale: boolean;
}

interface SiteRow {
  name: string;
  active_deploy: string;
  files: number;
  bytes: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  owner: string | null;
  plugins: string | null;
  labels: string | null;
  /** Undefined until migration 0007 is applied. */
  snapshot?: string | null;
}

/** Subdomain-safe: a site name has to be a valid DNS label. */
const SITE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Names that collide with server routes or URL conventions. */
const RESERVED = new Set(['api', 'auth', 'files', 's', 'brisk', 'www']);

export function isValidSiteName(name: string): boolean {
  return SITE_NAME.test(name) && !RESERVED.has(name);
}

/**
 * `foo.brisk.example.com` → `foo`. `foo.localhost` always works too, whatever
 * BASE_HOST says — local dev shouldn't depend on production config.
 */
export function siteFromHost(host: string, baseHost = ''): string | null {
  const bare = host.split(':')[0]!.toLowerCase();
  const bases = [...new Set([baseHost.split(':')[0]!.toLowerCase(), 'localhost'])].filter(Boolean);
  for (const base of bases) {
    if (bare === base) return null;
    if (bare.endsWith(`.${base}`)) {
      const label = bare.slice(0, -(base.length + 1));
      return label.includes('.') ? null : label;
    }
  }
  return null;
}

export const MAX_LABELS = 5;
const LABEL = /^[a-z0-9-]{1,24}$/;

/**
 * Labels are free-form, so one spelling per idea is what keeps filtering useful:
 * `Launch Kit`, `launch_kit` and `launch-kit` are the same label. Kept in step
 * with the CLI's and the dashboard's copies, which check before uploading.
 */
export const normalizeLabel = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

/** A deploy's requested labels, normalized and deduped — or why they're refused. */
export function parseLabels(
  input: unknown,
  { capped = true }: { capped?: boolean } = {},
): { labels: string[] } | { error: string } {
  if (!Array.isArray(input) || !input.every((l) => typeof l === 'string')) {
    return { error: 'labels must be a JSON array of strings' };
  }
  const labels = [...new Set(input.map(normalizeLabel))];
  const bad = labels.find((l) => !LABEL.test(l));
  if (bad !== undefined) {
    return { error: `invalid label "${bad}": 1–24 lowercase letters, digits, and dashes` };
  }
  if (capped && labels.length > MAX_LABELS) {
    return { error: `too many labels (max ${MAX_LABELS})` };
  }
  return { labels };
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function toInfo(row: SiteRow): SiteInfo {
  return {
    name: row.name,
    files: row.files,
    bytes: row.bytes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    owner: row.owner,
    plugins: row.plugins != null ? parseStringArray(row.plugins) : null,
    labels: parseStringArray(row.labels),
    snapshot: row.snapshot ?? null,
    snapshotStale: !row.snapshot?.startsWith(`${row.active_deploy}-`),
  };
}

const deployPrefix = (site: string, deploy: string) => `deploys/${site}/${deploy}/`;

/** The live-deploy pointer and enabled plugins barely change; cache per isolate. */
interface Pointer {
  deploy: string | null;
  /** The stored enabled-set, or `null` when the column is NULL — i.e. the site
   *  predates the plugins feature (or its deploy). `null` means "never resolved,
   *  fall back to the registry defaults"; `[]` means "explicitly nothing". */
  plugins: string[] | null;
}
const pointerCache = new Map<string, { value: Pointer; expires: number }>();
export const POINTER_TTL_MS = 5_000;

async function pointer(platform: Platform, site: string): Promise<Pointer> {
  const cached = pointerCache.get(site);
  if (cached && cached.expires > Date.now()) return cached.value;
  const row = await platform.db
    .prepare('SELECT active_deploy, plugins FROM sites WHERE name = ?')
    .bind(site)
    .first<{ active_deploy: string; plugins: string | null }>();
  const value: Pointer = {
    deploy: row?.active_deploy ?? null,
    plugins: row && row.plugins != null ? parseStringArray(row.plugins) : null,
  };
  pointerCache.set(site, { value, expires: Date.now() + POINTER_TTL_MS });
  return value;
}

async function activeDeploy(platform: Platform, site: string): Promise<string | null> {
  return (await pointer(platform, site)).deploy;
}

/**
 * A site's stored plugin state: whether the site exists at all (has a live
 * deploy pointer), and its enabled plugin ids — `null` for a legacy site whose
 * `plugins` column was never resolved (deployed before the feature). Callers
 * fall back to the registry defaults on `null` so a default-on plugin lights up
 * across an existing instance without re-deploying every site. `exists` lets
 * the plugin action routes tell "no such site" apart from "legacy row".
 */
export async function sitePlugins(
  platform: Platform,
  site: string,
): Promise<{ exists: boolean; plugins: string[] | null }> {
  const p = await pointer(platform, site);
  return { exists: p.deploy != null, plugins: p.plugins };
}

export async function listSites(platform: Platform): Promise<SiteInfo[]> {
  const { results } = await platform.db
    .prepare('SELECT * FROM sites ORDER BY updated_at DESC, name')
    .all<SiteRow>();
  return results.map(toInfo);
}

export const SITES_PAGE_MAX = 100;

/**
 * One page of `sites` after a search over all of them: `q` in the name, a deployer
 * or a label, and every one of `labels`. The counts cover the whole match, and a
 * page past the end is the last one.
 */
export function pageOfSites<T extends Pick<SiteInfo, 'name' | 'owner' | 'updatedBy' | 'labels'>>(
  sites: T[],
  opts: { q?: string; labels?: string[]; page?: number; limit?: number } = {},
) {
  const q = (opts.q ?? '').trim().toLowerCase();
  const wanted = opts.labels ?? [];
  // `owner` is stamped at creation and `updatedBy` is the latest deployer, so a
  // forced overwrite splits them: both count.
  const matching = sites.filter(
    (s) =>
      wanted.every((label) => s.labels.includes(label)) &&
      [s.name, s.owner, s.updatedBy, ...s.labels].some((text) => text?.toLowerCase().includes(q)),
  );
  const counts = new Map<string, number>();
  for (const { labels } of matching)
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);

  const whole = (n: number | undefined, fallback: number) =>
    Math.max(1, Math.floor(n ?? fallback) || fallback);
  const limit = Math.min(whole(opts.limit, SITES_PAGE_MAX), SITES_PAGE_MAX);
  const pages = Math.max(1, Math.ceil(matching.length / limit));
  const page = Math.min(whole(opts.page, 1), pages);
  return {
    sites: matching.slice((page - 1) * limit, page * limit),
    page,
    pages,
    limit,
    matching: matching.length,
    total: sites.length,
    labels: [...counts]
      .map(([label, n]) => ({ label, sites: n }))
      .sort((a, b) => b.sites - a.sites || a.label.localeCompare(b.label)),
  };
}

/** Every label in use with how many sites carry it, most used first. */
export async function listLabels(platform: Platform): Promise<{ label: string; sites: number }[]> {
  const { results } = await platform.db
    .prepare(
      `SELECT j.value AS label, COUNT(*) AS sites
       FROM sites, json_each(sites.labels) j
       GROUP BY j.value
       ORDER BY sites DESC, label`,
    )
    .all<{ label: string; sites: number }>();
  return results;
}

/**
 * Changes a site's labels without a deploy. `change` gets the current labels; with
 * `guarded`, the write only lands if nobody changed them since the read, else it
 * reads again. `null` = no such site. Leaves `updatedAt` alone: relabeling is not a publish.
 */
export async function updateLabels(
  platform: Platform,
  site: string,
  change: (current: string[]) => { labels: string[] } | { error: string },
  { guarded = true }: { guarded?: boolean } = {},
): Promise<SiteInfo | { error: string; conflict?: true } | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await platform.db
      .prepare('SELECT * FROM sites WHERE name = ?')
      .bind(site)
      .first<SiteRow>();
    if (!row) return null;
    const current = parseStringArray(row.labels);
    const next = change(current);
    if ('error' in next) return next;
    if (JSON.stringify(next.labels) === JSON.stringify(current)) return toInfo(row);
    const updated = await platform.db
      .prepare(
        guarded
          ? 'UPDATE sites SET labels = ? WHERE name = ? AND labels IS ? RETURNING *'
          : 'UPDATE sites SET labels = ? WHERE name = ? RETURNING *',
      )
      .bind(JSON.stringify(next.labels), site, ...(guarded ? [row.labels] : []))
      .first<SiteRow>();
    if (updated) return toInfo(updated);
    if (!guarded) return null;
  }
  return {
    error: `the labels of ${site} kept changing under this edit; try again`,
    conflict: true,
  };
}

export async function getSite(platform: Platform, name: string): Promise<SiteInfo | null> {
  const row = await platform.db
    .prepare('SELECT * FROM sites WHERE name = ?')
    .bind(name)
    .first<SiteRow>();
  return row ? toInfo(row) : null;
}

/** A deploy prefix is immutable — files all land before the pointer swaps — so
 *  its lone page is resolved once per deploy, not once per request. Keyed by
 *  site (bounded like pointerCache) and validated against the deploy id, which
 *  is what makes a stale answer impossible rather than merely short-lived. */
const lonePageCache = new Map<string, { deploy: string; page: string | null }>();

/**
 * The deploy's only top-level HTML file, or null when it has none or several.
 * Reached only by a root request that already missed `index.html` — a 404
 * without it — and then only once per deploy: a site with no top-level page has
 * to page through the whole prefix to learn that, which is not a per-request
 * price worth paying.
 */
async function lonePage(platform: Platform, site: string, deploy: string): Promise<string | null> {
  const cached = lonePageCache.get(site);
  if (cached && cached.deploy === deploy) return cached.page;

  const prefix = deployPrefix(site, deploy);
  let only: string | null = null;
  let cursor: string | undefined;
  scan: do {
    const listed = await platform.storage.list({ prefix, cursor });
    for (const object of listed.objects) {
      const rel = object.key.slice(prefix.length);
      if (rel.includes('/') || !/\.html?$/i.test(rel)) continue;
      if (only) {
        only = null; // two candidates: which one is home is a guess
        break scan;
      }
      only = rel;
    }
    cursor = listed.cursor;
  } while (cursor);

  lonePageCache.set(site, { deploy, page: only });
  return only;
}

/**
 * Serve `path` from a site's live deploy in R2, resolving directory indexes
 * and extensionless paths (`/about` → `/about.html`). `request` carries the
 * caller's `Range`/`If-Range`, so a video or audio file can be seeked.
 */
export async function serveSite(
  platform: Platform,
  site: string,
  path: string,
  request?: Headers,
): Promise<Response | null> {
  const deploy = await activeDeploy(platform, site);
  if (!deploy) return null;

  const clean = path.replace(/^\/+/, '');
  if (clean.split('/').includes('..')) return null;
  const prefix = deployPrefix(site, deploy);
  const candidates = clean ? [clean, `${clean}/index.html`, `${clean}.html`] : ['index.html'];

  const serve = async (candidate: string): Promise<Response | null> => {
    const res = await serveStored(
      platform.storage,
      prefix + candidate,
      request,
      (stored) => stored ?? contentType(candidate),
    );
    res?.headers.set('cache-control', 'no-cache');
    return res;
  };

  for (const candidate of candidates) {
    const hit = await serve(candidate);
    if (hit) return hit;
  }

  // Deploying one HTML file — a report, a mockup — publishes it under its own
  // name, so the site's front door would 404. With a single page there's nothing
  // to disambiguate: it *is* the home page, and it stays reachable under its own
  // name too. Only reached once index.html has already missed.
  if (!clean) {
    const page = await lonePage(platform, site, deploy);
    if (page) return serve(page);
  }
  return null;
}

export interface DeployFile {
  path: string;
  file: File;
}

/**
 * A UNIQUE(site,version) collision from a racing deploy. D1 surfaces these as a
 * `D1_ERROR` string whose text varies by workerd version, so match any of the
 * forms a SQLite constraint failure is known to take rather than one literal.
 */
function isConstraintViolation(err: unknown): boolean {
  const text = String(err);
  return (
    text.includes('UNIQUE') ||
    text.includes('constraint failed') ||
    text.includes('SQLITE_CONSTRAINT')
  );
}

/**
 * A deploy uploads every file under a fresh prefix, then swaps the site's
 * pointer — so a site is never served half-updated. The previous deploy is
 * pruned only after the swap, and only when DEPLOY_HISTORY isn't retaining it.
 */
export async function deploySite(
  platform: Platform,
  site: string,
  files: DeployFile[],
  who: string,
  keepHistory: boolean,
  plugins: string[],
  /** `undefined` keeps the site's current labels; `[]` clears them. */
  labels?: string[],
): Promise<SiteInfo> {
  const previous = await activeDeploy(platform, site);
  const deploy = crypto.randomUUID().slice(0, 8);
  const prefix = deployPrefix(site, deploy);

  let bytes = 0;
  const queue = [...files];
  const workers = Array.from({ length: 8 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      bytes += next.file.size;
      await platform.storage.put(prefix + next.path, next.file.stream(), {
        contentType: contentType(next.path),
      });
    }
  });
  await Promise.all(workers);

  const now = new Date().toISOString();
  const row = await platform.db
    .prepare(
      `INSERT INTO sites (name, active_deploy, files, bytes, created_at, updated_at, updated_by, owner, plugins, labels)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET
       active_deploy = excluded.active_deploy,
       files = excluded.files,
       bytes = excluded.bytes,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by,
       plugins = excluded.plugins,
       labels = COALESCE(excluded.labels, sites.labels)
     RETURNING *`,
    )
    // Attribute to `who` — the asserted deployer, which auth already falls back
    // to the user's name then email. updated_by is the latest deployer; owner is
    // the same identity but set once at creation: it's absent from the ON CONFLICT
    // UPDATE, so a later deploy (even a forced overwrite) preserves it. plugins
    // reflects the current deploy, so it IS updated every publish. labels only
    // move when the deploy sent some: a drag-and-drop or an older CLI that says
    // nothing about labels mustn't wipe the ones a teammate set.
    .bind(
      site,
      deploy,
      files.length,
      bytes,
      now,
      now,
      who,
      who,
      JSON.stringify(plugins),
      labels ? JSON.stringify(labels) : null,
    )
    .first<SiteRow>();
  pointerCache.delete(site);
  lonePageCache.delete(site);

  // Record this publish as an immutable version. The number is computed inline
  // so concurrent deploys can't read the same MAX and collide; if two still
  // race to the same value the UNIQUE(site,version) index rejects the loser,
  // and we retry once against the now-higher MAX.
  for (let attempt = 0; ; attempt++) {
    try {
      await platform.db
        .prepare(
          `INSERT INTO deploys (site, deploy, version, files, bytes, created_at, created_by)
         VALUES (?, ?, (SELECT COALESCE(MAX(version), 0) + 1 FROM deploys WHERE site = ?), ?, ?, ?, ?)`,
        )
        .bind(site, deploy, site, files.length, bytes, now, who)
        .run();
      break;
    } catch (err) {
      if (attempt === 0 && isConstraintViolation(err)) continue;
      throw err;
    }
  }

  // Bounded mode (default): now that the pointer swapped and the version row
  // exists, drop the superseded deploy so R2 and `deploys` stay in lockstep —
  // every remaining row still has its files. R2 cleanup is fire-and-forget; two
  // simultaneous deploys can orphan the loser's prefix, but at internal-tool
  // scale that's rare and cheap, so we don't coordinate beyond last-write-wins.
  // The row delete is awaited so listDeploys is consistent the moment we return.
  if (!keepHistory && previous && previous !== deploy) {
    platform.waitUntil(deletePrefix(platform, deployPrefix(site, previous)));
    await platform.db
      .prepare('DELETE FROM deploys WHERE site = ? AND deploy = ?')
      .bind(site, previous)
      .run();
  }
  return toInfo(row!);
}

export interface DeployInfo {
  deploy: string;
  version: number;
  files: number;
  bytes: number;
  createdAt: string;
  createdBy: string | null;
}

/**
 * Every retained version of a site, newest first. Read-only history; serving
 * still follows the single live pointer (`sites.active_deploy`). No route
 * consumes this yet — it backs tests and future rollback/history.
 */
export async function listDeploys(platform: Platform, site: string): Promise<DeployInfo[]> {
  const { results } = await platform.db
    .prepare(
      `SELECT deploy, version, files, bytes, created_at, created_by
     FROM deploys WHERE site = ? ORDER BY version DESC`,
    )
    .bind(site)
    .all<{
      deploy: string;
      version: number;
      files: number;
      bytes: number;
      created_at: string;
      created_by: string | null;
    }>();
  return results.map((row) => ({
    deploy: row.deploy,
    version: row.version,
    files: row.files,
    bytes: row.bytes,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }));
}

export async function listFiles(
  platform: Platform,
  site: string,
): Promise<{ path: string; size: number }[]> {
  const deploy = await activeDeploy(platform, site);
  if (!deploy) return [];
  const prefix = deployPrefix(site, deploy);
  const files: { path: string; size: number }[] = [];
  let cursor: string | undefined;
  do {
    const page = await platform.storage.list({ prefix, cursor });
    files.push(...page.objects.map((o) => ({ path: o.key.slice(prefix.length), size: o.size })));
    cursor = page.cursor;
  } while (cursor);
  return files;
}

/** Exact file from the live deploy, no index/extension resolution. */
export async function getFile(
  platform: Platform,
  site: string,
  path: string,
): Promise<Response | null> {
  const deploy = await activeDeploy(platform, site);
  if (!deploy) return null;
  const clean = path.replace(/^\/+/, '');
  if (clean.split('/').includes('..')) return null; // parity with serveSite
  const object = await platform.storage.get(deployPrefix(site, deploy) + clean);
  if (!object) return null;
  const headers = new Headers();
  if (object.contentType) headers.set('content-type', object.contentType);
  headers.set('etag', object.etag);
  return new Response(object.body, { headers });
}

/**
 * Removes the site and everything namespaced to it: deploys, docs, uploads.
 * Returns whether the site existed, so callers can 404 a no-op delete.
 */
export async function deleteSite(platform: Platform, site: string): Promise<boolean> {
  const [sites] = await platform.db.batch([
    platform.db.prepare('DELETE FROM sites WHERE name = ?').bind(site),
    platform.db.prepare('DELETE FROM docs WHERE site = ?').bind(site),
    platform.db.prepare('DELETE FROM deploys WHERE site = ?').bind(site),
  ]);
  pointerCache.delete(site);
  lonePageCache.delete(site);
  await Promise.all([
    deletePrefix(platform, `deploys/${site}/`),
    deletePrefix(platform, `uploads/${site}/`),
    deletePrefix(platform, `snapshots/${site}/`),
  ]);
  return (sites?.meta.changes ?? 0) > 0;
}

async function deletePrefix(platform: Platform, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await platform.storage.list({ prefix, cursor });
    if (page.objects.length) await platform.storage.delete(page.objects.map((o) => o.key));
    cursor = page.cursor;
  } while (cursor);
}
