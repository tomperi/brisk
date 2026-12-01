import type { Plugin } from './types';

const escapeAttr = (s: string): string => s.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * Insert each enabled widget's <script> just before </body>. String-based so it
 * works on every platform (Cloudflare workerd, Node, …) — an HTMLRewriter here
 * would be Cloudflare-only. Only touches text/html; every other content type
 * passes through untouched. `site` rides on the tag as data-brisk-site so the
 * widget knows which site's actions to call (it can't derive that on a subdomain).
 */
export async function injectWidgets(
  res: Response,
  plugins: Plugin[],
  enabled: string[],
  site: string,
): Promise<Response> {
  if (!(res.headers.get('content-type') ?? '').includes('text/html')) return res;
  const widgets = plugins.filter((p) => p.widget && enabled.includes(p.id));
  if (!widgets.length) return res;

  const tags = widgets
    .map(
      (p) =>
        `<script src="/_plugins/${p.id}/widget.js" data-brisk-plugin="${p.id}" data-brisk-site="${escapeAttr(site)}" defer></script>`,
    )
    .join('');

  const html = await res.text();
  // Slot the scripts just before the last closing </body>, matched on the
  // original string (lowercasing a copy shifts offsets when case-folding
  // changes length, e.g. İ → i̇). A page with no body tag — a bare fragment
  // browsers render anyway — gets them appended at the end instead.
  //
  // Last match, not first: a literal "</body>" inside an inline script or
  // comment *before* the real close is the common hazard, and the last match
  // skips past it. The inverse — literal "</body>" text trailing the real
  // close — misplaces the tags; a known, accepted limit of string injection
  // (anything stricter needs an HTML tokenizer).
  let idx = -1;
  for (const m of html.matchAll(/<\/body\s*>/gi)) idx = m.index ?? -1;
  const out = idx >= 0 ? html.slice(0, idx) + tags + html.slice(idx) : html + tags;

  // The body changed, so the stored length and etag no longer describe it: let
  // the runtime recompute the length from the string, and retag the page.
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  const stored = headers.get('etag');
  if (stored) headers.set('etag', await injectedEtag(stored, tags));
  return new Response(out, { status: res.status, statusText: res.statusText, headers });
}

/**
 * The entity tag of a page with `tags` injected: the stored file's own tag plus
 * a digest of what was added. It is what lets a member's reload be answered
 * with a 304 instead of the whole page again.
 *
 * The tag is derived from the inputs, not measured from the output, so it is
 * only right while the stored file and `tags` are everything the injected page
 * depends on. Anything else injection ever writes into a page — something
 * per-user or per-request, or anything placed outside `tags` — has to be folded
 * in here too. Miss that and members are told "not modified" about a page that
 * has changed: a deploy that looks like it didn't take, with no test failing.
 * Digesting `out` instead would close that hole, at the price of hashing every
 * page on every request.
 *
 * Weak (`W/`), because it vouches for the same page, not the same bytes: where
 * the tags land in the page can move between Brisk versions.
 */
async function injectedEtag(stored: string, tags: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(tags));
  const hash = [...new Uint8Array(digest).subarray(0, 4)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return `W/"${stored.replace(/^W\/|"/g, '')}-${hash}"`;
}
