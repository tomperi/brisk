import type { Context } from 'hono';
import { createApp } from '../../app';
import type { AppEnv, Env } from '../../env';
import type { Platform, Storage } from '../types';
import { createDiskAssets } from './assets';
import { createMemoryCache } from './cache';
import { NodeDatabase, openNodeDatabase } from './database';
import { createNodeRooms, type NodeRooms } from './rooms';
import { nodeScreenshot } from './screenshot';
import { createFsStorage } from './storage-fs';
import { createS3Storage } from './storage-s3';

export interface NodeOptions {
  config: Env;
  db: NodeDatabase;
  rooms: NodeRooms;
  assetsDir: string;
  storage: Storage;
  browser?: SnapshotBrowser;
}

export interface SnapshotBrowser {
  /** Chrome's DevTools address. */
  url: string;
  /** A site on this server, as that Chrome reaches it. */
  siteUrl: (site: string) => string;
}

/** The Chrome named by SNAPSHOT_BROWSER. It shares this server's network, so it
 *  opens sites on localhost: no public name, TLS or login in the way. */
export function browserFromEnv(
  port: number,
  env: NodeJS.ProcessEnv = process.env,
): SnapshotBrowser | undefined {
  if (!env.SNAPSHOT_BROWSER) return undefined;
  return {
    url: env.SNAPSHOT_BROWSER,
    // A site on its own host may load /style.css, which only works from a host of its own.
    siteUrl: (site) =>
      env.BASE_HOST ? `http://${site}.localhost:${port}/` : `http://localhost:${port}/s/${site}/`,
  };
}

/** Select the storage backend from env: S3 by default, filesystem when STORAGE=fs. */
export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): Storage {
  if ((env.STORAGE ?? 's3') === 'fs') {
    return createFsStorage(env.FS_ROOT ?? '/data/objects');
  }
  return createS3Storage({
    endpoint: env.S3_ENDPOINT!,
    bucket: env.S3_BUCKET!,
    region: env.S3_REGION ?? 'us-east-1',
    accessKeyId: env.S3_ACCESS_KEY_ID!,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
  });
}

/**
 * The Node makePlatform hook. Runs in createApp's first middleware, so it also
 * delivers config onto c.env. Node's default c.env is {incoming, outgoing} on
 * the HTTP path, and on the websocket-upgrade path node-server adds its own
 * fields/symbols there and relies on that object's identity to complete the
 * upgrade — so we MERGE the config in (Object.assign) instead of replacing the
 * object, which would strip those internals and break websocket upgrades. Every
 * existing c.env.X read then works.
 */
export function makeNodePlatform(opts: NodeOptions): (c: Context<AppEnv>) => Platform {
  const assets = createDiskAssets(opts.assetsDir);
  const cache = createMemoryCache();
  const screenshot = opts.browser && nodeScreenshot(opts.browser.url);
  const waitUntil = (p: Promise<unknown>): void => {
    void p.catch((err) => console.error('[brisk] background task failed:', err));
  };
  return (c) => {
    Object.assign(c.env, opts.config);
    return {
      storage: opts.storage,
      db: opts.db,
      rooms: opts.rooms,
      assets,
      cache,
      waitUntil,
      screenshot,
      screenshotUrl: opts.browser?.siteUrl,
    };
  };
}

export interface BuildArgs {
  config: Env;
  dbPath: string;
  migrationsDir: string;
  assetsDir: string;
  storage: Storage;
  browser?: SnapshotBrowser;
}

/** Build the Node Hono app (no server). Returns the app + the rooms object so
 *  the entry/tests can wire the websocket server. */
export function buildNodeApp(args: BuildArgs) {
  const db = openNodeDatabase(args.dbPath, args.migrationsDir);
  const rooms = createNodeRooms();
  const platform = makeNodePlatform({
    config: args.config,
    db,
    rooms,
    assetsDir: args.assetsDir,
    storage: args.storage,
    browser: args.browser,
  });
  const app = createApp(platform, rooms.wsRoute);
  return { app, rooms, db };
}
