# Changelog

All notable changes to Brisk are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Tagged
releases are published to
[GitHub Releases](https://github.com/tomperi/brisk/releases).

## [Unreleased]

### Added

- **Hosting** — with `SNAPSHOTS=on`, each deploy is followed by a picture of the
  site, and `GET /api/sites` reports it as `snapshot`. A site with its own
  `og:image` is shown by that instead. Off by default.
  `POST /api/sites/<name>/snapshot` takes a new one. Apply migration 0007 before
  turning it on. The self-hosted Node build takes its pictures with a headless
  Chrome that you run beside it, named by `SNAPSHOT_BROWSER`.
- **Dashboard** — with snapshots on, switch between the list and a gallery of
  site pictures. Filter either view, share its address and press Space on a site
  to enlarge its picture. New pictures appear without a page reload.
- **Dashboard** — sites come 100 to a page, and the search and the label counts
  cover every site, not only the page on screen. The address keeps the search and
  the page. `GET /api/sites` takes `limit`, `page`, `q` and `labels`; without
  `limit` it still lists every site.
- **CLI** — `brisk list <search>` finds sites by name, deployer or label, and
  `--labels a,b` keeps those with all of the labels. `brisk list` now prints 100
  sites and how to get the next page (`--page`, `--limit`); `--json` for scripts.
- **Changelog** — the `/changelog` page shows pictures. An entry adds one as
  an indented markdown image under its bullet, stored in
  `worker/assets/changelog/`, and every release since 0.4.0 has them.

### Changed

- **Docker image** — runs Node 26 LTS instead of Node 24. CI and releases move
  from Node 22 to 26 too. The CLI and `create-brisk` still run on Node 20.12.

## [0.4.8] - 2026-12-09

### Added

- **Comments** — emoji in comments. Type `:` and two letters in any comment
  field for a picker that matches names and keywords, Slack-style (`:ny` finds
  🗽, `:ship` 🚀, `:yes` ✅ and 👍); a typed `:name:` turns into its emoji. A
  smile button by the field opens a searchable emoji grid.

  ![Typing :sp in a comment lists the emoji that match: sparkles, speech balloon, rocket, unicorn, seedling](worker/assets/changelog/0.4.8-emoji-autocomplete.png)

- **Comments** — `brisk plugin comments mentions <site>` (or `--site`) lists
  only that site's mentions, and the `mentions` action's `notSite` argument
  every site but one, each under its own 200-row cap. Without either, every
  site. `--site` now fills the site argument of any `brisk plugin` action,
  and an action without one refuses it.

### Changed

- **Comments** — the widget's Mentions tab, its count, the toolbar @ button and
  the bubble's `@n` badge now cover only the site you are on. Mentions on
  other sites get one line at the end of the tab ("3 unread mentions on other
  sites") that opens the dashboard's mentions list.

  ![The Mentions tab lists the two mentions on this site and ends with "3 unread mentions on other sites"](worker/assets/changelog/0.4.8-mentions-tab.png)

- **Dashboard** — the mentions list shows every unread mention, not only the 8
  newest, then the newest read ones up to 8; **show N more** lists the rest.
- **Comments** — reactions take any single emoji, not only the eight of the
  quick row; its new **+** opens the emoji grid. `brisk plugin comments react`
  accepts any one emoji too, and still refuses text and several emoji.

  ![The emoji grid, with a search field, opened from the + of a comment's reactions](worker/assets/changelog/0.4.8-emoji-grid.png)

## [0.4.7] - 2026-12-08

### Added

- **Relabel without a deploy** — `brisk labels set <site> a,b` (`""` clears),
  `brisk labels add <site> a,b` and `brisk labels remove <site> a`, backed by
  `PUT /api/sites/:name/labels` (replace) and `PATCH` with `add` and `remove`
  lists (applied in one step, so concurrent edits don't drop each other). On
  the dashboard, members get a **labels** button on each row: remove
  a label with its ×, or type one (existing labels are offered first).
  Relabeling leaves the site's `updatedAt` alone. A `brisk.json` with
  `"labels"` still sets its own on the next deploy.

  ![The labels editor on a dashboard row: #launch and #marketing with a × to remove each, and a field to type a new label](worker/assets/changelog/0.4.7-relabel.png)

### Security

- **Dependencies** — `hono` 4.13.24, `@hono/node-server` 2.1.11 and `ws` 8.23.1
  for their published advisories (middleware bypasses, a backslash path bypass
  behind a reverse proxy, a crash on a reset WebSocket upgrade, and a memory
  DoS through pong replies), and `undici` 7.30.5 through the override.

## [0.4.6] - 2026-12-08

### Removed

- **Comments** — the notice for comment drafts saved before 0.4.5 is gone.
  Drafts that a browser still holds stay in its local storage and are no
  longer shown.

### Fixed

- **Video and audio** — a video or audio file on a site can be seeked. Site
  files and uploads answer a `Range` request with the bytes it asked for; the
  whole file used to come back, which left the player's scrubber nowhere to
  jump to.

  ![A product tour video on a site, paused at 0:31 of 0:48 after a jump along the scrubber](worker/assets/changelog/0.4.6-video-seek.png)

- **Reloads** — reloading a site no longer downloads files the browser
  already has. A file that hasn't changed since the last visit is answered with
  a `304` and no body, where every reload used to send it again in full. That
  includes the page itself for signed-in viewers, whose pages carry the plugin
  widgets.

  ![curl gets a 206 with only the asked-for bytes of a video, then a 304 with an empty body for a file it already has](worker/assets/changelog/0.4.6-range-and-304.png)

## [0.4.5] - 2026-11-29

### Changed

- **Comments** — a comment posts when you submit it. There is no local draft
  and no Publish step, so an agent you tag sees the comment at once. Drafts
  saved by an older version show as one notice in the panel, to publish or
  discard.

  ![A new comment on a table cell, with Cancel and Comment: Comment posts it at once](worker/assets/changelog/0.4.5-post-comment.png)

### Fixed

- **Comments** — comments update live on every site, not only on sites that
  load `/brisk.js`. A reply, an agent's included, used to show only after a
  reload there.

## [0.4.4] - 2026-11-29

### Added

- **Update notice** — the CLI prints a note (on stderr, once per run) when the
  instance runs a newer Brisk than the CLI, with the command to update: new
  features such as labels need a CLI as new as the instance. Every `/api/*`
  response carries the instance's version in `x-brisk-version`, and
  `brisk --version` prints the CLI's.
- **Labels** — tag a site with up to five free-form labels, from `"labels"` in
  `brisk.json` or `brisk deploy --labels a,b` (which also works for a
  single-file deploy and overrides `brisk.json`). Labels are normalized to
  lowercase slugs, so `Launch Kit` and `launch_kit` are both `launch-kit`; the
  CLI refuses a bad one before uploading and the server answers 400. A deploy
  that sends no labels — including a dashboard drop with no `brisk.json` —
  keeps the site's current ones, and `--labels ""` clears them.
- **Dashboard** — each site row shows its labels, and a bar above the list
  shows every label with how many of the listed sites carry it. Click labels to
  show only the sites that have all of them, and the counts follow; the
  selection is in the URL (`/?labels=marketing,dashboard`) so you can share it,
  and each one is a chip you click to remove. Dropping a folder reads labels
  from its `brisk.json`.

  ![The site list filtered to #marketing: 3 of 11 sites, with the other labels and their counts beside the selected chip](worker/assets/changelog/0.4.4-label-filter.png)

- **`brisk labels`** lists every label in use with its site count, most used
  first (`--json` for agents), from the new `GET /api/labels`. `brisk list`
  shows each site's labels, and the Brisk skill picks labels for new sites,
  reusing the ones the instance already has.
- **Label suggestions** — `brisk labels suggest "<what the site is>"`
  (`GET /api/labels/suggested`) names the existing labels that fit a site, or
  says none does. Jev answers it, on instances that set the new optional
  `TYPESAFE_API_KEY`; without the key the route answers 501.
- **Whole-page comments** — the comments panel has an **On this page** button
  for a comment about the page itself, with no element to pick.
- **People** — Brisk keeps a list of everyone who has signed in, with their
  sign-in picture. `GET /api/users?q=&cursor=&limit=` and
  `brisk.users({ q, cursor, limit })` return it a page at a time (20 by
  default, up to 100), searched on the server: an exact email or handle first,
  then a prefix of the email, the name or a word in it, then the letters in
  order (fuzzy). The dashboard lists and searches it, and it feeds the comment
  `@` picker. Avatars in comments show the picture; agent posts show the
  agent's logo.
- **Comments** — tag a teammate with `@name` in a comment or reply. Tagged
  people see it in a Mentions list on the dashboard and as a badge in the
  widget; `brisk plugin comments mentions` lists them in the terminal.

  ![Typing @ in a new comment opens a picker with Any agent and every teammate, with initials and email](worker/assets/changelog/0.4.4-mention-picker.png)

- **Comments** — tag a coding agent (`@claude`, `@codex`, `@opencode`,
  `@gemini`, `@cursor`, `@copilot`) and a session of it running the Brisk
  skill follows that thread: it answers every new message, edits and
  redeploys the site when asked, and posts as that agent on behalf of whoever
  runs it. `@agent` goes to whichever listening session claims it first. The
  widget shows which agents are listening. The new
  `brisk plugin comments listen <site> <agent> [wait]` verb is the loop's one call.

  ![Sam Ortiz asks @claude about a number on the page, and Claude answers in the thread as "Claude via Sam Ortiz"](worker/assets/changelog/0.4.4-agent-reply.png)

### Changed

- **Dashboard** — a dropped folder's `brisk.json` is no longer uploaded as part
  of the site, matching `brisk deploy`.

### Fixed

- **Comments on hash-routed sites** — a `#/…` or `#!/…` route is now part of a
  comment's page, so each route shows only its own comments, and "All pages"
  groups them by route. Before, every route showed every comment, pinned to
  whatever element its selector found there. A plain `#section` link still
  counts as the same page. New comments also store the route they were made on
  (`route`, a new optional arg of `brisk plugin comments create`), so one
  made where the URL has no route stays there too, and one made on `/pricing`
  no longer shows on `/pricing?tab=2`. Comments saved before this still show
  on every query and route of their path.
- **Comments on another page** — clicking one now also opens it after a route
  change that keeps the page loaded, not only after a full reload.
- **Corner pins** — whole-page pins, and pins whose element is gone, stack down
  from the top-left corner instead of covering each other; a pin whose element
  is gone says so in its tooltip.

## [0.4.3] - 2026-11-14

### Added

- **`brisk db`** — read and write a site's `brisk.db` from a terminal or a job:
  `get`, `list`, `put` (create or replace a doc under your own id, JSON from
  `--file` or stdin) and `delete`. `put --jsonl <file>` writes many rows in one
  run, one `{"id":…,"doc":{…}}` per line; lines with the same id land in file
  order. `--json` prints machine-readable results; a batch reports each row,
  keeps going when one fails, and exits non-zero if any did. Each request times
  out after `--timeout` seconds (default 30). The site comes from `--site`,
  `brisk.json`, or the folder.

  ![brisk db put stores a task read from stdin, then brisk db list shows the site's three tasks](worker/assets/changelog/0.4.3-brisk-db.png)

- **`brisk.db` `set(id, fields)`** and **`PUT /api/db/:collection/:id`** —
  create a doc under an id you choose, or replace all of its fields when it
  exists (`createdAt` stays, `updatedAt` moves). The response is 201 for a new
  doc and 200 for a replaced one, and subscribers get `create` or `update` to
  match. Ids are 1–200 letters, digits and `. _ : -`, starting with a letter or
  digit.
- **`/llms.txt`** — everything about Brisk as one text file for coding agents:
  the companion skill and how to install it, the `/docs` and `/host` pages, the
  architecture, and the changelog, generated from the repo at build time so it
  always matches the running version. It is served without a login, private
  instances included, since the agents it is for can't complete OAuth — apex
  only, and it holds nothing but the repo's docs.
- **`/skill`** — a page on every instance that shows the Brisk skill and the
  commands to install it from that instance, with copy and download buttons.
  It and the raw files it points at, `/skill.md` and `/sdk.md`, are served
  without a login like `/llms.txt`, so a teammate or an agent can install the
  skill before signing in. The dashboard, docs and changelog link to it.
- **Skill** — the Brisk skill explains plugins and how an agent discovers the
  ones an instance has (`brisk plugin list`, `/api/plugins`) instead of
  assuming a registry, and how to act on teammates' comments.
- **Comments** — discard all your drafts at once: "Discard N drafts" in the
  panel's ⋯ menu and the toolbar's right-click menu asks for a second click,
  like discarding one draft.
- **Comments** — select text before you click and the comment quotes those
  exact words. The words are highlighted on the page (without changing its
  markup) and found again after a redeploy; when they are gone, the comment
  falls back to its element and the thread says the quote is no longer on the
  page. A plain click pins the comment where you clicked, not the element's
  corner. `export` and the widget's copy buttons print the quote with the text
  around it, so an agent knows exactly which words a comment is about. In pick
  mode, the element under the cursor shows its name.
- **Comments** — Brisk remembers, per person, which comment threads you have
  read. `brisk plugin comments seen <site> <id>` marks one read for you and
  `unseen` marks it unread again; a later reply from someone else makes it
  unread too.
- **Comments** — the panel shows each thread's replies and lets you reply,
  resolve, reopen and delete without leaving it. Threads you haven't read carry
  a dot and list first; opening one marks it read, and "Mark unread" keeps it
  on your list, even on a thread only you have posted in. Switch between this
  page and every page of the site; a thread on another page takes you there.
  Your unpublished drafts list first under "Your drafts" whatever the filter,
  and the panel's footer copies every comment as Markdown or, when you have
  drafts, copies or publishes them all.

  ![An open thread in the comments panel: a comment with two thumbs-up, a reply, the reply box, and Resolve, Mark unread and Delete](worker/assets/changelog/0.4.3-thread-replies.png)

- **Comments** — select text on the page and a small bar offers Comment or
  React, with no need to enter comment mode first. React posts one of eight
  emoji (👍 ❤️ 😂 🎉 👀 ✅ ❓ 🔥) on the selected words at once: its pin shows
  the emoji, and it is a thread like any other, numbered, unread for others,
  open to replies, resolve and delete.

  ![Words selected on a page, with the react bar above them: eight quick emoji and a + for more](worker/assets/changelog/0.4.3-select-to-react.png)

- **Comments** — react to any comment or reply with the same emoji. Chips
  under the text count each emoji and name who left it; click one to add or
  remove yours. `brisk plugin comments react <site> <id> <emoji>` does the same
  from the CLI, and `export`, `show` and `list` print reactions, so an agent
  sees a ✅ or a ❓ on its work. Reactions never make a thread unread.
- **The dashboard filter matches deployers, not just site names.** Typing a name
  into the site filter now also matches the people on a site, so your own name
  finds your sites and a teammate's finds theirs. Both deploy labels count: the
  one stamped when the site was created and the one from its latest deploy,
  which a forced overwrite splits apart. No new control and no permission — the
  same filter over the same list everyone already sees in full.

### Changed

- **Comments** — the panel docks beside the page and pushes it aside instead of
  covering it (on screens 900px and wider; narrower, it overlays). The widget
  has a new look: system type, one blue accent, soft shadows, light and dark.
- **Comments** — pins number once per site instead of per author, so no two
  pins share a number. Published comments count 1, 2, 3 in the order they were
  posted, on every page, and keep their number; your drafts come after them
  and take their final number when you publish.

### Fixed

- **Comments** — the comment and reply boxes show one focus ring. They used to
  show two, the box's own and a second outline on the text inside it.
- **Comments** — a half-typed comment no longer vanishes on a stray click: the
  popover shakes and keeps your text until you save or cancel.
- **Comments** — a site shown in a frame on another page no longer brings its
  own toolbar and panel, so a Brisk site that frames another one shows the
  comments widget once. The widget runs only on the top page.
- **Comments** — you can comment on content inside a same-origin frame, such as
  a page that shows each tab in an iframe. A comment on a framed Brisk page is
  saved on that page's own site and page, so it shows when you open the page on
  its own too, at its `/s/<site>/` address or on its subdomain, and the page
  around the frame shows it with its own comments. A frame without comments of
  its own keeps its comments on the page around it. Before, only the top page
  outside the frames took comments, and Esc did not leave comment mode after you
  clicked into a frame.
- **Comments** — the header of the ⋯ and right-click menus counts only published
  threads as open. It used to count your unpublished drafts too, so it said
  "2 open" on a page where nothing was published yet.
- **Comments** — the widget no longer logs a 404 in the browser console the
  first time you open a site. It read your unread state by asking for a
  record that only exists once you have read a thread; it now lists the
  read-state records and treats a missing one as nothing read yet.
- The dashboard's drop-to-deploy name step shows the right address form (a
  subdomain or `/s/<name>/`) when the site URLs the server hands out use a
  different scheme from the page, as they can behind a TLS-terminating proxy.
  It compared schemes; it compares hosts now.
- On an instance with `AUTH=none`, the header no longer shows the shared dev
  identity (`dev@localhost`) or a presence dot for it: everyone there is the
  same user, so neither says who is looking. Signed-in users still see their
  name and the dot.

## [0.4.2] - 2026-08-30

### Fixed

- **Comments** — a pin now hides while the element it marks is hidden. Stacked
  slides, tabs and accordions keep laying their hidden panels out on screen, so
  every comment on the page used to pin itself over whatever you were actually
  looking at. Pins follow the page as it swaps panels, with no reload.

  ![The same tabbed page twice: with Week one open only its pins 1 and 2 show, with Week two open only pins 3 and 4](worker/assets/changelog/0.4.2-pins-follow-tabs.png)

### Changed

- **Comments** — pins number per author: yours count 1, 2, 3 whatever anyone
  else leaves alongside them, and a draft keeps its number when you publish it.
  The pin's tooltip and the panel row name whose a comment is.

## [0.4.1] - 2026-08-11

### Added

- **Deploy a single HTML file.** `brisk deploy report.html` (and `brisk dev`)
  publishes a one-page site named after the file, and dropping one file on the
  dashboard names the site the same way. A deploy whose only top-level page is
  one HTML file serves it at `/` as well as under its own name, instead of
  landing on "there's no page at /". Two or more top-level pages stay a 404 —
  which one is home would be a guess. Deploying a single file that isn't a page
  links to the file itself and says so, rather than pointing at a root that has
  nothing to serve.

  ![brisk deploy weekly-report.html publishes a one-page site named weekly-report](worker/assets/changelog/0.4.1-single-file-deploy.png)

### Fixed

- `.htm` pages are served as `text/html` instead of `application/octet-stream`,
  so browsers render them (and plugin widgets load on them) rather than
  downloading the file.
- Dismissing the dashboard's deploy overlay clears the pending overwrite, so a
  later drop can no longer replace a site someone else owns without the
  "belongs to …" confirmation.
- Site URLs (the link the CLI prints after a deploy, the dashboard's live link,
  and `/api/sites`) are `https://` on an instance behind a TLS-terminating
  proxy, instead of the plain-http scheme the request reached the server with.
  `X-Forwarded-Proto` decides it when a proxy sends one, but only when it
  carries `http` or `https`, and the visitor cache varies by the result — so no
  single visitor's header can rewrite the links everyone else is handed.
  The guess is made against the host each URL actually names, so a proxy that
  rewrites `Host` to a backend address no longer produces an `http://` OAuth
  `redirect_uri` for an https instance. Where a public certificate can't reach —
  loopback, bare IPs, and the private-use TLDs `.internal`, `.local`,
  `.home.arpa` — links stay on http. `deploy/README.md` documents the order and
  the one case that still needs `X-Forwarded-Proto`.

## [0.4.0] - 2026-07-29

### Added

- **Plugins** — a curated, forkable layer of first-party features a site opts
  into (`brisk.json` `"plugins": { … }`), injected into served pages and driven
  from a generic `brisk plugin` CLI whose verbs load from the server. Adding a
  plugin in a fork is one directory under `worker/src/plugins/` plus a registry
  line — no worker-core or CLI changes.
- **Comments plugin** (on by default) — leave feedback on any element, marked
  by numbered pins (dashed = draft, blue = open, gray = resolved). Drafts are
  local-first (localStorage; editable, copy as markdown to hand an agent),
  publish to share via `brisk.db` with realtime + an audit trail. Resolve,
  reply, and soft-delete from the widget or the CLI
  (`brisk plugin comments …`), or copy the whole log as markdown. Right-click
  the toolbar for the command menu. Typing in the widget never triggers the
  host page's own shortcuts. Minimize it to a corner bubble (click to reopen);
  `Shift+C` fully hides it.

  ![A launch plan page with numbered pins on a heading, a metric and two table rows, and the comments toolbar in the corner](worker/assets/changelog/0.4.0-comment-pins.png)

  ![brisk plugin comments show prints one thread: its page, where it is pinned, its reactions and the reply](worker/assets/changelog/0.4.0-comments-cli.png)

### Changed

- The `/host` page now covers the self-hosted path (Docker Compose,
  Kubernetes/Helm, `npm create brisk`, storage options) alongside Cloudflare,
  instead of documenting the Worker deploy only.

### Fixed

- The `/changelog` page renders `**bold**` in entries instead of showing the
  literal asterisks.

## [0.3.0] - 2026-07-13

### Added

- A provider-agnostic platform abstraction (storage, database, rooms, assets,
  cache) behind six seams, so Brisk now runs on Node/self-host — with SQLite
  plus S3 or the filesystem — in addition to Cloudflare, from the same core.
- Self-host packaging under `deploy/`: a multi-stage Dockerfile that builds and
  runs the Node assembly, a Docker Compose stack (filesystem + SQLite by
  default, optional MinIO for S3), and a Helm chart for Kubernetes.
- `npm create brisk` — an interactive wizard that scaffolds a self-host
  deployment. Pick a target (Docker Compose, Kubernetes/Helm, or Cloudflare
  Workers), auth mode, and storage backend, and it writes the matching
  deployment config (`docker-compose.yml` + `.env`, `brisk-values.yaml`, or
  `.dev.vars` + a Cloudflare checklist) plus next steps.
- The dashboard's drag-and-drop deploy takes a "deploying as" name, so a browser
  deploy records an `owner` the way `brisk deploy --username` already does. The
  name is remembered between drops. Dropping onto a site someone else owns now
  surfaces the same 409 the CLI does and asks you to launch again to overwrite,
  instead of failing with no way through.

### Fixed

- Google sign-in works behind a TLS-terminating reverse proxy. The OAuth
  `redirect_uri` (and login URLs and the session cookie's `Secure` flag) were
  derived from the request the app received — plain `http` when a proxy
  terminates TLS and doesn't forward the scheme — which Google rejects with
  `redirect_uri_mismatch`. `X-Forwarded-Proto` is now honored when present, and
  any non-localhost host otherwise resolves as `https`.
- Deploys are attributed to the asserted deployer, so the dashboard's "by"
  column matches the `owner` label instead of the authenticated account. On
  `AUTH=none` every request is the same `Dev` user, which made every deploy read
  as `Dev` no matter who shipped it.
- The 404 page tells a missing path apart from a missing site. A typo'd path on
  a live site used to answer with `brisk deploy --site <name>` — instructions
  that would have overwritten the very site you were browsing. It now links back
  to the site's root, and only an unclaimed name gets the deploy hint.

## [0.2.0] - 2026-07-06

### Added

- Deploys record a self-asserted `owner` (from `--username`, else the profile).
  Overwriting a site owned by someone else now needs confirmation — the CLI
  prompts, or pass `--force` / `BRISK_FORCE=1`. A spoofable label and footgun
  guard, never access control: unowned sites and every other action stay open.
- `DEPLOY_HISTORY=on` retains every published deploy as an immutable version
  in a new `deploys` table — version history now, rollback later. Off by
  default: the previous version is deleted after each atomic swap, keeping
  storage bounded.
- A `/changelog` page rendered from this file and linked from the dashboard
  nav; tag pushes now cut their GitHub release notes from the same
  `CHANGELOG.md`.
- OpenGraph image and social meta tags, so shared Brisk links unfurl with a
  preview card.
- A `room` example — a Three.js isometric diorama.

### Changed

- Expanded the self-hosting guide with a how-it-works walkthrough, public
  demo mode, and an architecture diagram.
- Bumped `wrangler` and `esbuild`, with a pinned `undici` override.

### Fixed

- Security hardening: `/auth/cli` browser sessions must confirm through a
  CSRF-guarded consent page before a token is minted, API and dashboard
  responses carry `nosniff` and anti-framing headers, and uploads serve as
  attachments.
- Closed a visitor cache-poisoning hole — static pages resolve the site from
  the host only, never a client header — and an unset `AUTH` on a public host
  now fails closed instead of serving an open backend.
- Hardened the open-instance guard so only a literal `AUTH=none` opens a public
  host: `AUTH` is trimmed, and any other non-`google` value — a mis-cased
  `Google` or a misspelled `googl` — now fails closed with the same 503 as an
  unset `AUTH`, instead of silently serving an anonymously-writable backend.
- An open (`AUTH=none`) public instance can no longer ship silently: the
  fail-closed 503 now spells out the secure setup, the worker warns once when
  open on purpose, and `brisk deploy` warns and confirms before pushing to an
  open host (bypass with `--yes` / `BRISK_YES=1`).
- Generated assets (`/brisk.js` and the `/changelog` page) are now built
  during `wrangler deploy`, so they ship with the worker instead of 404ing.
- Dashboard mobile layout: compact site rows, tighter headings, and a header
  that wraps instead of breaking mid-word.

## [0.1.0] - 2026-06-14

### Added

- Folder-to-site deploys on a single Cloudflare Worker, backed by R2, D1, and
  Durable Objects — atomic version swaps, first-come site names, no config
  files.
- The `brisk` CLI: `init`, `deploy`, `dev` (watch and redeploy on every save),
  `list`, `open`, and `pull` to download any site's source. `brisk login`
  stores AWS-style per-instance profiles (`whoami`, `profiles`,
  `profile use`).
- The zero-dependency browser SDK served at `/brisk.js`: `brisk.db`
  (schemaless collections with realtime subscriptions), `brisk.fs` (uploads to
  permanent URLs), `brisk.channel` (realtime messaging and presence),
  `brisk.me` (identity), and `brisk.ai` (LLM calls proxied through the
  server's Anthropic/OpenAI keys).
- Realtime over one Durable Object per site — database change events, channel
  messages, and presence — using WebSocket hibernation so idle rooms cost
  nothing.
- Optional Google OAuth on the apex domain with a session cookie scoped to
  every site subdomain, plus `ALLOWED_EMAILS` / `ALLOWED_EMAIL_DOMAINS`
  allowlists, personal CLI tokens, and a CI deploy token.
- `VISIBILITY=public` demo mode: signed-out visitors get edge-cached,
  view-only access while every `brisk.*` API stays members-only.
- The dashboard at the apex domain — a live list of every site, drag-and-drop
  deploys with a launch flow and confetti, a one-page SDK reference at
  `/docs`, and a self-hosting guide at `/host`.
- `@usebrisk/cli` and `@usebrisk/sdk` published to npm, cut in lockstep by a
  tag-driven release workflow.

[unreleased]: https://github.com/tomperi/brisk/compare/v0.4.8...HEAD
[0.4.8]: https://github.com/tomperi/brisk/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/tomperi/brisk/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/tomperi/brisk/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/tomperi/brisk/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/tomperi/brisk/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/tomperi/brisk/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/tomperi/brisk/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/tomperi/brisk/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/tomperi/brisk/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tomperi/brisk/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tomperi/brisk/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tomperi/brisk/releases/tag/v0.1.0
