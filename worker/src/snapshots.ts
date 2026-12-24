import { imageSize } from './image-size';
import { sitePicture } from './opengraph';
import type { Platform, ScreenshotCookie } from './platform/types';
import { POINTER_TTL_MS } from './sites';

/** Outlives every isolate's cached pointer, or the browser could be served the
 *  previous deploy. Also makes a burst of deploys (`brisk dev`) one picture. */
const SETTLE_MS = POINTER_TTL_MS + 1_000;

export const snapshotKey = (site: string, id: string): string => `snapshots/${site}/${id}`;

export interface SnapshotRequest {
  /** The site's public address. */
  url: string;
  cookie: ScreenshotCookie;
  baseHost?: string;
  settleMs?: number;
}

interface LiveRow {
  active_deploy: string;
  snapshot: string | null;
}

const liveRow = (platform: Platform, site: string): Promise<LiveRow | null> =>
  platform.db
    .prepare('SELECT active_deploy, snapshot FROM sites WHERE name = ?')
    .bind(site)
    .first<LiveRow>();

/**
 * Give a site's live deploy its picture: the site's own `og:image`, else a
 * screenshot. Returns false when a newer deploy (or a delete) overtook it: that
 * deploy takes its own.
 */
export async function takeSnapshot(
  platform: Platform,
  site: string,
  { url, cookie, baseHost, settleMs = SETTLE_MS }: SnapshotRequest,
): Promise<boolean> {
  const before = await liveRow(platform, site);
  if (!before) return false;
  const deploy = before.active_deploy;
  if (settleMs) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    if ((await liveRow(platform, site))?.active_deploy !== deploy) return false;
  }

  const picture = (await sitePicture(platform, site, url, baseHost)) ?? {
    body: await screenshot(
      platform,
      platform.screenshotOrigin ? `${platform.screenshotOrigin}/s/${site}/` : url,
      cookie,
    ),
    contentType: 'image/jpeg',
  };
  const size = imageSize(picture.body);
  if (!size) throw new Error(`the picture of ${site} is not an image`);

  const id = `${deploy}-${crypto.randomUUID().slice(0, 4)}-${size.width}x${size.height}`;
  await platform.storage.put(snapshotKey(site, id), picture.body, {
    contentType: picture.contentType,
  });
  const { meta } = await platform.db
    .prepare('UPDATE sites SET snapshot = ? WHERE name = ? AND active_deploy = ?')
    .bind(id, site, deploy)
    .run();
  const unused = meta.changes ? before.snapshot : id;
  if (unused) await platform.storage.delete([snapshotKey(site, unused)]);
  return meta.changes > 0;
}

function screenshot(platform: Platform, url: string, cookie: ScreenshotCookie) {
  if (!platform.screenshot) throw new Error('this runtime has no browser');
  return platform.screenshot(url, cookie);
}
