// Handles drafts saved before a comment posted on submit; delete it in the first release after 0.4.5.
import { anchorOfRecord, type AnchorFields } from './anchor';
import { createArgs } from './compose';
import { escapeHtml } from './panel';
import { storageKey } from './site-comments';

type OldDraft = AnchorFields & {
  id: string;
  text: string;
  page: string;
  route?: string;
  label: string;
  textSnippet: string;
  html: string;
};

/** The old drafts of the sites on screen, as one notice: their text, then Publish all or Discard all. */
export function oldDrafts(
  homes: () => readonly { site: string; page: string }[],
  post: (site: string, args: Record<string, string>) => Promise<unknown>,
) {
  const key = (site: string) => storageKey(site, 'drafts');
  const read = (site: string): OldDraft[] => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(key(site)) || '[]');
      return Array.isArray(v) ? (v as OldDraft[]) : [];
    } catch {
      return [];
    }
  };
  const drop = (site: string, id: string) => {
    const left = read(site).filter((d) => d.id !== id);
    if (left.length) localStorage.setItem(key(site), JSON.stringify(left));
    else localStorage.removeItem(key(site));
  };
  const sites = () => [...new Set(homes().map((h) => h.site))];
  let armed = false;
  let busy = false;
  const count = () => sites().reduce((n, site) => n + read(site).length, 0);
  return {
    count,
    html() {
      const n = count();
      if (!n) return '';
      const off = busy ? ' disabled' : '';
      const here = (site: string, page: string) =>
        homes().some((h) => h.site === site && h.page === page);
      const lines = sites()
        .flatMap((site) =>
          read(site).map(
            (d) =>
              `<li><span class="od-tx" title="${escapeHtml(d.text)}">${escapeHtml(d.text)}</span>${here(site, d.page) ? '' : `<span class="od-pg">${escapeHtml(d.page || '/')}</span>`}</li>`,
          ),
        )
        .join('');
      return `<div class="old-drafts" role="status"><div class="od-bar"><span>${n} unsent comment${n === 1 ? '' : 's'} from an older version</span><button class="btn sm pri" data-act="old-drafts-publish"${off}>Publish all</button><button class="btn sm ${armed ? 'danger' : 'ghost'}" data-act="old-drafts-discard"${off}>${armed ? 'Click again to discard' : 'Discard all'}</button></div><ul>${lines}</ul></div>`;
    },
    /** Posts each one and removes it once it posts; the ones that fail stay. */
    async publish(): Promise<{ posted: number; failed: number }> {
      const out = { posted: 0, failed: 0 };
      if (busy) return out;
      busy = true;
      armed = false;
      try {
        for (const site of sites())
          for (const d of read(site)) {
            try {
              await post(site, createArgs(d.text, { ...d, anchor: anchorOfRecord(d) }));
              drop(site, d.id);
              out.posted++;
            } catch {
              out.failed++;
            }
          }
      } finally {
        busy = false;
      }
      return out;
    },
    /** The first call only arms; the second removes them all and returns true. */
    discard(): boolean {
      if (busy) return false;
      armed = !armed;
      if (armed) return false;
      for (const site of sites()) localStorage.removeItem(key(site));
      return true;
    },
    /** Returns whether it was armed. */
    disarm(): boolean {
      const was = armed;
      armed = false;
      return was;
    },
  };
}
