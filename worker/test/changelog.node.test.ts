import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(__dirname, '..', 'scripts', 'build-changelog.mjs');

/** A PNG header is all the renderer reads: signature, then the IHDR size. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function render(md: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'changelog-'));
  mkdirSync(join(dir, 'worker', 'assets', 'changelog'), { recursive: true });
  writeFileSync(join(dir, 'worker', 'assets', 'changelog', '1.0.0-labels.png'), png(1600, 900));
  writeFileSync(join(dir, 'CHANGELOG.md'), md);
  execFileSync('node', [SCRIPT, join(dir, 'CHANGELOG.md'), join(dir, 'out.html')], {
    stdio: 'pipe',
  });
  return readFileSync(join(dir, 'out.html'), 'utf8');
}

const release = (body: string) =>
  `# Changelog\n\n## [1.0.0] - 2026-01-01\n\n### Added\n\n${body}\n`;

describe('build-changelog', () => {
  it('renders an indented image as a figure inside its bullet, at half its pixel size', () => {
    const html = render(
      release(
        '- **Labels** on every site.\n\n  ![The label bar](worker/assets/changelog/1.0.0-labels.png)\n- Next item.',
      ),
    );
    expect(html).toContain(
      '<li><strong>Labels</strong> on every site.<figure><img src="/changelog/1.0.0-labels.png" alt="The label bar" loading="lazy" width="800" height="450" /><figcaption>The label bar</figcaption></figure></li>',
    );
    expect(html).toContain('<li>Next item.</li>');
  });

  it('takes an image right under a wrapped bullet, and escapes its alt text', () => {
    const html = render(
      release(
        '- One\n  two.\n  ![A "quoted" <b>alt</b>](worker/assets/changelog/1.0.0-labels.png)',
      ),
    );
    expect(html).toContain('<li>One two.<figure>');
    expect(html).toContain('alt="A &quot;quoted&quot; &lt;b&gt;alt&lt;/b&gt;"');
  });

  it('refuses an image outside worker/assets/changelog/', () => {
    for (const path of [
      'https://example.com/x.png',
      'javascript:alert(1)',
      'worker/assets/changelog/../app.css',
      'worker/assets/og.png',
    ]) {
      expect(() => render(release(`- Item.\n\n  ![x](${path})`))).toThrow(
        /must be worker\/assets\/changelog/,
      );
    }
  });

  it('refuses an image with no alt text, a missing file, or no bullet above it', () => {
    expect(() =>
      render(release('- Item.\n  ![](worker/assets/changelog/1.0.0-labels.png)')),
    ).toThrow(/needs alt text/);
    expect(() =>
      render(release('- Item.\n  ![x](worker/assets/changelog/1.0.0-nope.png)')),
    ).toThrow();
    expect(() => render(release('![x](worker/assets/changelog/1.0.0-labels.png)'))).toThrow(
      /indent the image/,
    );
  });
});
