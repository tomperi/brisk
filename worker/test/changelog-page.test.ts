import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

/** /changelog is generated (scripts/build-changelog.mjs); its pictures are plain
 *  worker assets under assets/changelog/, served beside the page. */
describe('/changelog', () => {
  it('serves the page and the pictures it links', async () => {
    const page = await SELF.fetch('http://localhost/changelog');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    const src = /<img src="(\/changelog\/[^"]+\.png)"/.exec(await page.text())?.[1];
    expect(src).toBeTruthy();
    const img = await SELF.fetch(`http://localhost${src}`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(img.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
