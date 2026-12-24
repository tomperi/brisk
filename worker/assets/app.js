// Dashboard logic. Dogfoods the Brisk SDK: identity via brisk.me(),
// the "n here now" dot via channel presence.

const $ = (id) => document.getElementById(id);

function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function humanBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} kB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

function wireCopy(button, text) {
  const label = button.textContent;
  let reset;
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text ?? button.dataset.copy);
    clearTimeout(reset);
    button.classList.add('done');
    button.textContent = 'copied';
    reset = setTimeout(() => {
      button.classList.remove('done');
      button.textContent = label;
    }, 1200);
  });
}

document.querySelectorAll('.copy[data-copy]').forEach((b) => wireCopy(b));

// Identity + the header presence dot are handled by the shared header.js, which
// exposes the resolved-user promise as window.briskWhoami (used below).

// ---- site list ----------------------------------------------------------------

// The server searches and pages; `sites` is only the page on screen, and
// `listing` holds the counts for everything that matches.

const PAGE_SIZE = 100;
let sites = [];
let listing = { query: null, total: 0, matching: 0, page: 1, pages: 1, labels: [] };
let anySite; // the last site seen, for the shape of a site URL
let gallery;

// ---- label filter -----------------------------------------------------------------
// The selected labels live in the URL (?labels=marketing,dashboard) so a filtered
// view is a link you can share. A site shows only when it has every one of them.

const selectedFromUrl = () =>
  new Set(
    (new URLSearchParams(location.search).get('labels') ?? '')
      .split(',')
      .map((l) => l.trim().toLowerCase())
      .filter(Boolean),
  );

let selected;
let page;

function readFilters() {
  const params = new URLSearchParams(location.search);
  selected = selectedFromUrl();
  $('filter').value = params.get('q') ?? '';
  page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
}
readFilters();

function listQuery() {
  const params = new URLSearchParams({ limit: PAGE_SIZE, page });
  const q = $('filter').value.trim();
  if (q) params.set('q', q);
  if (selected.size) params.set('labels', [...selected].join(','));
  return params.toString();
}

function saveFilters(replace = false) {
  const url = new URL(location.href);
  const put = (key, value) =>
    value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
  put('labels', [...selected].join(','));
  put('q', $('filter').value);
  put('page', page > 1 && page);
  if (gallery) put('view', gallery.view === 'gallery' && 'gallery');
  // Commas read better than %2C in a link people paste around.
  history[replace ? 'replaceState' : 'pushState'](null, '', url.href.replace(/%2C/gi, ','));
}

async function setSelected(next, focusLabel) {
  selected = next;
  page = 1;
  saveFilters();
  await load();
  gallery?.filtered(focusLabel);
}

async function turnTo(number) {
  page = number;
  saveFilters();
  await load();
  window.scrollBy(0, $('results').getBoundingClientRect().top - $('site-tools').offsetHeight);
  document
    .querySelector('.pane:not([inert]) :is(.site-row, .print) > a')
    ?.focus({ preventScroll: true });
}

$('newer').onclick = () => turnTo(listing.page - 1);
$('older').onclick = () => turnTo(listing.page + 1);

const toggleLabel = (label) => {
  const next = new Set(selected);
  if (!next.delete(label)) next.add(label);
  setSelected(next, label);
};

addEventListener('popstate', () => {
  readFilters();
  gallery?.readURL();
  render();
  if (loading || listQuery() !== listing.query) load();
});

function labelButton(label, className) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = `#${label}`;
  b.dataset.label = label;
  b.addEventListener('click', () => toggleLabel(label));
  return b;
}

/** Selected labels as removable chips, then every other label on the matching
 *  sites with how many of them carry it: a click never empties the list. */
function renderLabelBar(bar = $('label-filter')) {
  const chips = [...selected].map((label) => {
    const chip = labelButton(label, 'chip');
    chip.title = `stop filtering by ${label}`;
    chip.append(cell('x', '×'));
    return chip;
  });
  const facets = listing.labels
    .filter(({ label }) => !selected.has(label))
    .map(({ label, sites: n }) => {
      const facet = labelButton(label, 'label facet');
      facet.title = `only sites labelled ${label}`;
      facet.append(cell('n', String(n)));
      return facet;
    });
  bar.replaceChildren(...chips, ...facets);
  bar.hidden = !bar.childElementCount;
}

// ---- label editing ---------------------------------------------------------------
// Members change a row's labels in place (PATCH /api/sites/:name/labels); signed-out
// visitors on a public instance only read and filter.

let canEdit = false;
let editing = null; // the name of the site whose labels are open for editing
let labelError = null; // { site, text, typed }: shown on that site's row until its editor closes
let draft = { site: null, value: '' }; // what the user is typing, kept across renders
let saving = Promise.resolve(); // label changes go one at a time, so responses land in order
let savedDuringLoad = null; // Map(name → labels) of saves that land while load() fetches
let focusLabelInput = false;
let focusEditButton = null; // the site whose editor just closed: focus goes back to its button

window.briskWhoami?.then((user) => {
  canEdit = Boolean(user);
  if (sites.length && (!gallery || canEdit)) render();
});

function toggleEditing(name) {
  editing = editing === name ? null : name;
  // A failed save on a row the user left waits there, with what they typed.
  labelError = editing && labelError?.site === editing ? labelError : null;
  draft = { site: editing, value: labelError?.typed ?? '' };
  focusLabelInput = editing !== null;
  focusEditButton = editing === null ? name : null;
  render();
  if (editing) loadLabelOptions();
}

function changeLabels(site, change, typed = '') {
  saving = saving.then(() => saveLabels(site, change, typed));
}

async function saveLabels(site, change, typed) {
  let error = '';
  try {
    const res = await fetch(`/api/sites/${encodeURIComponent(site.name)}/labels`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    const info = await res.json().catch(() => ({}));
    if (res.ok) {
      // load() may have swapped `sites` for fresh objects since this save was queued.
      for (const s of [site, sites.find((s) => s.name === site.name)])
        if (s) s.labels = info.labels;
      savedDuringLoad?.set(site.name, info.labels);
    } else error = info.error ?? `couldn't save the labels (${res.status})`;
  } catch {
    error = "couldn't reach the server — try again";
  }
  if (error) labelError = { site: site.name, text: error, typed };
  else if (labelError?.site === site.name) labelError = null;
  // A saved add clears the input only if it still holds what was sent.
  if (!error && typed && draft.site === site.name && draft.value === typed) draft.value = '';
  render();
  if (error) return;
  load(); // the counts moved, and the row may no longer match
  loadLabelOptions();
}

let labelsInUse = [];

async function loadLabelOptions() {
  const res = await fetch('/api/labels').catch(() => null);
  if (!res?.ok) return;
  labelsInUse = (await res.json()).labels.map(({ label }) => label);
  const site = sites.find((s) => s.name === editing);
  if (site) labelOptions(site);
}

/** Every label in use, most used first, minus the ones this site already has. */
function labelOptions(site) {
  $('label-options').replaceChildren(
    ...labelsInUse
      .filter((label) => !(site.labels ?? []).includes(label))
      .map((label) => Object.assign(document.createElement('option'), { value: label })),
  );
}

function labelEditor(site) {
  const line = document.createElement('span');
  line.className = 'labels editing';
  for (const label of site.labels ?? []) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = `#${label}`;
    chip.title = `remove ${label} from ${site.name}`;
    chip.append(cell('x', '×'));
    chip.addEventListener('click', () => {
      $('label-input')?.focus();
      changeLabels(site, { remove: [label] });
    });
    line.append(chip);
  }
  labelOptions(site);
  const input = document.createElement('input');
  input.id = 'label-input';
  input.className = 'label-input';
  input.setAttribute('list', 'label-options');
  input.placeholder = (site.labels ?? []).length ? 'add another' : 'add a label';
  input.autocomplete = 'off';
  input.value = draft.site === site.name ? draft.value : '';
  input.addEventListener('input', () => {
    draft = { site: site.name, value: input.value };
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return toggleEditing(site.name);
    if (e.key !== 'Enter' || !input.value.trim()) return;
    const add = input.value.split(',').filter((l) => l.trim());
    changeLabels(site, { add }, input.value);
  });
  line.append(input);
  if (labelError?.site === site.name) line.append(cell('label-error', labelError.text));
  return line;
}

function render() {
  const list = $('site-list');
  const typing = document.activeElement?.id === 'label-input';
  const onEditButton = document.activeElement?.classList?.contains('edit-labels')
    ? document.activeElement.closest('li')?.dataset.site
    : null;
  const typed = $('filter').value.trim();
  // An edit can filter its own row out (removing the selected label): close it.
  if (editing && !sites.some((s) => s.name === editing)) editing = null;
  renderLabelBar();
  renderPager();
  const total = `${listing.total} ${listing.total === 1 ? 'site' : 'sites'}`;
  const count = typed || selected.size ? `${listing.matching} of ${total}` : total;
  if (gallery) $('site-count').replaceChildren(count, cell('order', ', freshest first'));
  else $('site-count').textContent = count + ', freshest first';
  list.replaceChildren(
    ...sites.map((site) => {
      const li = document.createElement('li');
      li.className = 'site-row';
      li.dataset.site = site.name;

      const name = document.createElement('a');
      name.className = 'name';
      name.href = site.url;
      name.textContent = site.name;

      const files = cell('meta files', `${site.files} files`);
      const size = cell('meta size', humanBytes(site.bytes));
      const when = cell('meta', timeAgo(site.updatedAt));
      const by = cell('meta by', site.updatedBy ?? '');
      by.title = site.updatedBy ?? '';

      const copy = document.createElement('button');
      copy.className = 'copy';
      copy.textContent = 'url';
      wireCopy(copy, site.url);

      const actions = document.createElement('span');
      actions.className = 'actions';
      if (canEdit) {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = editing === site.name ? 'copy edit-labels on' : 'copy edit-labels';
        edit.textContent = 'labels';
        edit.title =
          editing === site.name ? 'stop editing labels' : `edit the labels of ${site.name}`;
        edit.addEventListener('click', () => toggleEditing(site.name));
        actions.append(edit);
      }
      actions.append(copy);

      li.append(name, files, size, when, by, actions);

      // Their own line under the name, and only on rows that have any.
      if (editing === site.name) {
        li.classList.add('editing');
        li.append(labelEditor(site));
      } else if (site.labels?.length || labelError?.site === site.name) {
        const labels = document.createElement('span');
        labels.className = 'labels';
        for (const label of site.labels ?? []) {
          const tag = labelButton(label, selected.has(label) ? 'label on' : 'label');
          tag.title = selected.has(label)
            ? `stop filtering by ${label}`
            : `only sites labelled ${label}`;
          labels.append(tag);
        }
        if (labelError?.site === site.name) {
          labels.append(cell('label-error', `${labelError.text} — open labels to retry`));
        }
        li.append(labels);
      }
      return li;
    }),
  );
  if (gallery) gallery.render(sites);
  else if (!sites.length && (typed || selected.size)) {
    const li = document.createElement('li');
    li.className = 'list-empty';
    const wanted = [typed && `“${typed}”`, ...[...selected].map((l) => `#${l}`)].filter(Boolean);
    li.textContent = `nothing matches ${wanted.join(' + ')}`;
    list.append(li);
  }
  // An explicit close or open wins over keeping whatever had focus before.
  const editButton = (name) =>
    list.querySelector(`[data-site="${CSS.escape(name)}"] .edit-labels`)?.focus();
  if (focusEditButton) editButton(focusEditButton);
  else if (focusLabelInput || typing) $('label-input')?.focus();
  else if (onEditButton) editButton(onEditButton);
  focusEditButton = null;
  focusLabelInput = false;
}

function renderPager() {
  const { page: current, pages, matching } = listing;
  $('pager').hidden = pages < 2;
  $('newer').disabled = current === 1;
  $('older').disabled = current === pages;
  const first = (current - 1) * PAGE_SIZE + 1;
  $('page-range').textContent = `${first}–${first + sites.length - 1} of ${matching}`;
}

function cell(className, text) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

let loading = null;
let reloadWanted = false;

/** One list fetch at a time; a call during one fetches again after it, so the newest list wins. */
function load() {
  if (loading) {
    reloadWanted = true;
    return loading;
  }
  loading = (async () => {
    do {
      reloadWanted = false;
      await loadOnce();
    } while (reloadWanted);
  })().finally(() => {
    loading = null;
  });
  return loading;
}

async function loadOnce() {
  // Fetch after queued label saves, and keep any that land while the fetch is out.
  await saving;
  savedDuringLoad = new Map();
  const query = listQuery();
  $('results').setAttribute('aria-busy', 'true');
  const res = await fetch(`/api/sites?${query}`).catch(() => null);
  const fresh = res?.ok ? await res.json() : null;
  const saved = savedDuringLoad;
  savedDuringLoad = null;
  if (reloadWanted) return; // the search moved on while this one was out
  $('results').removeAttribute('aria-busy');
  if (!fresh) {
    const section = $('sites-section');
    section.hidden = false;
    $('site-count').textContent =
      `couldn't load sites (${res?.status ?? 'offline'}) — try reloading`;
    if (listing.query === null) showFilter(false);
    return;
  }
  const anchor = query === listing.query ? gallery?.capture() : null;
  ({ sites } = fresh);
  listing = { ...fresh, query };
  anySite = sites[0] ?? anySite;
  if (page !== fresh.page) {
    page = fresh.page;
    listing.query = listQuery();
    saveFilters(true);
  }
  if (fresh.snapshots && fresh.total && typeof createGallery === 'function') {
    gallery ??= createGallery();
    gallery.watch();
  } else if (gallery) {
    gallery.disable();
    gallery = null;
    $('site-list').replaceChildren();
    $('label-filter').hidden = true;
    $('sites-section').hidden = true;
  }
  for (const s of sites) if (saved.has(s.name)) s.labels = saved.get(s.name);

  if (!fresh.total) {
    // The quickstart teaches deploying — pointless for signed-out visitors.
    if (await window.briskWhoami) {
      $('quickstart').hidden = false;
    } else {
      const section = $('sites-section');
      section.hidden = false;
      $('site-count').textContent = 'nothing deployed yet — sign in to ship the first site';
      showFilter(false);
    }
    return;
  }
  $('sites-section').hidden = false;
  $('quickstart').hidden = true;
  showFilter(Boolean(gallery) || fresh.total >= 9 || Boolean($('filter').value));
  render();
  gallery?.restore(anchor);
}

function showFilter(on) {
  $('filter').hidden = !on;
}

let typing;
$('filter').addEventListener('input', () => {
  page = 1;
  saveFilters(true);
  clearTimeout(typing);
  typing = setTimeout(async () => {
    await load();
    gallery?.filtered(undefined, true);
  }, 150);
});

/** Fetch a typed search without the typing delay. False when its results are not on screen. */
async function searchNow() {
  clearTimeout(typing);
  if (loading || listQuery() !== listing.query) {
    await load();
    gallery?.filtered(undefined, true);
  }
  return listQuery() === listing.query;
}

document.addEventListener('keydown', (e) => {
  if (gallery) return gallery.keydown(e);
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (e.key === '/' && !$('filter').hidden && !typing) {
    e.preventDefault();
    $('filter').focus();
  }
});

const sitesLoaded = load();

// ---- mentions & people (members only) --------------------------------------

/** The page as seen from inside its site: `/s/<name>/about` reads as `/about`. */
function sitePath(page, siteUrl) {
  const prefix = siteUrl ? new URL(siteUrl).pathname.replace(/\/$/, '') : '';
  const path = page || '/';
  return prefix && path.startsWith(`${prefix}/`) ? path.slice(prefix.length) : path;
}

/** Mirrors the widget's mentionHref: a `?brisk-comment=<id>` query (a hash
 *  route owns the hash), and a path-form site URL (`/s/<name>/`) may or may not
 *  already prefix the stored page. */
function mentionHref(m, siteUrl) {
  const base = new URL(siteUrl);
  const page = m.page || '/';
  const full = page.startsWith(base.pathname)
    ? page
    : `${base.pathname.replace(/\/$/, '')}/${page.replace(/^\//, '')}`;
  const h = full.indexOf('#');
  const path = h < 0 ? full : full.slice(0, h);
  const hash = h < 0 ? '' : full.slice(h);
  const link = `brisk-comment=${encodeURIComponent(m.threadId)}`;
  return `${base.origin}${path}${path.includes('?') ? '&' : '?'}${link}${hash}`;
}

const MENTIONS_SHOWN = 8;

async function loadMentions() {
  const manifest = await fetch('/api/plugins/comments')
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  if (!manifest?.actions?.mentions) return;
  const res = await fetch('/api/plugins/comments/actions/mentions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ args: {} }),
  });
  if (!res.ok) {
    console.warn(`[dashboard] mentions unavailable: ${res.status}`);
    return;
  }
  const { result } = await res.json();
  const mentions = Array.isArray(result) ? result : [];
  await sitesLoaded;
  const urls = new Map(sites.map((s) => [s.name, s.url]));
  const elsewhere = new Set(mentions.map((m) => m.site).filter((name) => !urls.has(name)));
  await Promise.all(
    [...elsewhere].map(async (name) => {
      const site = await fetch(`/api/sites/${encodeURIComponent(name)}`).catch(() => null);
      if (site?.ok) urls.set(name, (await site.json()).url);
    }),
  );

  const unread = mentions.filter((m) => m.unread).length;
  $('mentions-count').textContent = !mentions.length
    ? 'no mentions yet — write @name in a comment to tag a teammate'
    : unread
      ? `${unread} unread ${unread === 1 ? 'mention' : 'mentions'} of you`
      : 'mentions of you, all read';
  // Every unread mention shows, so each one a site's widget counts is here.
  const first = mentions.filter((m, i) => m.unread || i < MENTIONS_SHOWN);
  const rest = mentions.length - first.length;
  const row = (m) => {
    const li = document.createElement('li');
    li.className = `mention-row${m.unread ? ' unread' : ''}`;

    const dot = cell('dot', '');
    dot.setAttribute('aria-label', m.unread ? 'unread' : 'read');
    const url = urls.get(m.site);
    const where = document.createElement(url ? 'a' : 'span');
    where.className = 'name';
    if (url) where.href = mentionHref(m, url);
    where.textContent = `${m.site}${sitePath(m.page, url)}`;
    const who = cell('meta by', m.author || m.email);
    const text = cell('snippet', m.text);
    text.title = m.text;
    const when = cell('meta', timeAgo(m.createdAt));

    li.append(dot, where, who, text, when);
    return li;
  };
  $('mention-list').replaceChildren(...first.map(row));
  $('mention-list').hidden = !mentions.length;
  $('mentions-more').textContent = `show ${rest} more`;
  $('mentions-more').hidden = !rest;
  $('mentions-more').onclick = () => {
    $('mention-list').replaceChildren(...mentions.map(row));
    $('mentions-more').hidden = true;
  };
  $('mentions-section').hidden = false;
}

const PEOPLE_PAGE = 12;

/** A face for a person row: the sign-in picture, or initials when there is none. */
function face(u) {
  const span = cell('face', (u.name || u.email).trim().slice(0, 1).toUpperCase());
  if (/^https:\/\//.test(u.picture || '')) {
    const img = document.createElement('img');
    img.src = u.picture;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    span.append(img);
  }
  return span;
}

/** People, a page at a time from GET /api/users, searched on the server: the
 *  dashboard never holds the whole org. */
function loadPeople() {
  let q = '';
  let next = null;
  let asked = 0;
  const row = (u) => {
    const li = document.createElement('li');
    li.className = 'person-row';
    const email = cell('meta by', u.email);
    email.title = u.email;
    li.append(
      face(u),
      cell('name', u.name || u.email),
      email,
      cell('meta', `seen ${timeAgo(u.lastSeen)}`),
    );
    return li;
  };
  const page = async (more) => {
    const ask = ++asked;
    const params = new URLSearchParams({ limit: String(PEOPLE_PAGE) });
    if (q) params.set('q', q);
    if (more && next) params.set('cursor', next);
    const res = await fetch(`/api/users?${params}`);
    if (!res.ok) throw new Error(`/api/users: ${res.status}`);
    const body = await res.json();
    if (ask !== asked) return;
    const users = body.users || [];
    if (!more && !q && !users.length) return;
    next = body.next || null;
    if (more) $('people-list').append(...users.map(row));
    else $('people-list').replaceChildren(...users.map(row));
    $('people-count').textContent =
      !more && q && !users.length ? `no one matches "${q}"` : 'people';
    $('people-more').hidden = !next;
    $('people-section').hidden = false;
  };
  const warn = (err) => console.warn('[dashboard] people unavailable:', err);
  $('people-more').textContent = 'show more';
  $('people-more').addEventListener('click', () => page(true).catch(warn));
  let typing;
  $('people-filter').addEventListener('input', (e) => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      q = e.target.value.trim();
      page(false).catch(warn);
    }, 150);
  });
  return page(false);
}

window.briskWhoami.then((user) => {
  if (!user) return;
  loadMentions().catch((err) => console.warn('[dashboard] mentions unavailable:', err));
  loadPeople().catch((err) => console.warn('[dashboard] people unavailable:', err));
});
