import { siteFromHost, serveSite } from './sites';
import type { Platform } from './platform/types';
import { imageSize } from './image-size';

/** Past this a picture costs a gallery visitor more than a screenshot would. */
const MAX_BYTES = 2 * 1024 * 1024;

/** No SVG: it is served from the dashboard's origin, where it could run script. */
const RASTER = /^image\/(png|jpeg|webp|gif)\b/;

export interface Picture {
  body: ArrayBuffer;
  contentType: string;
}

const attribute = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(
    tag,
  );
  return match?.[1] ?? match?.[2] ?? match?.[3];
};

/** The page's `og:image` address as written, entities decoded. */
export function openGraphImage(html: string): string | null {
  for (const [tag] of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<meta\s[^>]*>/gi)) {
    const property = attribute(tag, 'property') ?? attribute(tag, 'name');
    const content = attribute(tag, 'content')?.trim();
    if (property?.toLowerCase() === 'og:image' && content) return content.replace(/&amp;/gi, '&');
  }
  return null;
}

/** Where `image` lives inside the site, or null when it points anywhere else. */
export function pathInSite(
  image: string,
  site: string,
  siteUrl: string,
  baseHost?: string,
): string | null {
  let url: URL;
  try {
    url = new URL(image, siteUrl);
    const path = decodeURIComponent(url.pathname);
    if (siteFromHost(url.host, baseHost) === site) return path;
    const prefix = `/s/${site}/`;
    const ours = url.host === new URL(siteUrl).host || url.host === baseHost;
    return ours && path.startsWith(prefix) ? path.slice(prefix.length - 1) : null;
  } catch {
    return null;
  }
}

/**
 * The picture a site chose for itself: its home page's `og:image`, when that is
 * one of the site's own files. An address elsewhere is not fetched, so a deploy
 * can't make the server call a host of its choosing.
 */
export async function sitePicture(
  platform: Platform,
  site: string,
  siteUrl: string,
  baseHost?: string,
): Promise<Picture | null> {
  const page = await serveSite(platform, site, '');
  if (!page?.headers.get('content-type')?.includes('text/html')) return null;
  const image = openGraphImage(await page.text());
  const path = image && pathInSite(image, site, siteUrl, baseHost);
  const file = path && (await serveSite(platform, site, path));
  if (!file) return null;
  const contentType = file.headers.get('content-type') ?? '';
  if (!RASTER.test(contentType)) return null;
  const body = await file.arrayBuffer();
  return body.byteLength <= MAX_BYTES && imageSize(body) ? { body, contentType } : null;
}
