// Renders the repo-root CHANGELOG.md into worker/assets/changelog.html, the
// dashboard's /changelog page. Generated like brisk.js (gitignored, built), so
// CHANGELOG.md stays the single source of truth. Wired into `pnpm build` ahead
// of tsc; see worker/package.json.
//
// This is a deliberately tiny Keep a Changelog -> HTML renderer for exactly the
// subset the file uses: `## [version] - date` sections, `### Group` subheadings,
// `- item` bullets with inline `code`, **bold**, and [text](url), and
// `![alt](worker/assets/changelog/<file>.png)` lines indented under a bullet.
// No markdown dependency.
//
// `node build-changelog.mjs [CHANGELOG.md] [out.html]` (defaults: the repo's).
import { closeSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)); // worker/scripts
const SOURCE = process.argv[2] ?? join(here, '..', '..', 'CHANGELOG.md'); // repo root
const OUT = process.argv[3] ?? join(here, '..', 'assets', 'changelog.html'); // worker/assets
const ROOT = dirname(SOURCE); // image paths are relative to CHANGELOG.md, so they render on GitHub too

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Only http(s) and relative (scheme-less) links may reach an href. A CHANGELOG
// entry is committed source, but the page renders on the authed apex, so a
// `[x](javascript:…)` line must not become a live script URL. Browsers strip
// ASCII whitespace/controls when resolving a scheme (`java\tscript:` still
// runs), so strip those before deciding; any non-http(s) scheme collapses to a
// dead `#`.
const safeUrl = (url) => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\u0000-\u0020]/g, ''));
  return scheme && !/^https?$/i.test(scheme[1]) ? '#' : url.trim();
};

// Inline markdown -> HTML. Runs on already-escaped text, so brackets, parens,
// backticks, and asterisks survive to be matched here; links first, then code
// spans, then bold (so a `**bold**` link label still renders).
const inline = (text) =>
  escapeHtml(text)
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      (_, label, url) => `<a href="${safeUrl(url).replace(/"/g, '&quot;')}">${label}</a>`,
    )
    .replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

// Images live in worker/assets/changelog/, which the worker serves at
// /changelog/ behind the same gate as the page. Any other path is a build error
// rather than a silently dropped or rewritten image.
const IMAGE_LINE = /^\s+!\[([^\]]*)\]\((.*)\)\s*$/;
const IMAGE_PATH = /^worker\/assets\/changelog\/([a-z0-9][a-z0-9._-]*\.png)$/;

// Captures are taken at 2x, so the layout size is half the PNG's pixel size.
function pngSize(path) {
  const header = Buffer.alloc(24);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, header, 0, 24, 0);
  } finally {
    closeSync(fd);
  }
  if (header.toString('latin1', 12, 16) !== 'IHDR') throw new Error(`${path} is not a PNG`);
  return { width: Math.round(header.readUInt32BE(16) / 2), height: Math.round(header.readUInt32BE(20) / 2) };
}

function image(alt, path, where) {
  const m = IMAGE_PATH.exec(path);
  if (!m) throw new Error(`${where}: image ${path} must be worker/assets/changelog/<name>.png`);
  if (!alt.trim()) throw new Error(`${where}: image ${path} needs alt text`);
  return { alt: alt.trim(), src: `/changelog/${m[1]}`, ...pngSize(join(ROOT, path)) };
}

// CHANGELOG.md -> [{ version, date, groups: [{ name, items: [{ text, images }] }] }].
// An indented image line belongs to the bullet above it, with or without a blank
// line between. Everything else (the H1, intro prose, blank lines,
// link-reference definitions) is ignored — the page renders its own chrome.
function parse(md) {
  const releases = [];
  let release = null;
  let group = null;
  let itemOpen = false; // mid-bullet, so indented wrapped lines fold into it
  let item = null; // the bullet an indented image attaches to
  for (const [index, line] of md.split('\n').entries()) {
    const where = `CHANGELOG.md:${index + 1}`;
    let m;
    if ((m = /^##\s+\[([^\]]+)\](?:\s+-\s+(.+))?\s*$/.exec(line))) {
      release = { version: m[1].trim(), date: (m[2] || '').trim(), groups: [] };
      releases.push(release);
      group = item = null;
      itemOpen = false;
    } else if ((m = /^###\s+(.+?)\s*$/.exec(line))) {
      group = release ? { name: m[1].trim(), items: [] } : null;
      if (group) release.groups.push(group);
      item = null;
      itemOpen = false;
    } else if ((m = /^[-*]\s+(.+)$/.exec(line))) {
      item = group ? { text: m[1].trim(), images: [] } : null;
      if (item) group.items.push(item);
      itemOpen = Boolean(item);
    } else if ((m = IMAGE_LINE.exec(line))) {
      if (!item) throw new Error(`${where}: an image must sit indented under a bullet`);
      item.images.push(image(m[1], m[2], where));
      itemOpen = false;
    } else if (release && /^\s*!\[/.test(line)) {
      throw new Error(`${where}: indent the image under its bullet`);
    } else if (itemOpen && /^\s+\S/.test(line)) {
      item.text += ' ' + line.trim(); // wrapped bullet
    } else {
      if (item?.images.length && /^\s+\S/.test(line))
        throw new Error(`${where}: text after an image; put images last in their bullet`);
      itemOpen = false; // blank line, H1, intro prose, link-ref defs
      if (line.trim()) item = null;
    }
  }
  return releases;
}

const slug = (version) =>
  version
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const attr = (s) => escapeHtml(s).replace(/"/g, '&quot;');

const figure = (img) =>
  `<figure><img src="${img.src}" alt="${attr(img.alt)}" loading="lazy" width="${img.width}" height="${img.height}" />` +
  `<figcaption>${escapeHtml(img.alt)}</figcaption></figure>`;

function renderRelease(release) {
  const id = slug(release.version);
  const date = release.date ? ` <span class="date">${escapeHtml(release.date)}</span>` : '';
  const heading = `<h2 id="${id}"><a href="#${id}">${escapeHtml(release.version)}</a>${date}</h2>`;
  const groups = release.groups.filter((g) => g.items.length);
  const body = groups.length
    ? groups
        .map(
          (g) =>
            `        <h3>${escapeHtml(g.name)}</h3>\n        <ul>\n` +
            g.items.map((it) => `          <li>${inline(it.text)}${it.images.map(figure).join('')}</li>`).join('\n') +
            `\n        </ul>`,
        )
        .join('\n')
    : `        <p class="empty">Nothing yet.</p>`;
  return `      <section class="release">\n        ${heading}\n${body}\n      </section>`;
}

function page(releases) {
  const sections = releases.map(renderRelease).join('\n\n');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>brisk changelog</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/app.css" />
    <script src="/brisk.js" defer></script>
    <script src="/header.js" defer></script>
  </head>
  <body>
    <main class="doc changelog">
      <header>
        <a class="wordmark" href="/">brisk<span class="cursor">▮</span></a>
        <nav>
          <a href="/docs">docs</a>
          <a href="/host">hosting</a>
          <a href="/changelog">changelog</a>
          <a href="/skill">skill</a>
          <a href="https://github.com/tomperi/brisk">source</a>
          <a href="/auth/login" id="signin" hidden>sign in</a>
          <span class="whoami" id="whoami" hidden>
            <span class="presence" id="presence" hidden></span><span id="who"></span>
          </span>
        </nav>
      </header>

      <h1>Changelog</h1>
      <p class="lede">
        Every notable change to Brisk, newest first. Generated from
        <a href="https://github.com/tomperi/brisk/blob/main/CHANGELOG.md">CHANGELOG.md</a> — the
        single source of truth — and mirrored to
        <a href="https://github.com/tomperi/brisk/releases">GitHub Releases</a> on every tag.
      </p>

${sections}

      <footer>
        <span>brisk</span>
        <a href="/">home</a>
        <a href="/docs">docs</a>
        <a href="/skill">skill</a>
        <a href="https://github.com/tomperi/brisk/releases">releases</a>
      </footer>
    </main>
  </body>
</html>
`;
}

const releases = parse(readFileSync(SOURCE, 'utf8'));
writeFileSync(OUT, page(releases));
const images = releases.flatMap((r) => r.groups.flatMap((g) => g.items.flatMap((i) => i.images)));
console.log(`changelog → ${relative(process.cwd(), OUT)} (${releases.length} releases, ${images.length} images)`);
