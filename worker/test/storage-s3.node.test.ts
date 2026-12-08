import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createS3Storage, deleteRequestParts } from '../src/platform/node/storage-s3';
import { serveStored } from '../src/range';

// AWS S3 rejects a multi-object DeleteObjects (400 InvalidRequest) without an
// integrity header, and aws4fetch signs S3 with UNSIGNED-PAYLOAD so the payload
// hash can't cover it. These tests pin the Content-MD5 that keeps `brisk delete`
// (and the DEPLOY_HISTORY prune) working on live AWS — MinIO tolerates its
// absence, so the fs-only parity suite can't catch a regression here.

const md5b64 = (bytes: Buffer | string): string =>
  createHash('md5')
    .update(typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes)
    .digest('base64');

describe('deleteRequestParts', () => {
  it('sends Content-MD5 = base64(md5(body)) alongside the XML content-type', () => {
    // A non-ASCII key exercises the UTF-8 byte path fetch actually sends.
    const keys = ['deploys/site/7/index.html', 'deploys/site/7/café/<script>.js'];
    const { body, headers } = deleteRequestParts(keys);

    expect(headers['content-type']).toBe('application/xml');
    expect(headers['content-md5']).toBe(md5b64(body));
    // The body is the signed payload, so the digest must match those exact bytes.
    expect(headers['content-md5']).toBe(md5b64(Buffer.from(body, 'utf8')));
    expect(body).toContain('&lt;script&gt;'); // keys are XML-escaped, unchanged
  });
});

describe('createS3Storage delete() wiring', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('signs an outgoing DeleteObjects whose Content-MD5 matches the wire body', async () => {
    let captured: Request | undefined;
    globalThis.fetch = (async (input: Request) => {
      captured = input as Request;
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const storage = createS3Storage({
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'brisk-objects',
      accessKeyId: 'AKIATEST',
      secretAccessKey: 'secret',
      region: 'us-east-1',
    });
    await storage.delete(['deploys/site/1/a.txt', 'deploys/site/1/b.txt']);

    expect(captured).toBeDefined();
    const req = captured!;
    expect(req.method).toBe('POST');
    expect(new URL(req.url).search).toBe('?delete');

    // The digest must cover the exact bytes that go over the wire.
    const sentBytes = Buffer.from(await req.clone().arrayBuffer());
    expect(req.headers.get('content-md5')).toBe(md5b64(sentBytes));

    // aws4fetch signs S3 with UNSIGNED-PAYLOAD, and it must actually sign the
    // Content-MD5 (present in SignedHeaders) or AWS ignores/az-rejects it.
    expect(req.headers.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(req.headers.get('authorization')).toMatch(/SignedHeaders=[^,]*content-md5/);
  });
});

// No S3 server runs in the test suite, so these pin the adapter against what S3
// and MinIO are documented to answer; the R2 and filesystem adapters get the
// same behaviour proven for real by the parity suite.
describe('createS3Storage get() with a range', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const storage = () =>
    createS3Storage({
      endpoint: 'https://s3.us-east-1.amazonaws.com',
      bucket: 'brisk-objects',
      accessKeyId: 'AKIATEST',
      secretAccessKey: 'secret',
      region: 'us-east-1',
    });
  /** Stand in for S3: record each request's Range header, answer from `reply`. */
  const stub = (reply: (range: string | null) => Response): (string | null)[] => {
    const seen: (string | null)[] = [];
    globalThis.fetch = (async (input: Request) => {
      seen.push(input.headers.get('range'));
      return reply(input.headers.get('range'));
    }) as typeof fetch;
    return seen;
  };

  it('sends each kind of range as a Range header', async () => {
    const seen = stub(() => new Response('x', { headers: { 'content-length': '1' } }));
    await storage().get('k');
    await storage().get('k', { range: { offset: 10, length: 10 } });
    await storage().get('k', { range: { offset: 90 } });
    await storage().get('k', { range: { suffix: 5 } });
    expect(seen).toEqual([null, 'bytes=10-19', 'bytes=90-', 'bytes=-5']);
  });

  it('reports the slice and the whole size from a 206', async () => {
    stub(
      () =>
        new Response('0123456789', {
          status: 206,
          headers: { 'content-length': '10', 'content-range': 'bytes 10-19/100', etag: '"abc"' },
        }),
    );
    const object = await storage().get('k', { range: { offset: 10, length: 10 } });
    expect(object).toMatchObject({ size: 100, etag: 'abc', range: { offset: 10, length: 10 } });
    expect(await new Response(object!.body).text()).toBe('0123456789');
  });

  it('returns the whole object, unsliced, when S3 ignores the range', async () => {
    stub(() => new Response('whole', { headers: { 'content-length': '5' } }));
    const object = await storage().get('k', { range: { offset: 1, length: 2 } });
    expect(object!.size).toBe(5);
    expect(object!.range).toBeUndefined();
  });

  it('re-reads without the range when S3 says 416, so the caller can measure', async () => {
    const seen = stub((range) =>
      range
        ? new Response('<Error/>', { status: 416, headers: { 'content-range': 'bytes */5' } })
        : new Response('whole', { headers: { 'content-length': '5' } }),
    );
    const object = await storage().get('k', { range: { offset: 500 } });
    expect(seen).toEqual(['bytes=500-', null]);
    expect(object!.size).toBe(5);
    expect(object!.range).toBeUndefined();
  });

  it('serves the bare S3 etag quoted, and If-Range with the quoted tag gets the slice', async () => {
    stub(
      () =>
        new Response('0123456789', {
          status: 206,
          headers: { 'content-length': '10', 'content-range': 'bytes 10-19/100', etag: '"abc"' },
        }),
    );
    const res = await serveStored(
      storage(),
      'k',
      new Headers({ range: 'bytes=10-19', 'if-range': '"abc"' }),
      () => 'video/mp4',
    );
    expect(res!.status).toBe(206);
    expect(res!.headers.get('etag')).toBe('"abc"');
  });
});
