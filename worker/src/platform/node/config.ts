import type { Env } from '../../env';

/** Build the typed instance config from process.env. Mirrors the Cloudflare
 *  binding shape so handlers read c.env.X unchanged. Fail-fast on the same
 *  misconfigurations the worker rejects at request time, but at boot. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const auth = env.AUTH as Env['AUTH'] | undefined;
  if (auth === 'google' && !env.SESSION_SECRET) {
    throw new Error('AUTH=google requires SESSION_SECRET');
  }
  if (env.SNAPSHOTS === 'on' && !/^https?:\/\/[^/]/.test(env.SNAPSHOT_BROWSER ?? '')) {
    throw new Error(
      'SNAPSHOTS=on requires SNAPSHOT_BROWSER, the http:// DevTools address of a headless Chrome',
    );
  }
  return {
    // Cloudflare bindings are absent on Node; the platform provides those
    // capabilities via the Platform object, not via c.env. We cast because the
    // Env type names them, but no handler reads c.env.DB/BUCKET/ROOMS/ASSETS
    // (Phase 1 routed all of those through c.var.platform).
    DB: undefined as never,
    BUCKET: undefined as never,
    ROOMS: undefined as never,
    ASSETS: undefined as never,
    BROWSER: undefined as never,
    BASE_HOST: env.BASE_HOST,
    AUTH: auth,
    VISIBILITY: env.VISIBILITY as Env['VISIBILITY'] | undefined,
    DEPLOY_HISTORY: env.DEPLOY_HISTORY as Env['DEPLOY_HISTORY'] | undefined,
    SNAPSHOTS: env.SNAPSHOTS as Env['SNAPSHOTS'] | undefined,
    ALLOWED_EMAIL_DOMAINS: env.ALLOWED_EMAIL_DOMAINS,
    ALLOWED_EMAILS: env.ALLOWED_EMAILS,
    SESSION_SECRET: env.SESSION_SECRET,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET,
    DEPLOY_TOKEN: env.DEPLOY_TOKEN,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
    OPENAI_API_KEY: env.OPENAI_API_KEY,
    TYPESAFE_API_KEY: env.TYPESAFE_API_KEY,
  };
}
