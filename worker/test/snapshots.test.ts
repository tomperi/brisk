import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { snapshotCookie } from '../src/auth';
import type { Env } from '../src/env';
import { buildCloudflarePlatform } from '../src/platform/cloudflare/platform';
import { openGraphImage, pathInSite } from '../src/opengraph';
import { takeSnapshot } from '../src/snapshots';

const app = createApp((c) => buildCloudflarePlatform(c.env, c.executionCtx));

/** The header of a JPEG or PNG of that size: all that `imageSize` reads. */
const jpeg = (width: number, height: number) =>
  new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0,
    17,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    3,
  ]);
function png(width: number, height: number) {
  const view = new DataView(new ArrayBuffer(24));
  view.setUint32(0, 0x89504e47);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Uint8Array(view.buffer);
}

/** An instance with SNAPSHOTS=on and a browser that runs `shoot` per picture. */
function instance(over: Partial<Env> = {}, shoot: () => unknown = () => undefined) {
  const shots: { url: string; cookies: { name: string; value: string }[] }[] = [];
  const quickAction = async (_action: string, options: (typeof shots)[number]) => {
    shots.push(options);
    const answer = await shoot();
    if (answer instanceof Response) return answer;
    return new Response(jpeg(1440, 900 + shots.length));
  };
  const on = {
    ...env,
    SNAPSHOTS: 'on',
    BROWSER: { quickAction },
    ...over,
  } as unknown as Env;
  const request = async (path: string, init?: RequestInit) => {
    const ctx = createExecutionContext();
    const res = await app.fetch(new Request(`http://localhost${path}`, init), on, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  };
  const deploy = (
    site: string,
    files: Record<string, BlobPart> = { 'index.html': '<h1>hi</h1>' },
  ) => {
    const body = new FormData();
    for (const [path, content] of Object.entries(files)) {
      body.append('files', new File([content], path));
    }
    return request(`/api/deploy/${site}`, { method: 'POST', body });
  };
  const info = async (site: string) =>
    (await request(`/api/sites/${site}`)).json<{
      snapshot?: { url: string; width: number; height: number } | null;
      snapshotStale?: boolean;
    }>();
  return { env: on, shots, request, deploy, info };
}

const stored = async (site: string) =>
  (await env.BUCKET.list({ prefix: `snapshots/${site}/` })).objects.length;

describe('snapshots', () => {
  it('are off by default: no browser, no fields, no routes', async () => {
    const off = instance({ SNAPSHOTS: undefined });
    await off.deploy('snap-off');
    expect(off.shots).toHaveLength(0);
    expect(await off.info('snap-off')).not.toHaveProperty('snapshot');
    expect((await off.request('/api/sites/snap-off/snapshot')).status).toBe(404);
    const post = await off.request('/api/sites/snap-off/snapshot', { method: 'POST' });
    expect(post.status).toBe(501);
  });

  it('follow a deploy, and are served from the url the API reports', async () => {
    const on = instance();
    await on.deploy('snap-deploy');
    expect(on.shots.map((s) => s.url)).toEqual(['http://localhost/s/snap-deploy/']);
    const site = await on.info('snap-deploy');
    expect(site.snapshotStale).toBe(false);
    expect(site.snapshot).toMatchObject({ width: 1440, height: 901 });
    const image = await on.request(site.snapshot!.url);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(image.headers.get('cache-control')).toContain('immutable');
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(jpeg(1440, 901));
  }, 20_000);

  it('replace the previous picture, and go with the site', async () => {
    const on = instance();
    await on.deploy('snap-retake');
    const first = (await on.info('snap-retake')).snapshot;
    expect(first).toBeTruthy();
    await on.request('/api/sites/snap-retake/snapshot', { method: 'POST' });
    expect((await on.info('snap-retake')).snapshot).not.toEqual(first);
    expect(await stored('snap-retake')).toBe(1);
    await on.request('/api/sites/snap-retake', { method: 'DELETE' });
    expect(await stored('snap-retake')).toBe(0);
  }, 20_000);

  it('drop a picture that a newer deploy overtook', async () => {
    const off = instance({ SNAPSHOTS: undefined });
    await off.deploy('snap-race');
    const on = instance({}, async () => {
      await off.deploy('snap-race');
    });
    const platform = buildCloudflarePlatform(on.env, createExecutionContext());
    const taken = await takeSnapshot(platform, 'snap-race', {
      url: 'http://x/',
      cookie: { name: 'a', value: 'b' },
      settleMs: 0,
    });
    expect(taken).toBe(false);
    expect(await on.info('snap-race')).toMatchObject({ snapshot: null, snapshotStale: true });
    expect(await stored('snap-race')).toBe(0);
  });

  it('try once more when the browser is rate limited', async () => {
    let limited = 1;
    const on = instance({}, () =>
      limited-- > 0 ? new Response('{}', { status: 429, headers: { 'retry-after': '0' } }) : null,
    );
    await on.deploy('snap-rate');
    expect((await on.info('snap-rate')).snapshot).toBeTruthy();
    expect(on.shots.length).toBe(2);
    limited = 2;
    const res = await on.request('/api/sites/snap-rate/snapshot', { method: 'POST' });
    expect(res.status).toBe(502);
    expect(on.shots.length).toBe(4);
  }, 20_000);

  it('keep the old picture when the browser fails', async () => {
    let broken = false;
    const on = instance({}, () => {
      if (broken) throw new Error('no browser time left');
    });
    await on.deploy('snap-fail');
    const { snapshot } = await on.info('snap-fail');
    broken = true;
    const res = await on.request('/api/sites/snap-fail/snapshot', { method: 'POST' });
    expect(res.status).toBe(502);
    expect((await on.info('snap-fail')).snapshot).toEqual(snapshot);
  }, 20_000);
});

describe('the screenshot browser', () => {
  const google = {
    AUTH: 'google',
    SESSION_SECRET: 'test-secret',
    DEPLOY_TOKEN: 'ci-token',
  } as const;

  for (const auth of [{ AUTH: 'none' }, google] as const) {
    it(`reads pages and data, and changes nothing (AUTH=${auth.AUTH})`, async () => {
      const on = instance(auth);
      const { name, value } = await snapshotCookie(on.env);
      const as = (path: string, method = 'GET') =>
        on.request(path, { method, headers: { cookie: `${name}=${value}` } });
      expect((await as('/api/db/notes')).status).toBe(200);
      for (const [path, method] of [
        ['/api/db/notes', 'POST'],
        ['/api/ai/chat', 'POST'],
        ['/api/deploy/snap-bot', 'POST'],
        ['/api/sites/snap-bot', 'DELETE'],
        ['/api/ws', 'GET'],
        ['/auth/cli?port=5000&state=x', 'GET'],
      ] as const) {
        expect((await as(path, method)).status, `${method} ${path}`).toBe(403);
      }
    });
  }

  it('sees only what a visitor sees on a public instance', async () => {
    const on = instance({ ...google, VISIBILITY: 'public' });
    const { name, value } = await snapshotCookie(on.env);
    const as = async (path: string) =>
      (await on.request(path, { headers: { cookie: `${name}=${value}` } })).status;
    expect(await as('/docs')).toBe(200);
    for (const path of ['/api/db/notes', '/api/users', '/api/me', '/files/snap-bot/a.png']) {
      expect(await as(path), path).toBe(401);
    }
  });

  it('sees the site without the plugin widgets', async () => {
    const on = instance();
    await on.deploy('snap-widget');
    const { name, value } = await snapshotCookie(on.env);
    const member = await (await on.request('/s/snap-widget/')).text();
    const browser = await on.request('/s/snap-widget/', {
      headers: { cookie: `${name}=${value}` },
    });
    expect(member).toContain('data-brisk-plugin');
    expect(await browser.text()).toBe('<h1>hi</h1>');
  }, 20_000);

  it('needs a signed cookie on AUTH=google, which is no member session', async () => {
    const on = instance(google);
    const { name, value } = await snapshotCookie(on.env);
    for (const cookie of [`${name}=open`, `brisk_session=${value}`]) {
      expect((await on.request('/api/me', { headers: { cookie } })).status, cookie).toBe(401);
    }
  });

  it('serves the gallery assets to visitors of a public instance', async () => {
    const on = instance({ ...google, VISIBILITY: 'public' });
    for (const path of ['/gallery.css', '/gallery.js']) {
      expect((await on.request(path)).status, path).toBe(200);
    }
  });

  it('leaves pictures open to visitors of a public instance', async () => {
    const on = instance({ ...google, VISIBILITY: 'public' });
    expect((await on.request('/api/sites/snap-none/snapshot')).status).toBe(404);
    const post = await on.request('/api/sites/snap-none/snapshot', { method: 'POST' });
    expect(post.status).toBe(401);
  });
});

describe('a site with its own og:image', () => {
  const page = (image: string) => `<head><meta property="og:image" content="${image}"></head>`;

  it('is shown by that picture, with no browser', async () => {
    const on = instance();
    await on.deploy('og-own', {
      'index.html': page('img/card.png'),
      'img/card.png': png(1200, 630),
    });
    const { snapshot } = await on.info('og-own');
    expect(on.shots).toHaveLength(0);
    expect(snapshot).toMatchObject({ width: 1200, height: 630 });
    const image = await on.request(snapshot!.url);
    expect(image.headers.get('content-type')).toBe('image/png');
  }, 20_000);

  it.each([
    ['another host', 'https://elsewhere.example/card.png'],
    ['another site', '/s/og-own/img/card.png'],
    ['a missing file', 'gone.png'],
    ['an SVG', 'card.svg'],
    ['a file that is no image', 'fake.png'],
  ])('falls back to a screenshot for %s', async (what, image) => {
    const site = `og-${what.replaceAll(' ', '-').toLowerCase()}`;
    await instance({ SNAPSHOTS: undefined }).deploy(site, {
      'index.html': page(image),
      'card.svg': '<svg/>',
      'fake.png': 'nope',
    });
    const on = instance();
    const res = await on.request(`/api/sites/${site}/snapshot`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(on.shots).toHaveLength(1);
  });

  it.each([
    [`<meta property="og:image" content="a.png">`, 'a.png'],
    [`<META content='a.png?x=1&amp;y=2' name=og:image />`, 'a.png?x=1&y=2'],
    [`<!-- <meta property="og:image" content="old.png"> -->`, null],
    [`<meta property="og:image:width" content="1200">`, null],
  ])('reads %s', (html, image) => expect(openGraphImage(html)).toBe(image));

  it.each([
    ['card.png', '/card.png'],
    ['http://localhost/s/demo/card.png', '/card.png'],
    ['https://demo.brisk.example/a%20b.png', '/a b.png'],
    ['https://brisk.example/s/demo/card.png', '/card.png'],
    ['https://other.brisk.example/card.png', null],
    ['/card.png', null],
  ])('finds %s in the site', (image, path) =>
    expect(pathInSite(image, 'demo', 'http://localhost/s/demo/', 'brisk.example')).toBe(path),
  );
});
