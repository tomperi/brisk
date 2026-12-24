import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import {
  ApiError,
  api,
  authHeaders,
  globalConfigPath,
  loadConfig,
  loadGlobal,
  normalizeServer,
  resolveConnection,
  resolveUsername,
  saveGlobal,
  type Connection,
} from './config.js';
import { agentsMd, briskJson, starterHtml } from './templates.js';
import { bold, cyan, dim, green, humanBytes, spinner, timeAgo, yellow } from './ui.js';

export interface Flags {
  site?: string;
  server?: string;
  profile?: string;
  username?: string;
  /** `--labels a,b` — comma-separated; `''` clears. */
  labels?: string;
  force?: boolean;
  yes?: boolean;
}

interface SiteInfo {
  name: string;
  files: number;
  bytes: number;
  updatedAt: string;
  updatedBy: string | null;
  owner: string | null;
  labels?: string[];
  url: string;
  /** Resolved enabled plugin ids, or null for a legacy site (registry defaults). */
  plugins: string[] | null;
}

const MAX_LABELS = 5;
const LABEL = /^[a-z0-9-]{1,24}$/;

/** Mirror of worker/src/sites.ts normalizeLabel — `Launch Kit` → `launch-kit`. */
const normalizeLabel = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * The labels this deploy sets, checked here so a typo fails before the upload
 * (the server re-checks). `--labels` wins over brisk.json; a single file has no
 * brisk.json of its own, so only the flag applies. `undefined` sends nothing,
 * and the server keeps whatever labels the site already has.
 */
export function deployLabels(
  flag: string | undefined,
  config: unknown,
  source: string,
): string[] | undefined {
  let raw: string[];
  if (flag !== undefined) {
    raw = flag.split(',').filter((l) => l.trim());
    source = '--labels';
  } else if (config === undefined) {
    return undefined;
  } else if (Array.isArray(config) && config.every((l) => typeof l === 'string')) {
    raw = config;
  } else {
    throw new Error(`${source}: "labels" must be an array of strings`);
  }
  const labels = [...new Set(raw.map(normalizeLabel))];
  const bad = labels.find((l) => !LABEL.test(l));
  if (bad !== undefined) {
    throw new Error(
      `${source}: invalid label "${bad}" — 1–24 lowercase letters, digits, and dashes`,
    );
  }
  if (labels.length > MAX_LABELS) {
    throw new Error(`${source}: ${labels.length} labels, the max is ${MAX_LABELS}`);
  }
  return labels;
}

const SKIP = new Set(['.git', 'node_modules', '.DS_Store', 'brisk.json']);

export function resolveSite(dir: string, flags: Flags): string {
  const site = flags.site ?? loadConfig(dir).site ?? path.basename(path.resolve(dir));
  return slugify(site);
}

/** Folder names become site names: lowercase dns labels, nothing fancier. */
const slugify = (name: string): string => name.toLowerCase().replace(/[^a-z0-9-]/g, '-');

interface Target {
  /** The folder a deploy's paths are relative to, and whose brisk.json pins the
   *  instance — for a single file, the folder it sits in. */
  dir: string;
  /** The one file being deployed, or null for a whole folder. */
  file: string | null;
  site: string;
}

/**
 * A deploy target is a folder or a single file — `brisk deploy report.html`
 * publishes a one-page site. A file takes its site name from the file, never
 * from a neighboring brisk.json: that config belongs to the folder's own site,
 * and reusing it would silently overwrite it.
 */
async function resolveTarget(targetArg: string | undefined, flags: Flags): Promise<Target> {
  const target = path.resolve(targetArg ?? '.');
  const stat = await fsp.stat(target).catch((err: NodeJS.ErrnoException) => {
    // Only a genuinely missing path gets the friendly message. A permission
    // error or a symlink loop on a path that DOES exist has to surface as
    // itself, or the fix looks like "check the spelling".
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (!stat) throw new Error(`no such file or directory: ${target}`);
  if (!stat.isFile()) return { dir: target, file: null, site: resolveSite(target, flags) };
  // Canonical case, from the filesystem rather than from what was typed: on a
  // case-insensitive volume `brisk dev Report.HTML` opens `report.html`, and
  // watch events name the file the way the disk spells it.
  const file = await fsp.realpath(target);
  return {
    dir: path.dirname(file),
    file,
    site: slugify(flags.site ?? path.basename(file, path.extname(file))),
  };
}

async function collectFiles(dir: string): Promise<{ rel: string; abs: string }[]> {
  const out: { rel: string; abs: string }[] = [];
  for (const entry of await fsp.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const abs = path.join(entry.parentPath, entry.name);
    const rel = path.relative(dir, abs).split(path.sep).join('/');
    if (rel.split('/').some((part) => SKIP.has(part))) continue;
    out.push({ rel, abs });
  }
  return out;
}

function openInBrowser(url: string): void {
  // `start` is a cmd builtin; the empty title argument keeps URLs with & intact.
  const [cmd, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
}

/** Mirror of worker/src/auth.ts isLocalHost — the one host set that's "local". */
function isLocalServer(server: string): boolean {
  const h = new URL(server).hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h.endsWith('.localhost');
}

/**
 * Deploying to a NON-local instance that runs open (AUTH=none) pushes code to a
 * platform where every anonymous visitor is a full member — they can deploy over
 * or delete every site there and spend its AI/storage budget. Confirm intent
 * first. This never blocks unconditionally and changes nothing about the trust
 * model; it only makes an easy-to-miss exposure impossible to hit silently.
 * Detected with zero server changes: an open instance reports the dev identity.
 */
async function confirmOpenTarget(conn: Connection, flags: Flags): Promise<void> {
  if (isLocalServer(conn.server)) return;
  let open = false;
  try {
    const me = await api<{ email: string }>(conn, '/api/me');
    open = me.email === 'dev@localhost';
  } catch {
    return; // a server that requires auth (or errors) isn't an open one
  }
  if (!open) return;

  console.error(
    `${yellow('warning:')} ${bold(conn.server)} runs ${bold('open')} (${dim('AUTH=none')}) on a ` +
      `public host —\n  anyone who reaches it is a full member who can overwrite or delete every site there.`,
  );
  if (flags.yes || ['1', 'true'].includes(process.env.BRISK_YES ?? '')) return;
  if (!process.stdin.isTTY) {
    throw new Error(
      'refusing to deploy to an open public instance non-interactively — pass --yes (-y) or BRISK_YES=1 to confirm',
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise<string>((res) => rl.question('Deploy anyway? [y/N] ', res));
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error('aborted');
}

// ---- commands ---------------------------------------------------------------

export async function init(name: string | undefined, flags: Flags): Promise<void> {
  const dir = name ? path.resolve(name) : process.cwd();
  const site = slugify(name ?? path.basename(dir));
  await fsp.mkdir(dir, { recursive: true });

  const write = async (file: string, content: string) => {
    const target = path.join(dir, file);
    if (fs.existsSync(target)) {
      console.log(dim(`  skip ${file} (exists)`));
      return;
    }
    await fsp.writeFile(target, content);
    console.log(`  ${green('+')} ${file}`);
  };

  console.log(`${bold('brisk init')} ${cyan(site)}`);
  await write('brisk.json', briskJson(site));
  await write('index.html', starterHtml(site));
  await write('AGENTS.md', agentsMd(site));
  console.log(`\nNext: ${bold(`brisk deploy${name ? ` ${name}` : ''}`)}`);
}

export async function deploy(
  dirArg: string | undefined,
  flags: Flags,
  // Invoked when a deploy overwrites someone else's site after an interactive
  // confirm — lets `dev` make the rest of the watch session force silently.
  onOverwrite?: () => void,
): Promise<SiteInfo | undefined> {
  const { dir, file, site } = await resolveTarget(dirArg, flags);
  const conn = resolveConnection(flags, dir);
  // Open-instance gate first (are we shipping to a public AUTH=none host?),
  // independent of the ownership overwrite gate below.
  await confirmOpenTarget(conn, flags);
  const username = resolveUsername(flags, conn);
  const labels = deployLabels(
    flags.labels,
    file ? undefined : loadConfig(dir).labels,
    path.join(dir, 'brisk.json'),
  );

  const files = file ? [{ rel: path.basename(file), abs: file }] : await collectFiles(dir);
  if (!files.length) throw new Error(`nothing to deploy in ${dir}`);

  const form = new FormData();
  for (const { rel, abs } of files) {
    form.append('files', new File([await fsp.readFile(abs)], rel));
  }

  // A single file is its own site with no brisk.json: take the instance's
  // plugin defaults rather than the surrounding project's preferences.
  const requested = file ? undefined : loadConfig(dir).plugins;
  const headers: Record<string, string> = {
    ...(username ? { 'x-brisk-username': username } : {}),
    ...(requested ? { 'x-brisk-plugins': JSON.stringify(requested) } : {}),
    ...(labels ? { 'x-brisk-labels': JSON.stringify(labels) } : {}),
  };

  const send = async (force: boolean): Promise<SiteInfo> => {
    const started = Date.now();
    const spin = spinner(`Deploying ${bold(site)}…`);
    let info: SiteInfo;
    try {
      info = await api<SiteInfo>(conn, `/api/deploy/${site}${force ? '?force=1' : ''}`, {
        method: 'POST',
        body: form,
        headers,
      });
    } finally {
      spin.stop();
    }
    console.log(
      `${green('✓')} ${bold(site)} ${dim(`· ${info.files} ${info.files === 1 ? 'file' : 'files'} · ${humanBytes(info.bytes)} · ${Date.now() - started}ms`)}`,
    );
    // A lone page is served at the site root; a lone anything-else is not, so
    // point at the file itself rather than a root that answers 404.
    const name = file ? path.basename(file) : '';
    const rootless = Boolean(file) && !/\.html?$/i.test(name);
    console.log(`  ${cyan(rootless ? `${info.url}${encodeURIComponent(name)}` : info.url)}`);
    if (rootless) {
      console.log(
        `  ${yellow('note:')} ${dim(`${name} isn't an html page — the site root has nothing to serve`)}`,
      );
    }
    if (info.labels?.length) {
      console.log(`  ${dim(`labels: ${info.labels.join(', ')}`)}`);
    }
    if (info.plugins?.length) {
      console.log(`  ${dim(`plugins: ${info.plugins.map((p) => `${p} ✓`).join('  ')}`)}`);
    }
    return info;
  };

  const forced = Boolean(flags.force) || ['1', 'true'].includes(process.env.BRISK_FORCE ?? '');
  try {
    return await send(forced);
  } catch (err) {
    const owner = err instanceof ApiError && err.status === 409 ? ownedBy(err.body) : null;
    if (owner === null) throw err;
    // Deploying over someone else's site: confirm interactively, but never read
    // stdin when it isn't a TTY — an agent or CI job must not hang on a prompt.
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const ok = await confirm(`site "${site}" is owned by ${owner}. overwrite? [y/N] `);
      if (ok) {
        onOverwrite?.();
        return await send(true);
      }
      console.log(dim('aborted — nothing deployed'));
      return undefined;
    }
    throw new Error(
      `site "${site}" is owned by ${owner}; pass --force (or BRISK_FORCE=1) to overwrite`,
    );
  }
}

/** The owner named by a 409 `owned` deploy response, or null for anything else. */
function ownedBy(body: unknown): string | null {
  if (body && typeof body === 'object' && (body as { code?: unknown }).code === 'owned') {
    const owner = (body as { owner?: unknown }).owner;
    return typeof owner === 'string' ? owner : 'someone else';
  }
  return null;
}

/** Single yes/no prompt on the TTY. Only `y`/`yes` (any case) confirm. */
function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      resolve(/^y(es)?$/i.test(answer.trim()));
    }),
  );
}

/** Deploy on every save — the whole "dev server" Brisk needs. */
export async function dev(dirArg: string | undefined, flags: Flags): Promise<void> {
  const { dir, file } = await resolveTarget(dirArg, flags);
  // Owner is set-once, so overwriting another owner's site would re-prompt on
  // every save. Confirm (or --force) once, then force the rest of the session.
  let force = Boolean(flags.force) || ['1', 'true'].includes(process.env.BRISK_FORCE ?? '');
  const stick = (): void => {
    force = true;
  };
  await deploy(dirArg, { ...flags, force }, stick);
  // The open-instance confirm likewise happens once; skip it on every re-deploy.
  flags = { ...flags, yes: true };
  console.log(dim('\nwatching for changes — ctrl-c to stop'));

  let timer: NodeJS.Timeout | null = null;
  let deploying = false;
  let dirty = false;

  const redeploy = async (): Promise<void> => {
    if (deploying) {
      dirty = true; // a save landed mid-deploy; go again when this one ends
      return;
    }
    deploying = true;
    try {
      await deploy(dirArg, { ...flags, force }, stick);
    } catch (err) {
      console.error(yellow(`deploy failed: ${(err as Error).message}`));
    } finally {
      deploying = false;
      if (dirty) {
        dirty = false;
        void redeploy();
      }
    }
  };

  // A single-file target still watches its folder, filtered to that one name:
  // editors that save by rename-and-replace swap the inode, and a watch on the
  // file itself goes deaf after the first save.
  const only = file ? path.basename(file) : null;
  fs.watch(dir, { recursive: !only }, (_event, changed) => {
    if (!changed) return;
    if (only ? changed !== only : changed.split(path.sep).some((part) => SKIP.has(part))) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(redeploy, 300);
  });
  await new Promise(() => {}); // run until interrupted
}

interface SitePage {
  sites: SiteInfo[];
  page: number;
  pages: number;
  limit: number;
  matching: number;
}

const quoted = (arg: string): string =>
  /^[\w.,:/@-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;

/** One page of sites. The server searches, so a match on any page is found. */
export async function list(
  search: string,
  flags: Flags,
  opts: { page?: string; limit?: string; json: boolean },
): Promise<void> {
  const count = (name: string, raw: string | undefined, max = Infinity): string | undefined => {
    if (raw === undefined) return undefined;
    if (/^[1-9]\d*$/.test(raw) && Number(raw) <= max) return raw;
    const range = max < Infinity ? `from 1 to ${max}` : 'from 1 up';
    throw new Error(`--${name} must be a whole number ${range}`);
  };
  const limit = count('limit', opts.limit, 100);
  const params = new URLSearchParams({
    limit: limit ?? '100',
    page: count('page', opts.page) ?? '1',
  });
  if (search.trim()) params.set('q', search.trim());
  if (flags.labels) params.set('labels', flags.labels);

  const conn = resolveConnection(flags, process.cwd());
  const found = await api<{ sites: SiteInfo[] } & Partial<SitePage>>(conn, `/api/sites?${params}`);
  const filtered = params.has('q') || params.has('labels');
  // An instance from before paged lists ignores the query and sends every site.
  if (found.matching === undefined && (filtered || opts.page || limit)) {
    throw new Error(
      'this instance cannot search or page sites yet; update it, or run plain "brisk list"',
    );
  }
  if (opts.json) {
    console.log(JSON.stringify(found, null, 2));
    return;
  }
  const { sites } = found;
  if (!sites.length) {
    console.log(
      filtered
        ? 'No sites match.'
        : `No sites yet. ${dim('Try: brisk init my-site && brisk deploy my-site')}`,
    );
    return;
  }
  const width = Math.max(...sites.map((s) => s.name.length)) + 2;
  for (const s of sites) {
    console.log(
      `${bold(s.name.padEnd(width))}${dim(
        `${String(s.files).padStart(4)} files  ${humanBytes(s.bytes).padStart(9)}  ${timeAgo(s.updatedAt).padStart(10)}`,
      )}  ${s.updatedBy ? dim(s.updatedBy) : ''}${s.labels?.length ? `  ${cyan(s.labels.map((l) => `#${l}`).join(' '))}` : ''}`,
    );
  }

  const { page = 1, pages = 1, matching = 0, limit: size = 100 } = found;
  if (pages < 2) return;
  const first = (page - 1) * size + 1;
  const next = [
    'brisk list',
    ...(search.trim() ? [quoted(search.trim())] : []),
    ...(flags.labels ? [`--labels ${quoted(flags.labels)}`] : []),
    ...(limit ? [`--limit ${limit}`] : []),
    ...(flags.server ? [`--server ${quoted(flags.server)}`] : []),
    ...(flags.profile ? [`--profile ${quoted(flags.profile)}`] : []),
    `--page ${page + 1}`,
  ].join(' ');
  // On stderr, so a piped list holds only sites and still says there are more.
  console.error(
    dim(
      `${first}–${first + sites.length - 1} of ${matching}${page < pages ? ` · next: ${next}` : ''}`,
    ),
  );
}

/** Changes a site's labels without a deploy; the server normalizes and checks them. */
export async function relabel(
  action: 'set' | 'add' | 'remove',
  site: string,
  list: string,
  flags: Flags,
  json: boolean,
): Promise<void> {
  const conn = resolveConnection(flags, process.cwd());
  site = slugify(site);
  const given = list.split(',').filter((l) => l.trim());
  const info = await api<SiteInfo>(conn, `/api/sites/${encodeURIComponent(site)}/labels`, {
    method: action === 'set' ? 'PUT' : 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(action === 'set' ? given : { [action]: given }),
  });
  if (json) {
    console.log(JSON.stringify(info));
    return;
  }
  const now = info.labels?.length
    ? cyan(info.labels.map((l) => `#${l}`).join(' '))
    : dim('no labels');
  console.log(`${green('✓')} ${bold(site)}  ${now}`);
  // Same name a deploy from here would use, so the note fires exactly when it matters.
  // The relabel is saved by now, so a brisk.json that cannot be read only skips the note.
  let redeploySetsLabels = false;
  try {
    redeploySetsLabels =
      loadConfig(process.cwd()).labels !== undefined && resolveSite(process.cwd(), flags) === site;
  } catch {}
  if (redeploySetsLabels) {
    console.log(
      `  ${yellow('note:')} ${dim('brisk.json here has "labels"; the next deploy from this folder sets those again')}`,
    );
  }
}

/** Every label in use, most used first, so a deploy can reuse an existing spelling. */
export async function labels(flags: Flags, json: boolean): Promise<void> {
  const conn = resolveConnection(flags, process.cwd());
  const { labels: rows } = await api<{ labels: { label: string; sites: number }[] }>(
    conn,
    '/api/labels',
  );
  if (json) {
    console.log(JSON.stringify(rows));
    return;
  }
  if (!rows.length) {
    console.log(`No labels yet. ${dim('Add some: brisk deploy --labels dashboard,marketing')}`);
    return;
  }
  const width = Math.max(...rows.map((r) => r.label.length)) + 3;
  for (const r of rows) {
    console.log(
      `${cyan(`#${r.label}`.padEnd(width))}${dim(`${r.sites} ${r.sites === 1 ? 'site' : 'sites'}`)}`,
    );
  }
}

/** Existing labels that fit a site description, picked server-side by Jev. */
export async function suggestLabels(
  description: string,
  flags: Flags,
  json: boolean,
): Promise<void> {
  const conn = resolveConnection(flags, process.cwd());
  const res = await api<{ labels: { label: string; sites: number; probability: number }[] }>(
    conn,
    `/api/labels/suggested?description=${encodeURIComponent(description)}`,
  );
  if (json) {
    console.log(JSON.stringify(res));
    return;
  }
  if (!res.labels.length) {
    console.log(
      `No existing label fits ${dim('(of the 200 most used). Pick new ones, or deploy without labels.')}`,
    );
    return;
  }
  const width = Math.max(...res.labels.map((s) => s.label.length)) + 3;
  for (const s of res.labels) {
    console.log(
      `${cyan(`#${s.label}`.padEnd(width))}${dim(`${Math.round(s.probability * 100)}% · ${s.sites} ${s.sites === 1 ? 'site' : 'sites'}`)}`,
    );
  }
}

export async function open(siteArg: string | undefined, flags: Flags): Promise<void> {
  const dir = process.cwd();
  const site = siteArg ?? resolveSite(dir, flags);
  const conn = resolveConnection(flags, dir);
  const info = await api<SiteInfo>(conn, `/api/sites/${site}`);
  console.log(cyan(info.url));
  openInBrowser(info.url);
}

/** Download a site's source — every site on Brisk is remixable. */
export async function pull(site: string, dirArg: string | undefined, flags: Flags): Promise<void> {
  const conn = resolveConnection(flags, process.cwd());
  const dir = path.resolve(dirArg ?? site);
  const { files } = await api<{ files: { path: string; size: number }[] }>(
    conn,
    `/api/sites/${site}/files`,
  );
  if (!files.length) throw new Error(`no such site: ${site}`);

  for (const file of files) {
    const res = await fetch(`${conn.server}/api/sites/${site}/raw/${file.path}`, {
      headers: authHeaders(conn),
    });
    if (!res.ok) throw new Error(`failed to fetch ${file.path}: ${res.status}`);
    const target = path.join(dir, file.path);
    if (!target.startsWith(dir + path.sep) && target !== dir) continue;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, Buffer.from(await res.arrayBuffer()));
    console.log(`  ${green('+')} ${file.path} ${dim(humanBytes(file.size))}`);
  }
  console.log(`\n${green('✓')} pulled ${bold(site)} into ${cyan(dir)}`);
}

// ---- profiles & login ----------------------------------------------------------

const LOGIN_TIMEOUT_MS = 120_000;

/**
 * Browser-assisted login: we listen on localhost, the instance authenticates
 * the user (Google, if enabled) and redirects back with a personal token.
 */
export async function login(serverArg: string | undefined, flags: Flags): Promise<void> {
  const server = serverArg
    ? normalizeServer(serverArg)
    : resolveConnection({ ...flags, profile: undefined }, process.cwd()).server;
  const state = crypto.randomUUID();

  let spin: { stop: () => void } | null = null;
  const result = await new Promise<{ token?: string; email?: string; open?: boolean }>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        listener.close();
        reject(new Error('login timed out — no callback from the browser'));
      }, LOGIN_TIMEOUT_MS);

      const listener = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
          res.writeHead(400).end('unexpected request');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(
          '<body style="font-family:monospace;padding:2rem">✓ logged in — you can close this tab</body>',
        );
        clearTimeout(timer);
        listener.close();
        resolve({
          token: url.searchParams.get('token') ?? undefined,
          email: url.searchParams.get('email') ?? undefined,
          open: url.searchParams.get('open') === '1',
        });
      });

      listener.listen(0, '127.0.0.1', () => {
        const { port } = listener.address() as { port: number };
        const loginUrl = `${server}/auth/cli?port=${port}&state=${state}`;
        console.log(`Opening browser… if it doesn't, visit:\n  ${cyan(loginUrl)}\n`);
        openInBrowser(loginUrl);
        spin = spinner('Waiting for the browser…');
      });
      listener.on('error', reject);
    },
  ).finally(() => spin?.stop());

  const cfg = loadGlobal();
  const name = flags.profile ?? new URL(server).hostname;
  cfg.profiles[name] = { server, token: result.token, email: result.email };
  cfg.current ??= name;
  saveGlobal(cfg);

  const who = result.open ? 'no login required on this instance' : (result.email ?? 'logged in');
  console.log(`${green('✓')} profile ${bold(name)} → ${cyan(server)} ${dim(`(${who})`)}`);
  if (cfg.current !== name) {
    console.log(
      dim(`active profile is still "${cfg.current}" — switch with: brisk profile use ${name}`),
    );
  }
}

export function logout(flags: Flags): void {
  const cfg = loadGlobal();
  const name = flags.profile ?? cfg.current;
  if (!name || !cfg.profiles[name]) throw new Error('no profile to log out of');
  delete cfg.profiles[name];
  if (cfg.current === name) cfg.current = Object.keys(cfg.profiles)[0];
  saveGlobal(cfg);
  console.log(`${green('✓')} removed profile ${bold(name)}`);
}

export async function whoami(flags: Flags): Promise<void> {
  const conn = resolveConnection(flags, process.cwd());
  const me = await api<{ email: string; name: string }>(conn, '/api/me');
  const via = conn.profile ? `profile ${bold(conn.profile)}` : dim('(no profile)');
  console.log(`${me.name} ${dim(`<${me.email}>`)} on ${cyan(conn.server)} via ${via}`);
  const username = resolveUsername(flags, conn);
  if (username) console.log(dim(`deploy username: ${username}`));
}

export function profiles(): void {
  const cfg = loadGlobal();
  const names = Object.keys(cfg.profiles);
  if (!names.length) {
    console.log(`No profiles yet. ${dim('Try: brisk login https://your-brisk-host')}`);
    return;
  }
  const width = Math.max(...names.map((n) => n.length)) + 2;
  for (const name of names) {
    const p = cfg.profiles[name]!;
    const marker = name === cfg.current ? green('●') : ' ';
    console.log(
      `${marker} ${bold(name.padEnd(width))}${cyan(p.server)}  ${dim(p.email ?? (p.token ? '' : 'no auth'))}`,
    );
  }
  console.log(dim(`\nconfig: ${globalConfigPath()}`));
}

export function profileUse(name: string): void {
  const cfg = loadGlobal();
  if (!cfg.profiles[name]) {
    throw new Error(`no profile "${name}" — known: ${Object.keys(cfg.profiles).join(', ')}`);
  }
  cfg.current = name;
  saveGlobal(cfg);
  console.log(
    `${green('✓')} active profile: ${bold(name)} ${dim(`(${cfg.profiles[name]!.server})`)}`,
  );
}

/** The deploy identity ships as a per-profile label, so it follows the instance
 *  you're pointed at. Sets it on the active profile. */
export function profileSetUsername(name: string): void {
  const cfg = loadGlobal();
  const active = cfg.current ? cfg.profiles[cfg.current] : undefined;
  if (!active) throw new Error('no active profile — run `brisk login` first');
  active.username = name;
  saveGlobal(cfg);
  console.log(`${green('✓')} deploy username on ${bold(cfg.current!)} → ${bold(name)}`);
}

// ---- plugins ----------------------------------------------------------------

interface PluginSummary {
  id: string;
  name: string;
  description: string;
  requirement: string;
}
interface ActionManifest {
  summary: string;
  args: { name: string; required?: boolean; help?: string }[];
  render: 'table' | 'markdown' | 'json' | 'text';
  columns?: string[];
}
interface PluginManifest {
  id: string;
  name: string;
  description: string;
  requirement: string;
  actions: Record<string, ActionManifest>;
}

/**
 * The one CLI command that knows nothing about any specific plugin: it reads
 * each plugin's manifest from the server and dispatches actions generically, so
 * a fork can add plugins without touching the CLI. Argv is scanned by hand (not
 * parseArgs): flags — bare or `--flag=value` — are only interpreted until the
 * plugin id and action are known, so free-text action args that look like flags
 * ("--help", "-v") pass through as positionals. `--` ends flag parsing early.
 */
export async function plugin(argv: string[]): Promise<void> {
  const flags: { server?: string; profile?: string; site?: string } = {};
  const positionals: string[] = [];
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    // positionals[2] onward are the action's own args (site first — never
    // flag-shaped), so past that point nothing is treated as a flag.
    if (positionals.length > 2 || !a.startsWith('-')) {
      positionals.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const [name, inline] = eq >= 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
    if (name === '--server') flags.server = inline ?? argv[++i];
    else if (name === '--profile') flags.profile = inline ?? argv[++i];
    else if (name === '--site') flags.site = inline ?? argv[++i];
    else if (name === '--username') {
      if (inline === undefined) i++; // global flag irrelevant here
    } else if (name === '-h' || name === '--help') help = true;
    else positionals.push(a);
  }
  const conn = resolveConnection(flags, process.cwd());
  const [id, action, ...rest] = positionals;

  if (!id || id === 'list') {
    const { plugins } = await api<{ plugins: PluginSummary[] }>(conn, '/api/plugins');
    if (!plugins.length) {
      console.log(`No plugins installed on ${cyan(conn.server)}.`);
      return;
    }
    const width = Math.max(...plugins.map((p) => p.id.length)) + 2;
    for (const p of plugins) {
      console.log(`${bold(p.id.padEnd(width))}${dim(p.requirement.padEnd(11))}${p.description}`);
    }
    console.log(dim(`\nrun: brisk plugin <id> --help`));
    return;
  }

  const manifest = await api<PluginManifest>(conn, `/api/plugins/${id}`);

  if (!action || help) {
    printPluginHelp(manifest);
    return;
  }

  const act = manifest.actions[action];
  if (!act) {
    console.log(`${yellow('unknown action:')} ${action}`);
    printPluginHelp(manifest);
    process.exitCode = 1;
    return;
  }

  // --site fills the action's site arg, and the positionals fill the others.
  const named: Record<string, string> = {};
  if (flags.site !== undefined) {
    if (!act.args.some((a) => a.name === 'site'))
      throw new Error(`${action} takes no site; drop --site\n  ${usageLine(id, action, act)}`);
    named.site = flags.site;
  }
  act.args
    .filter((spec) => !(spec.name in named))
    .forEach((spec, i) => {
      if (rest[i] !== undefined) named[spec.name] = rest[i]!;
    });
  for (const spec of act.args) {
    if (spec.required && !(spec.name in named)) {
      throw new Error(`missing argument: ${spec.name}\n  ${usageLine(id, action, act)}`);
    }
  }

  const { result } = await api<{ result: unknown }>(conn, `/api/plugins/${id}/actions/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ args: named }),
  });
  renderResult(act, result);
}

function usageLine(id: string, action: string, act: ActionManifest): string {
  const args = act.args.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ');
  return `brisk plugin ${id} ${action} ${args}`.trimEnd();
}

function printPluginHelp(manifest: PluginManifest): void {
  console.log(`${bold(manifest.id)} — ${manifest.description}\n`);
  const names = Object.keys(manifest.actions);
  if (!names.length) {
    console.log(dim('  No CLI actions — this plugin is widget-only.'));
    return;
  }
  const width = Math.max(...names.map((n) => n.length)) + 2;
  for (const [name, act] of Object.entries(manifest.actions)) {
    console.log(`  ${bold(name.padEnd(width))}${act.summary}`);
    console.log(`  ${' '.repeat(width)}${dim(usageLine(manifest.id, name, act))}`);
  }
}

function renderResult(act: ActionManifest, result: unknown): void {
  if (act.render === 'table' && Array.isArray(result)) {
    printTable(act.columns ?? [], result as Record<string, unknown>[]);
    return;
  }
  if (act.render === 'markdown' || act.render === 'text') {
    console.log(String(result ?? ''));
    return;
  }
  console.log(JSON.stringify(result, null, 2));
}

function printTable(columns: string[], rows: Record<string, unknown>[]): void {
  if (!rows.length) {
    console.log(dim('(none)'));
    return;
  }
  const widths = columns.map((col) =>
    Math.max(col.length, ...rows.map((r) => String(r[col] ?? '').length)),
  );
  console.log(dim(columns.map((c, i) => c.padEnd(widths[i]!)).join('  ')));
  for (const row of rows) {
    console.log(columns.map((c, i) => String(row[c] ?? '').padEnd(widths[i]!)).join('  '));
  }
}
