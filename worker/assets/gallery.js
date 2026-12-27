function aspect(site) {
  const image = site.snapshot;
  return image?.width > 0 && image.height > 0 ? image.width / image.height : 1.6;
}

// A normal Waterfall until the chosen entry point, then a fresh row of
// columns. A clean edge is needed only where the reader enters the sheet.
function planSheet(items, width, size, anchor = 0, minimum = 0) {
  const small = width < 540;
  const gap = small ? [0, 9, 12, 16][size] : [0, 12, 18, 24][size];
  const between = small ? 14 : [0, 16, 22, 28][size];
  const caption = small ? 34 : 32;
  const ideal = [0, 182, 267, 417][size];
  const cols = small
    ? Math.min(4 - size, Math.max(1, Math.floor((width + gap) / 108)))
    : Math.max(2, Math.round((width + gap) / (ideal + gap)));
  const cell = (width + gap) / cols - gap;

  function pack(first, end, offset, boxes) {
    const tops = Array(cols).fill(offset);
    for (let i = first; i < end; i++) {
      // Tie nearly level columns so that Tab and visual order agree.
      const top = Math.min(...tops);
      const level = Math.max(...tops.filter((y) => y - top <= 18));
      tops.forEach((y, j) => {
        if (y <= level) tops[j] = level;
      });
      const col = tops.indexOf(level);
      const h = Math.round(cell / aspect(items[i])) + caption;
      if (boxes) boxes.push({ x: col * (cell + gap), y: level, w: cell, h });
      tops[col] = level + h + between;
    }
    return first === end ? offset : Math.max(...tops) - between;
  }

  // Near the end, include earlier neighbors until the last screen is full.
  // Otherwise the browser would clamp the scroll and reveal a clipped print.
  let start = anchor;
  while (start >= cols && pack(start, items.length, 0, null) < minimum) start--;
  if (start < cols) start = 0;
  const boxes = [];
  const seam = start ? pack(0, start, 0, boxes) + between : 0;
  const bottom = pack(start, items.length, seam, boxes);
  return { start, boxes, bottom, caption, cols };
}

// Arrows follow the nearest column across variable-width rows. Left and right
// keep the same chronology as Tab, regardless of the geometry.
function adjacent(boxes, index, dir) {
  const a = boxes[index];
  let winner = index,
    best = Infinity;
  for (const [j, b] of boxes.entries()) {
    const dy = (b.y - a.y) * dir;
    if (dy < 1) continue;
    const dx = Math.abs(a.x + a.w / 2 - b.x - b.w / 2);
    const overlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const score = dy + dx * 0.55 + (overlap < 0 ? Math.min(800, Math.abs(overlap) * 2 + a.h) : 0);
    if (score < best) {
      best = score;
      winner = j;
    }
  }
  return winner;
}

// Both panes contain one child per site, in the same filtered order.
// A view change never creates copies of the links or snapshots.
function createViewSwitch({ panes, tools, prepareGallery, signal }) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const canPlay =
    typeof Element.prototype.animate === 'function' &&
    typeof Animation !== 'undefined' &&
    typeof Animation.prototype.reverse === 'function' &&
    'inert' in HTMLElement.prototype;

  const duration = 440;
  let positions, running;

  function show(view) {
    for (const [name, pane] of Object.entries(panes)) {
      pane.toggleAttribute('inert', name !== view);
      pane.setAttribute('aria-hidden', name !== view);
    }
  }

  function unpin(pane) {
    pane.classList.remove('leaving');
    pane.style.top = pane.style.left = pane.style.width = '';
  }

  function settle() {
    if (!running) return;
    const { effects, from } = running;
    running = null;
    for (const effect of effects) effect.cancel();
    unpin(panes[from]);
    panes.gallery.parentElement.classList.remove('switching');
  }

  function reset() {
    settle();
    positions = null;
  }

  // The exiting pane stays at its measured viewport position even when
  // switching to a shorter document would force the browser to scroll.
  function place(from, to, y) {
    const outgoing = panes[from];
    const { top, left, width } = outgoing.getBoundingClientRect();
    unpin(panes[to]);
    Object.assign(outgoing.style, { top: top + 'px', left: left + 'px', width: width + 'px' });
    outgoing.classList.add('leaving');
    show(to);
    window.scrollTo(0, y);
    return window.scrollY;
  }

  // Both layouts have monotonically increasing top edges. Only measure the
  // visible band plus one possible tall print per column above that band.
  function visible(name, edge) {
    const nodes = panes[name].firstElementChild.children;
    const items = new Map();
    let lo = 0,
      hi = nodes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (nodes[mid].getBoundingClientRect().top < edge) lo = mid + 1;
      else hi = mid;
    }
    // Bottom edges are unordered in a waterfall. Walk back to the most
    // recent print in every column, even for unusually tall OG images.
    const seen = new Set();
    const columns = name === 'list' ? 1 : Number(panes.gallery.firstElementChild.dataset.columns);
    for (let i = lo - 1; i >= 0 && seen.size < columns; i--) {
      const node = nodes[i],
        box = node.getBoundingClientRect();
      seen.add(box.left);
      if (box.bottom > edge) items.set(i, { node, box });
    }
    for (let i = lo; i < nodes.length; i++) {
      const node = nodes[i],
        box = node.getBoundingClientRect();
      if (box.top >= innerHeight) break;
      items.set(i, { node, box });
    }
    return items;
  }

  function destination(from, to, source, edge) {
    const y = window.scrollY;
    if (positions && Math.abs(y - positions[from]) < 1) return positions[to];
    const base = panes[from].getBoundingClientRect().top;
    if (base >= edge || !source.size) {
      if (to === 'gallery' && source.size) prepareGallery(0);
      return y;
    }

    let anchor;
    for (const [index, { node, box }] of source) {
      // A clipped row can still have its entire name in view.
      const top =
        from === 'list' && box.top < edge
          ? node.querySelector('.name').getBoundingClientRect().top
          : box.top;
      if (top >= edge && top < innerHeight - 32) {
        anchor = index;
        break;
      }
    }
    if (anchor == null) anchor = source.keys().next().value;
    const pinned = y + base - edge;
    if (to === 'gallery') {
      // A Waterfall has no global row boundaries. Start a level band at
      // this site instead of letting longer neighbors hang into the viewport.
      const seam = prepareGallery(anchor);
      return pinned + Math.max(0, seam - 8);
    }
    const row = panes.list.firstElementChild.children[anchor];
    const offset = Math.max(0, source.get(anchor).box.top - edge);
    return pinned + Math.max(0, row.getBoundingClientRect().top - base - offset);
  }

  // Each miniature starts inside its own row. A common curve preserves
  // the vertical order within a column.
  function origin(row, print, sheet) {
    const column = (print.left + print.width / 2 - sheet.left) / sheet.width;
    const scale = Math.min(
      0.48,
      (row.height * 0.8) / print.height,
      (row.width * 0.8) / print.width,
    );
    const inset = (print.width * scale) / 2;
    const x = row.left + Math.max(inset, Math.min(row.width - inset, column * row.width));
    const y = row.top + row.height / 2;
    const dx = x - (print.left + print.width / 2);
    const dy = y - (print.top + print.height / 2);
    return `translate(${dx}px,${dy}px) scale(${scale})`;
  }

  function play(rows, prints, from) {
    const sheet = panes.gallery.getBoundingClientRect();
    const timing = { duration, fill: 'both', direction: from === 'list' ? 'normal' : 'reverse' };
    const add = (node, frames) => running.effects.push(node.animate(frames, timing));
    const rest = 'translate(0px,0px) scale(1)';
    for (const [index, { node, box }] of prints) {
      const row = rows.get(index);
      if (!row) {
        // No source on screen. Reveal in place after the matched sites move.
        add(node, [
          { opacity: 0 },
          { opacity: 0, offset: 0.61, easing: 'ease-out' },
          { opacity: 1 },
        ]);
        continue;
      }
      const start = origin(row.box, box, sheet);
      add(node, [
        { offset: 0, transform: start, opacity: 0 },
        { offset: 0.12, transform: start, opacity: 0.9, easing: 'cubic-bezier(.38,.02,.25,1)' },
        { offset: 0.94, transform: rest, opacity: 1 },
        { offset: 1, transform: rest, opacity: 1 },
      ]);
    }
    for (const { node } of rows.values()) {
      add(node, [
        { opacity: 1, easing: 'ease-in-out' },
        { opacity: 0, offset: 0.25 },
        { opacity: 0 },
      ]);
    }
  }

  function change(from, to, animate) {
    const motion = animate && canPlay && !reduce.matches;
    if (running && motion && Math.abs(window.scrollY - positions[from]) < 1) {
      // Move the same two surfaces between fixed and document flow. Reversing
      // reuses the original endpoints, including the scroll offset of each.
      const { effects } = running;
      positions[to] = place(from, to, positions[to]);
      running.from = from;
      const first = effects[0];
      if (
        (first.currentTime === 0 && first.playbackRate > 0) ||
        (first.currentTime === duration && first.playbackRate < 0)
      ) {
        settle();
      } else {
        for (const effect of effects) effect.reverse();
      }
      return;
    }
    settle();
    if (!panes[from].firstElementChild.childElementCount) {
      show(to);
      return;
    }
    const y = window.scrollY;
    const edge = Math.max(0, tools.getBoundingClientRect().bottom);
    const source = visible(from, edge);
    const target = destination(from, to, source, edge);
    running = { from, effects: [] };
    const actual = place(from, to, target);
    positions = { [from]: y, [to]: actual };
    if (!motion) {
      settle();
      return;
    }
    panes.gallery.parentElement.classList.add('switching');
    const incoming = visible(to, tools.getBoundingClientRect().bottom);
    if (from === 'list') play(source, incoming, from);
    else play(incoming, source, from);
    const batch = running,
      first = batch.effects[0];
    if (!first) return settle();
    first.onfinish = () => {
      if (running === batch && first.playState === 'finished') settle();
    };
  }

  window.addEventListener(
    'scroll',
    () => {
      if (!positions) return;
      const current = panes.list.hasAttribute('inert') ? 'gallery' : 'list';
      if (Math.abs(window.scrollY - positions[current]) >= 1) reset();
    },
    { passive: true, signal },
  );
  reduce.addEventListener?.('change', settle, { signal });
  return { change, reset, show, settle };
}

function createGallery() {
  const controller = new AbortController();
  const { signal } = controller;
  const tools = $('site-tools'),
    filter = $('filter'),
    sheet = $('prints');
  const panes = { list: $('list-pane'), gallery: $('gallery-pane') };
  const dialog = $('site-dialog'),
    root = document.documentElement;
  const views = createViewSwitch({ panes, tools, prepareGallery, signal });
  const links = () => panes[mode].querySelectorAll('.site-row > a, .print > a');
  const tagRow = $('label-filter');
  const placeholder = filter.placeholder;
  let mode,
    visible = [],
    boxes = [],
    breakAt = 0,
    preview;
  let size = Number($('size').value);

  function readURL() {
    dialog.close();
    const view = new URLSearchParams(location.search).get('view');
    mode = view === 'gallery' ? 'gallery' : 'list';
  }

  function syncSwitch() {
    root.dataset.view = mode;
    for (const v of Object.keys(panes)) $(v).setAttribute('aria-pressed', mode === v);
    const inactive = mode === 'list' || !visible.length;
    $('density').toggleAttribute('inert', inactive);
    $('size').disabled = inactive;
  }

  for (const v of Object.keys(panes))
    $(v).onclick = (event) => {
      if (mode === v) return;
      const from = mode;
      mode = v;
      $(v).focus({ preventScroll: true });
      if (mode === 'gallery') mount();
      const animate = !(event.isTrusted && event.detail === 0);
      tools.classList.toggle('ready', animate);
      views.change(from, mode, animate);
      syncSwitch();
      saveFilters();
    };

  // Lays the sheet out behind the list, so its pictures load before the click.
  $('gallery').onpointerenter = () => mount();

  // Pictures load a screen before they scroll into view. The browser's own
  // lazy loading reaches much further and fetches most of a page at once.
  const near = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        near.unobserve(target);
        target.src = target.dataset.src;
      }
    },
    { rootMargin: '100% 0px' },
  );

  function frame(site, eager) {
    const node = cell('frame', '');
    const image = site.snapshot;
    const missing = () => $('missing').content.cloneNode(true);
    if (image) {
      const img = document.createElement('img');
      img.alt = '';
      img.width = image.width;
      img.height = image.height;
      img.decoding = 'async';
      img.onerror = () => img.replaceWith(missing());
      if (eager) img.src = image.url;
      else {
        img.dataset.src = image.url;
        near.observe(img);
      }
      node.append(img);
    } else node.append(missing());
    if (pending(site)) {
      const status = cell('refresh', 'refreshing snapshot');
      status.setAttribute('role', 'status');
      node.append(status);
      node.classList.add('pending');
      node.dataset.until = deadline(site);
    }
    return node;
  }

  function print(site, i) {
    const node = $('print').content.firstElementChild.cloneNode(true);
    const link = node.firstElementChild;
    link.href = site.url;
    link.title = ['Open ' + site.name, site.updatedBy, timeAgo(site.updatedAt)]
      .filter(Boolean)
      .join(' · ');
    link.querySelector('.name').textContent = site.name;
    const time = link.querySelector('time');
    time.dateTime = site.updatedAt;
    time.title = new Date(site.updatedAt).toLocaleString();
    time.textContent = timeAgo(site.updatedAt);
    link.append(frame(site, i < 5));
    const expand = node.lastElementChild;
    expand.setAttribute('aria-label', 'Enlarge ' + site.name);
    expand.onclick = () => zoom(i);
    return node;
  }

  function mount(layout = true) {
    if (!sheet.childElementCount && visible.length) {
      sheet.replaceChildren(...visible.map(print));
      if (layout) arrange();
    }
    checkSnapshots();
  }

  function prepareGallery(index) {
    if (index !== breakAt) {
      breakAt = index;
      arrange();
    }
    return boxes[breakAt]?.y || 0;
  }

  function arrange() {
    if (!sheet.childElementCount || !sheet.clientWidth) return;
    const minimum = innerHeight - tools.offsetHeight - 48;
    const plan = planSheet(visible, sheet.clientWidth, size, breakAt, minimum);
    breakAt = plan.start;
    boxes = plan.boxes;
    sheet.dataset.size = size;
    sheet.dataset.columns = plan.cols;
    sheet.style.height = plan.bottom + 'px';
    sheet.style.setProperty('--cap', plan.caption + 'px');
    boxes.forEach(({ x, y, w, h }, i) => {
      Object.assign(sheet.children[i].style, {
        left: x + 'px',
        top: y + 'px',
        width: w + 'px',
        height: h + 'px',
      });
    });
  }

  function capture() {
    if (!window.scrollY) return;
    views.settle();
    const edge = tools.getBoundingClientRect().bottom;
    for (const [i, link] of links().entries()) {
      const b = link.getBoundingClientRect();
      if (b.top >= innerHeight) break;
      if (b.bottom > edge + 8) return { name: visible[i].name, y: b.top };
    }
  }

  function restore(anchor) {
    if (!anchor) return;
    const link = links()[visible.findIndex((s) => s.name === anchor.name)];
    if (link) window.scrollBy(0, link.getBoundingClientRect().top - anchor.y);
  }

  $('size').oninput = () => {
    views.reset();
    const anchor = capture();
    size = Number($('size').value);
    arrange();
    restore(anchor);
  };

  function monitor() {
    const focused = document.activeElement;
    const toggle = $('view-switch');
    const small = matchMedia('(max-width:780px)').matches;
    if (small && filter.nextElementSibling === toggle) toggle.after(filter);
    if (!small && toggle.nextElementSibling === filter) toggle.before(filter);
    if (focused === filter && document.activeElement !== filter)
      filter.focus({ preventScroll: true });
    const first = tagRow.firstElementChild;
    for (const tag of tagRow.children) {
      tag.inert = tag.offsetTop !== first.offsetTop || tag.offsetWidth > tagRow.clientWidth;
    }
    root.style.setProperty('--tools', tools.offsetHeight + 'px');
    views.reset();
    arrange();
  }

  function render(items) {
    views.reset();
    visible = items;
    breakAt = 0;
    near.disconnect();
    sheet.replaceChildren();
    sheet.style.height = '';
    $('no-results').hidden = !!items.length;
    $('all-labels').hidden = tagRow.hidden;
    $('all-labels').textContent =
      'all labels' + (selected.size ? ' (' + selected.size + ')' : '') + ' ↓';
    syncSwitch();
    views.show(mode);
    if (mode === 'gallery') mount(false);
    monitor();
  }

  // A failed capture stays stale. Check the whole batch against deploy time,
  // and expire the message even when the network never responds.
  const deadline = (site) => Date.parse(site.updatedAt) + 35000;
  const pending = (site) =>
    site.snapshotStale && Date.now() < deadline(site) && waiting.includes(site);
  let retry, expiry, waiting, polling;

  function watch() {
    clearTimeout(retry);
    retry = null;
    clearTimeout(expiry);
    polling?.abort();
    polling = null;
    const now = Date.now();
    waiting = sites.filter(
      (site) => site.snapshotStale && Date.parse(site.updatedAt) <= now && deadline(site) > now,
    );
  }

  function expire() {
    clearTimeout(expiry);
    const now = Date.now();
    for (const status of document.querySelectorAll('.frame.pending')) {
      if (now < Number(status.dataset.until)) continue;
      status.classList.remove('pending');
      status.querySelector('.refresh')?.remove();
    }
    const next = Math.min(...waiting.map(deadline).filter((end) => end > now));
    if (isFinite(next)) expiry = setTimeout(expire, Math.max(1, next - Date.now()));
  }

  function checkSnapshots() {
    if (!waiting.length || polling || retry) return;
    expire();
    const left = Math.max(...waiting.map(deadline)) - Date.now();
    retry = setTimeout(refresh, Math.max(0, Math.min(12000, left)));
  }

  async function refresh() {
    retry = null;
    const batch = waiting,
      started = Date.now();
    const request = (polling = new AbortController());
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const res = await fetch('/api/sites?' + listing.query, {
        signal: request.signal,
        cache: 'no-cache',
      });
      if (!res.ok) return;
      const fresh = await res.json();
      if (batch !== waiting) return;
      const byName = new Map(fresh.sites.map((site) => [site.name, site]));
      let anchor,
        resized = false;
      for (const site of batch) {
        const next = byName.get(site.name);
        if (!next?.snapshot || next.snapshotStale || next.updatedAt !== site.updatedAt) continue;
        const index = visible.indexOf(site);
        const node = sheet.children[index];
        if (node && aspect(site) !== aspect(next) && !resized) {
          views.reset();
          if (mode === 'gallery') anchor = capture();
          resized = true;
        }
        site.snapshot = next.snapshot;
        site.snapshotStale = false;
        node?.querySelector('.frame').replaceWith(frame(site, false));
        if (isZoom() && index === preview) showImage(site);
      }
      if (resized) {
        arrange();
        restore(anchor);
      }
    } catch {
      // A later check can still succeed within the same window.
    } finally {
      clearTimeout(timeout);
      if (batch === waiting) {
        polling = null;
        waiting = batch.filter((site) => site.snapshotStale && deadline(site) > started);
        expire();
        checkSnapshots();
      }
    }
  }

  function present(kind, title) {
    views.settle();
    dialog.className = kind;
    $('dialog-title').textContent = title;
    if (!dialog.open) dialog.showModal();
  }

  const isZoom = () => dialog.open && dialog.className === 'zoom';
  function showImage(site) {
    const ratio = aspect(site);
    dialog.dataset.shape = ratio < 1.3 ? 'page' : ratio > 2 ? 'wide' : 'default';
    dialog.style.setProperty('--ratio', ratio);
    $('hero-image').replaceChildren(frame(site, true));
  }

  function zoom(index) {
    preview = index;
    const site = visible[index];
    const place = (listing.page - 1) * PAGE_SIZE + index + 1;
    $('serial').textContent = String(place).padStart(2, '0') + ' / ' + listing.matching;
    $('hero-image').href = $('detail-name').href = site.url;
    $('hero-image').setAttribute('aria-label', 'Open ' + site.name);
    $('detail-name').textContent = site.name + ' ↗';
    $('detail-copy').textContent = 'url';
    $('detail-copy').classList.remove('done');
    $('detail-copy').dataset.copy = site.url;
    $('detail-copy').setAttribute('aria-label', 'Copy URL for ' + site.name);
    const facts = dialog.querySelector('.facts');
    facts.replaceChildren(timeAgo(site.updatedAt));
    if (site.updatedBy) facts.append(cell('', 'by @' + site.updatedBy));
    facts.append(
      cell(
        'volume',
        site.files + (site.files === 1 ? ' file' : ' files') + ' · ' + humanBytes(site.bytes),
      ),
    );
    $('detail-labels').replaceChildren(
      ...(site.labels ?? []).map((l) => labelButton(l, selected.has(l) ? 'label on' : 'label')),
    );
    showImage(site);
    present('zoom', site.name);
    dialog.scrollTop = $('hero-image').scrollTop = 0;
    checkSnapshots();
  }

  // Past either end of the page, the next page opens at its near end.
  let turning = false;
  async function step(n) {
    if (turning) return;
    if (listing.pages > 1 && !visible[preview + n]) {
      turning = true;
      await turnTo(((listing.page - 1 + n + listing.pages) % listing.pages) + 1);
      turning = false;
      if (isZoom() && visible.length) zoom(n > 0 ? 0 : visible.length - 1);
      return;
    }
    zoom((preview + n + visible.length) % visible.length);
  }

  function allLabels() {
    renderLabelBar($('cloud'));
    const count = listing.matching;
    $('apply').textContent = 'show ' + count + (count === 1 ? ' site' : ' sites');
    present('labels', 'Filter by label');
  }

  function filtered(label, typed) {
    const picker = dialog.open && dialog.className === 'labels';
    if (picker) allLabels();
    else dialog.close();
    const top = tools.getBoundingClientRect().top;
    if (top <= 0) window.scrollBy(0, $('results').getBoundingClientRect().top - tools.offsetHeight);
    if (typed || (!label && document.activeElement === filter)) return;
    const bar = picker ? $('cloud') : tagRow;
    const target = [...bar.children].find((button) => button.dataset.label === label);
    const fallback = picker ? $('apply') : $('all-labels').hidden ? filter : $('all-labels');
    (target && !target.inert && target.offsetWidth ? target : fallback).focus({
      preventScroll: true,
    });
  }

  $('no-results').querySelector('button').onclick = dialog.querySelector('.finish button').onclick =
    () => {
      filter.value = '';
      setSelected(new Set());
    };
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('all-labels').onclick = allLabels;
  $('apply').onclick = $('close').onclick = () => dialog.close();
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    )
      dialog.close();
  };
  dialog.onclose = () => {
    if (dialog.className === 'zoom' && document.activeElement === document.body) {
      links()[preview]?.focus({ preventScroll: true });
    }
  };

  function keydown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || !$('drop-overlay').hidden) return;
    const key = e.key;
    if (dialog.open) {
      if (!isZoom()) return;
      const image = $('hero-image');
      if (
        image.scrollHeight > image.clientHeight &&
        ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(key)
      ) {
        e.preventDefault();
        image.scrollTop +=
          (key.endsWith('Up') ? -1 : 1) * (key.startsWith('Page') ? image.clientHeight * 0.85 : 60);
      }
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        e.preventDefault();
        step(key === 'ArrowLeft' ? -1 : 1);
      }
      return;
    }
    if (e.target === filter) {
      if (key === 'Escape') {
        e.preventDefault();
        if (!filter.value) return filter.blur();
        filter.value = '';
        filter.dispatchEvent(new Event('input'));
      }
      if (key === 'ArrowDown' || key === 'Enter') {
        e.preventDefault();
        searchNow().then((shown) => {
          if (shown && document.activeElement === filter) links()[0]?.focus();
        });
      }
      return;
    }
    if (!e.target.matches || e.target.matches('input,select,textarea')) return;
    if (key === '?') {
      e.preventDefault();
      return present('info', 'Keyboard shortcuts');
    }
    if (key === '/' && !filter.hidden) {
      e.preventDefault();
      filter.focus();
      filter.select();
      return;
    }
    if (!visible.length) return;
    if (key === 'ArrowDown' && e.target.closest('#view-switch')) {
      e.preventDefault();
      views.settle();
      const edge = tools.getBoundingClientRect().bottom;
      const sites = links();
      let partial;
      for (const link of sites) {
        const b = link.getBoundingClientRect();
        if (b.top >= innerHeight - 32) break;
        if (b.top >= edge - 1) return link.focus({ preventScroll: true });
        if (!partial && b.bottom > edge) partial = link;
      }
      (partial || sites[0])?.focus();
      return;
    }
    const active = e.target.matches('.site-row > a, .print > a');
    if (!active && e.target !== document.body) return;
    if (![' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return;
    e.preventDefault();
    const sites = links();
    const index = active ? [...sites].indexOf(e.target) : 0;
    if (key === ' ') return zoom(index);
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const dir = key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1;
    let dest = active ? Math.min(visible.length - 1, Math.max(0, index + dir)) : 0;
    if (active && vertical && mode === 'gallery') dest = adjacent(boxes, index, dir);
    views.settle();
    sites[dest].focus({ preventScroll: true });
    sites[dest].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const dark = matchMedia('(prefers-color-scheme:dark)');
  let theme;
  try {
    theme = localStorage.getItem('brisk-gallery-theme');
  } catch {}
  function applyTheme() {
    root.dataset.theme = theme || (dark.matches ? 'dark' : 'light');
    $('theme').title = 'Switch to ' + (root.dataset.theme === 'dark' ? 'light' : 'dark') + ' theme';
    $('theme').setAttribute('aria-label', $('theme').title);
  }
  $('theme').onclick = () => {
    theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    try {
      localStorage.setItem('brisk-gallery-theme', theme);
    } catch {}
  };
  const observer = window.ResizeObserver && new ResizeObserver(monitor);
  const controls = ['theme', 'density', 'view-switch', 'gallery-pane'];
  function disable() {
    controller.abort();
    observer?.disconnect();
    near.disconnect();
    views.reset();
    views.show('list');
    dialog.close();
    waiting = [];
    polling?.abort();
    clearTimeout(retry);
    retry = null;
    clearTimeout(expiry);
    sheet.replaceChildren();
    delete root.dataset.view;
    delete root.dataset.theme;
    root.style.removeProperty('--tools');
    filter.placeholder = placeholder;
    filter.removeAttribute('aria-label');
    for (const id of [...controls, 'all-labels', 'no-results']) $(id).hidden = true;
  }

  readURL();
  applyTheme();
  for (const id of controls) $(id).hidden = false;
  filter.placeholder = 'name, deployer or label… ( / )';
  filter.setAttribute('aria-label', 'Filter by name, deployer or label');
  dark.addEventListener?.('change', applyTheme, { signal });
  window.addEventListener('resize', monitor, { signal });
  window.addEventListener(
    'dragenter',
    (e) => {
      if (canEdit && e.dataTransfer?.types.includes('Files')) dialog.close();
    },
    { signal },
  );
  observer?.observe(tools);
  return {
    get view() {
      return mode;
    },
    render,
    readURL,
    filtered,
    keydown,
    capture,
    restore,
    watch,
    disable,
  };
}
