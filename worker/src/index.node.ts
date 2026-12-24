import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { WebSocketServer } from 'ws';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFromEnv } from './platform/node/config';
import { buildNodeApp, storageFromEnv } from './platform/node/platform';

const here = dirname(fileURLToPath(import.meta.url));
// Compiled layout: dist/index.node.js with assets + migrations resolved relative
// to the package root. Adjust these two if the build output differs.
const ASSETS_DIR = process.env.ASSETS_DIR ?? join(here, '..', 'assets');
const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? join(here, '..', 'migrations');

const port = Number(process.env.PORT ?? 8787);
const browserUrl = process.env.SNAPSHOT_BROWSER;

const { app, rooms } = buildNodeApp({
  config: configFromEnv(),
  dbPath: process.env.SQLITE_PATH ?? '/data/brisk.sqlite',
  migrationsDir: MIGRATIONS_DIR,
  assetsDir: ASSETS_DIR,
  storage: storageFromEnv(),
  // Chrome shares this server's network (a sidecar), so it needs no public name or login.
  browser: browserUrl ? { url: browserUrl, origin: `http://localhost:${port}` } : undefined,
});

const wss = new WebSocketServer({ noServer: true });
// serve() with the default options builds a plain node:http Server; narrow to it
// so the graceful-shutdown helpers (http-only) are typed.
const server = serve(
  { fetch: app.fetch, websocket: { server: wss }, port, hostname: '0.0.0.0' },
  (info) => console.log(`brisk(node) listening on http://${info.address}:${info.port}`),
) as Server;
void rooms; // rooms fan-out is wired via app's wsRoute + the websocket server

const shutdown = (): void => {
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 10_000).unref();
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
