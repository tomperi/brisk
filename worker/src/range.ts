import type { RangeRequest, Storage } from './platform/types';

/**
 * A `Range` header as one slice, or null to serve the whole file. Only a single
 * byte range counts: several ranges, another unit or a malformed header are all
 * allowed to get the full body (RFC 9110 §14.2), and a browser seeking in a
 * video only ever sends one.
 */
export function parseRange(header: string | null | undefined): RangeRequest | null {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!m) return null;
  const [first, last] = [m[1]!, m[2]!];
  if (!first && !last) return null;
  const [from, to] = [Number(first), Number(last)];
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
  if (!first) return { suffix: to };
  if (!last) return { offset: from };
  return to < from ? null : { offset: from, length: to - from + 1 };
}

/** The bytes `range` covers in an object of `size`, clamped to its end — or
 *  null when it covers none of them, which is a 416. */
export function resolveRange(
  range: RangeRequest,
  size: number,
): { offset: number; length: number } | null {
  if ('suffix' in range) {
    const length = Math.min(range.suffix, size);
    return length > 0 ? { offset: size - length, length } : null;
  }
  if (range.offset >= size) return null;
  return {
    offset: range.offset,
    length: Math.min(range.length ?? Infinity, size - range.offset),
  };
}

const isHtml = (type: string | undefined): boolean => (type ?? '').includes('text/html');

/** Entity tags as bare values: adapters disagree on the quotes (S3's are
 *  stripped), and a client echoes back whichever form it was sent. */
const bareEtag = (tag: string): string => tag.trim().replace(/^"|"$/g, '');

/** An entity tag must be quoted on the wire (RFC 9110 §8.8.3). */
const quotedEtag = (tag: string): string => (/^(W\/)?"/.test(tag) ? tag : `"${tag}"`);

/**
 * Answer a GET for a stored object: 200 with the whole file, 206 with the slice
 * a `Range` header asked for, or 416 when that slice is past the end. Null when
 * the object doesn't exist. Sets the headers that describe the body; the caller
 * adds its own caching policy.
 *
 * HTML is never sliced. Members get widget tags injected into every page, so
 * offsets into the stored file would point somewhere else in what they receive.
 */
export async function serveStored(
  storage: Storage,
  key: string,
  request: Headers | undefined,
  typeOf: (stored: string | undefined) => string | undefined,
): Promise<Response | null> {
  const wanted = parseRange(request?.get('range'));
  let object = await storage.get(key, wanted ? { range: wanted } : undefined);
  if (!object) return null;

  const type = typeOf(object.contentType);
  // If-Range guards a resumed download against a redeploy in between: the
  // slice only fits the file the client already holds part of. Dates never
  // match — there is no Last-Modified to compare one against.
  const ifRange = request?.get('if-range');
  const slice =
    wanted && !isHtml(type) && (!ifRange || bareEtag(ifRange) === bareEtag(object.etag))
      ? wanted
      : null;
  // The type and etag are only known once the object is read, so a slice can
  // arrive that must not be sent. Rare enough to pay for a second read.
  if (object.range && !slice) {
    await object.body.cancel();
    object = await storage.get(key);
    if (!object) return null;
  }

  const headers = new Headers();
  if (type) headers.set('content-type', type);
  headers.set('etag', quotedEtag(object.etag));
  if (isHtml(type)) return new Response(object.body, { headers });

  headers.set('accept-ranges', 'bytes');
  if (slice && !resolveRange(slice, object.size)) {
    await object.body.cancel();
    headers.set('content-range', `bytes */${object.size}`);
    return new Response(null, { status: 416, headers });
  }
  if (slice && object.range) {
    const { offset, length } = object.range;
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('content-length', String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('content-length', String(object.size));
  return new Response(object.body, { headers });
}

/** Weak comparison (RFC 9110 §8.8.3.2): a `W/` prefix doesn't count either. */
const weakEtag = (tag: string): string => bareEtag(tag.trim().replace(/^W\//, ''));

/**
 * Swap `res` for a bodiless 304 when the request's `If-None-Match` names the
 * entity tag `res` carries — the client already holds this exact file. Runs on
 * the finished response so every way of producing one is covered alike: read
 * from storage, rewritten with widget tags, or answered from the visitor cache.
 */
export async function notModified(request: Headers, res: Response): Promise<Response> {
  const asked = request.get('if-none-match');
  const etag = res.headers.get('etag');
  if (!asked || !etag) return res;
  const held = asked.trim() === '*' || asked.split(',').some((t) => weakEtag(t) === weakEtag(etag));
  if (!held) return res;

  // Nothing will read the body now, and an unread file stream keeps its handle
  // open until it is collected.
  await res.body?.cancel();
  const headers = new Headers({ etag });
  const caching = res.headers.get('cache-control');
  if (caching) headers.set('cache-control', caching);
  return new Response(null, { status: 304, headers });
}
