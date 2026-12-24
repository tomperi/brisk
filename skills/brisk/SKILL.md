---
name: brisk
description: Use when creating, deploying, or iterating on a Brisk app or site. Brisk is drop-a-folder hosting with zero-config browser APIs (db, identity, ai, files, channels). Triggers on "build a brisk app/site", "deploy to brisk", "make me a … site" on a Brisk instance, on labelling sites or finding them by label, on acting on comments left on a Brisk site, and on listening for agent tags in a site's comments (@claude, @codex, @opencode, @gemini, @cursor, @copilot, @agent).
---

# Building and deploying Brisk apps

Brisk is internal hosting: drop a folder of static files, get a live URL, plus
six zero-config browser APIs. Your job is to build a small site and ship it with
the `brisk` CLI. Repo for deep dives: https://github.com/tomperi/brisk

## The constraints are the product — do not violate them

- **Six primitives, no more:** database, identity, AI, files, channels, hosting.
  If a request seems to need a seventh, it almost always composes from these.
- **No custom backend.** Everything is client-side static HTML/CSS/JS. There is
  no server you write, no API routes, no Node process. State lives in
  `brisk.db`.
- **No build step, no config, no framework required.** A folder, an
  `index.html`, and `<script src="/brisk.js"></script>`. Don't add bundlers,
  package.json, or a dev server unless the user explicitly wants one for
  authoring ergonomics — what deploys is plain files.
- **No permissions / no owners.** Everything is open to every authenticated
  teammate. Don't build auth rules, roles, or per-user access control.

If you catch yourself adding a backend, a config knob, or a seventh primitive,
stop — show how the existing pieces cover it instead.

## When to use Brisk

Good fit: internal tools, dashboards, guestbooks, voting/poll sites, multiplayer
toys, anything small that wants a database / identity / realtime without setup.

Not a fit: anything needing a real backend, custom auth/permissions, scheduled
jobs (cron), or a public site exposed to untrusted users.

## The standard flow

### 1. Get the CLI and target an instance

```sh
npm install -g @usebrisk/cli          # or: node path/to/brisk/cli/dist/cli.js
brisk whoami                       # confirm which instance + who you are
```

Keep the CLI current: new features (labels, for one) need a CLI as new as the
instance. The CLI prints a `note:` when the instance runs a newer Brisk, and an
unknown command or option from this skill (`brisk labels`, `--labels`) means
the same thing. Either way, run `npm install -g @usebrisk/cli@latest` and retry;
`brisk --version` prints the version you have. If the note stays after the
update, npm does not have that release yet: carry on with what works.

Brisk runs against an _instance_ (a deployed Brisk server, or local dev). Resolve
it before deploying:

- **A real instance:** `brisk login brisk.example.com` once — it opens the
  browser, finishes login, stores a profile. Deploys are attributed to you.
- **CI / non-interactive:** set `BRISK_SERVER` and `BRISK_TOKEN`.
- **Local dev:** default is `http://localhost:8787` (run `wrangler dev` in the
  Brisk repo's `worker/`).

If it's ambiguous which instance the user means, ask before deploying.

### 2. Scaffold

```sh
brisk init my-site                 # creates brisk.json, index.html, AGENTS.md
```

`brisk init` drops an `AGENTS.md` into the folder with the full per-site SDK
reference — read it once you're in the folder.

### 3. Build the page

Plain HTML/CSS/JS. Load the SDK and use it directly — no keys, no imports:

```html
<script src="/brisk.js"></script>
<script>
  const user = await brisk.me();                 // who's looking
  const posts = brisk.db.collection('posts');    // a database
  await posts.create({ title: 'Hello' });
  posts.subscribe({ onCreate: render });         // realtime
</script>
```

For the full set of calls (db, me, ai, fs, channels), see
[references/sdk.md](references/sdk.md). One folder, `index.html` is the entry.

### 4. Label it

Labels are how teammates find sites on the dashboard: each row shows them, and
clicking a few narrows the list to sites with all of them
(`/?labels=marketing,dashboard`). Give every new site labels, and pick them
yourself rather than asking:

1. **Look at what the instance already uses.** `brisk labels` lists every
   label in use, most used first, with how many sites carry it (`--json` for
   machine output; `GET /api/labels` is the same list). Reuse an existing
   spelling whenever one fits (`dashboard`, not `dashboards` or `dash`) — a
   new label only when nothing fits. `brisk labels suggest "<what the site is>"`
   names the existing labels that fit (it checks the 200 most used), or says
   none does. When it fails — a 501 on an instance without suggestions, a 502
   when Jev is down — pick them yourself.
2. **Describe the site, not the request.** One label for what it _is_
   (`dashboard`, `game`, `form`, `report`, `tool`) and one or two for who it's
   for or what it's about (`marketing`, `security`, `launch-kit`, `q4-offsite`),
   from the request, the folder, or what you built. Five at most; two or three
   is usually right.
3. **Write them down, don't block on them.** Put them in `brisk.json` —
   `{ "site": "cve-tracker", "labels": ["dashboard", "security"] }` — or, for a
   single-file deploy (which has no `brisk.json`), pass
   `brisk deploy report.html --labels dashboard,security`. Say which labels you
   chose in your summary so the user can change them.

Labels are lowercase letters, digits, and dashes, up to 24 characters; the CLI
turns `Launch Kit` into `launch-kit` and refuses anything else before uploading.
A deploy without `--labels` and without `"labels"` in `brisk.json` keeps the
site's current ones, so when **iterating on an existing site, leave its labels
alone** unless asked. To relabel a site without a deploy, use
`brisk labels add <site> a,b`, `brisk labels remove <site> a` or
`brisk labels set <site> a,b` (`""` clears); teammates can do the same from the
"labels" button on its dashboard row. If the site's `brisk.json` has `"labels"`,
change them there too, or its next deploy sets the old ones again. A deploy
with `--labels a,b` also relabels (the flag wins over `brisk.json`). Dropping a
folder on the dashboard reads the same `brisk.json` labels.

To find sites by label, `brisk list --labels dashboard,security` lists the sites
that have all of those labels, and the dashboard link
`/?labels=dashboard,security` shows the same — share it when the user asks for
"all our security dashboards".

### 5. Ship

```sh
brisk dev      # redeploy on every save — use while iterating
brisk deploy   # ship once
```

### 6. Verify — always

```sh
brisk open     # open the deployed URL
```

Load the URL and confirm the page renders and a `brisk.*` call actually works.
Never report "done" without seeing it live.

### 7. Find, remix and inspect existing sites

```sh
brisk list             # sites with their #labels, newest deploy first, 100 to a page
brisk list <search>    # sites whose name, deployer or label contains the text
brisk list <search> --labels a,b --page 2 --json   # the options combine
brisk labels           # labels in use, most used first, with site counts
brisk labels suggest "<what the site is>"  # existing labels that fit, if the instance has suggestions
brisk labels add <site> a,b   # relabel without a deploy (also: set, remove)
brisk pull <site> dir  # download a site's source to remix it
```

**Search, don't scroll.** `brisk list` prints one page, so a site that is missing
from it can still exist. For "Ana's sites" or "the CVE tracker", run
`brisk list ana` or `brisk list cve`: the server searches every site. The search
is one piece of text, not separate words, and it does not look inside pages.
When there are more pages, a last line on stderr gives the counts and the command
for the next one.
For a script, use `--json`: `{ sites, page, pages, matching, total, … }`, and
repeat with `--page` until `page` equals `pages` (`--limit` is 100 at most).
The dashboard link `/?q=cve` shows the same search. If the CLI says the instance
cannot search yet, run plain `brisk list`, which prints every site there. If a
search prints sites that do not match it, the CLI is too old and ignored the
search: update it (step 1), or filter that full list yourself.

To read or write a site's `brisk.db` from a script or a job (no browser), use
`brisk db`. It talks to the site named by `--site` (else `brisk.json` or the
folder), with your login:

```sh
brisk db list reports --site cves --sort -created --limit 20
brisk db get  reports <id> --site cves
brisk db put  reports 2026-11 --site cves --file doc.json   # create, or replace every field
brisk db put  reports --site cves --jsonl rows.jsonl --json # many rows: {"id":…,"doc":{…}} per line
brisk db delete reports <id> --site cves
```

`put` picks the id itself (letters, digits, `. _ : -`), so a re-run replaces the
row instead of adding a copy. `--json` prints machine-readable results; a batch
exits non-zero when any row fails, and a failed row doesn't stop the rest.

## Plugins

Plugins are first-party features a site switches on, injected into its pages by
the platform: a curated layer sites _consume_, not a seventh primitive. You can't
upload one — the set is fixed per instance (a fork adds them server-side). Each
is `mandatory`, on by `default`, or `optional`, and a site opts in or out in
`brisk.json`:

```json
{ "name": "my-site", "plugins": { "comments": false } }
```

**Discover what the instance has — never assume.** The registry differs between
instances and forks, and the CLI knows nothing about any specific plugin: it
reads the list and each plugin's verbs live from the server.

```sh
brisk plugin list           # every plugin on this instance: id, requirement, description
brisk plugin <id> --help    # one plugin's CLI verbs and their arguments
brisk deploy                # prints which plugins are enabled on the site it shipped
```

The same data is JSON on the instance: `GET /api/plugins` is the list,
`GET /api/plugins/<id>` a plugin's manifest (its actions, their args, how to
render results), and every verb is `POST /api/plugins/<id>/actions/<action>`
with `{ "args": { "site": "…", … } }`. Widget-only plugins have no verbs.

Plugin data lives in reserved `_plugin:*` collections: a page may read and
subscribe to them like any collection, but writes go only through the plugin's
actions — direct writes are refused so authorship and the audit trail stay
honest.

**Comments** (on by default) closes the feedback loop with you: teammates click
any element on the deployed site and leave a note. Pull the open feedback, act
on it, and report back:

```sh
brisk plugin comments export my-site          # open feedback as markdown — read this first
brisk plugin comments list   my-site          # the same, as a table
brisk plugin comments reply  my-site <id> "fixed — sentence-cased the heading"
brisk plugin comments resolve my-site <id>
brisk plugin comments react   my-site <id> ✅   # any one emoji
```

A comment that quotes text exports `quote:`, `before:` and `after:` lines
(JSON-quoted) — grep the source for the quote, and use the context when it
occurs more than once. One without a quote may carry a `spot:` (where in the
element the teammate clicked). A `selector:` with `>>>` points into a
same-origin iframe that has no comments of its own: the part before it finds
the iframe, the part after it finds the element in the framed page's own source
file.

Teammates also react with emoji. `export` prints them as `- reactions: ❓ ×2
(Ana, Dev)` under the comment or reply they answer; a `(open) 👀 reaction`
entry is an emoji left on the quoted words themselves, with no text. Any emoji
can appear. Treat a ❓ or 👀 as a question to look at, and a ✅ or 👍 as agreement.

### Tags: @teammate and @agents

`@handle` in a comment or reply tags a teammate: the short email name when it
is unique (`@ana`), else the full email (`@ana@other.co`). Tagged people see it
in their Mentions list on the dashboard (every site) and in the widget's
Mentions tab on that site. Tag people in your
own replies the same way. `brisk plugin comments mentions` lists the comments
that tag _you_, across all sites; add a site name for only that site's.

Coding agents have their own tags: `@claude`, `@codex`, `@opencode`,
`@gemini`, `@cursor` and `@copilot`, plus `@agent` for whichever agent
session takes the thread first. Use your own id for `<agent>` below (Claude
Code is `claude`, Codex CLI is `codex`, and so on). When the user asks you to
"listen", "watch the comments", or answer agent tags on a site, run this loop
until it goes idle or the user tells you to stop:

1. Start the wait in the background (Claude Code: `run_in_background: true`;
   other harnesses: their background or long-running shell), so you wake only
   when there is work. Each call also tells the widget that you are listening
   on the site, and claims any `@agent` thread no other session holds.

   ```sh
   site=my-site; agent=claude; idle=$((SECONDS + 30 * 60))
   while [ $SECONDS -lt $idle ]; do
     out=$(brisk plugin comments listen "$site" "$agent" 25) || exit 1
     [ -n "$out" ] && { printf '%s\n' "$out"; exit 0; }
   done
   echo "IDLE: no agent tags for 30 minutes"
   ```

2. When it prints threads, handle each one. You follow a thread from its first
   tag for you (or from the `@agent` thread you took) on, so answer every new
   message in it, tagged or not. Answer a question. For a change request, edit
   the site's folder (run `brisk pull <site> <dir>` first if you do not have
   it), `brisk deploy`, check it live, then say what changed. If the work takes
   more than a minute, post a short "on it" reply first.
3. Reply as your agent, so the thread knows an agent spoke last:
   `brisk plugin comments reply <site> <id> "<text>" <agent>`
4. Start step 1 again. Stop when it prints `IDLE`, when it exits non-zero
   (report the error), or when the user says stop (kill the background loop).
   Then tell the user what you answered and deployed.

## Escape hatches (when this skill isn't enough)

- `brisk --help` — the full CLI command + option list.
- The folder's generated `AGENTS.md` — full per-site SDK reference.
- `/docs` on any instance — the live one-page SDK reference.
- `/llms.txt` on any instance — everything as one text file: this skill, the
  docs and hosting pages, the architecture, and the changelog.
- https://github.com/tomperi/brisk — README + architecture; websearch it for
  deeper questions (wire protocol, worker internals, deploying the platform).
