import { resolveRange } from '../../range';
import type { Storage } from '../types';

/** R2 implementation of `Storage`. Normalizes R2's httpMetadata/httpEtag into
 *  the flat `StoredObject` shape; Brisk only ever stores a Content-Type. */
export function cloudflareStorage(bucket: R2Bucket): Storage {
  return {
    async get(key, opts) {
      // R2 rejects a range it can't serve by throwing. The size that decides
      // that is only known from the object, so read it whole instead and let
      // the caller compare. `undefined` is "not read yet"; null is "no such key".
      let o: R2ObjectBody | null | undefined;
      if (opts?.range) o = await bucket.get(key, { range: opts.range }).catch(() => undefined);
      const range = o && opts?.range ? resolveRange(opts.range, o.size) : null;
      if (o === undefined) o = await bucket.get(key);
      if (!o) return null;
      const h = new Headers();
      o.writeHttpMetadata(h);
      return {
        body: o.body,
        contentType: h.get('content-type') ?? undefined,
        etag: o.httpEtag,
        size: o.size,
        ...(range && { range }),
      };
    },
    async put(key, body, opts) {
      await bucket.put(
        key,
        body,
        opts?.contentType ? { httpMetadata: { contentType: opts.contentType } } : undefined,
      );
    },
    async list({ prefix, cursor }) {
      const page = await bucket.list({ prefix, cursor });
      return {
        objects: page.objects.map((o) => ({ key: o.key, size: o.size })),
        cursor: page.truncated ? page.cursor : undefined,
      };
    },
    async delete(keys) {
      await bucket.delete(keys);
    },
  };
}
