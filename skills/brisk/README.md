# Brisk companion skill

Teaches a coding agent how to build and deploy [Brisk](https://github.com/tomperi/brisk)
sites: target an instance → `brisk init` → build with the SDK → `brisk deploy` →
verify → iterate. Self-contained — copy this directory anywhere; it links only to
the public repo and `brisk --help`, never to sibling files.

## Install

**Claude Code** — copy this `brisk/` directory into your skills folder:

```sh
cp -r brisk ~/.claude/skills/brisk
```

Or, without a checkout, fetch the two files straight from GitHub:

```sh
mkdir -p ~/.claude/skills/brisk/references
curl -fsSL https://raw.githubusercontent.com/tomperi/brisk/main/skills/brisk/SKILL.md -o ~/.claude/skills/brisk/SKILL.md
curl -fsSL https://raw.githubusercontent.com/tomperi/brisk/main/skills/brisk/references/sdk.md -o ~/.claude/skills/brisk/references/sdk.md
```

Every Brisk instance also serves the two files raw with no login, at
`/skill.md` and `/sdk.md`, and its `/skill` page shows the same commands with
that instance's address filled in.

It's auto-discovered via the frontmatter in `SKILL.md`; it fires when you ask to
build or deploy a Brisk site. Any Brisk instance also serves these instructions,
with the skill itself and the rest of the docs, at `/llms.txt`.

**Codex** — Codex doesn't read the Claude `SKILL.md` frontmatter, so point your
agent at the file directly: reference `SKILL.md` from your project's `AGENTS.md`
(e.g. "For Brisk work, follow `./brisk/SKILL.md`"), or drop `SKILL.md` where
Codex already reads project docs. Same content, no second copy to maintain.
The same goes for OpenCode, Gemini CLI, Cursor and Copilot.

**Comment tags** — once installed, any of these agents can answer the comments
that tag it on a site: ask it to "listen for @codex on my-site" (with its own
handle), and it runs the background loop in `SKILL.md`
(`brisk plugin comments listen <site> <agent>`) until 30 idle minutes pass or
you stop it.

## Contents

- `SKILL.md` — the lifecycle (source of truth).
- `references/sdk.md` — compact SDK cheat-sheet, loaded on demand.

## Keeping it in sync

`references/sdk.md` restates the basic SDK surface. When the Brisk SDK changes
(`sdk/src/brisk.ts` in the [repo](https://github.com/tomperi/brisk)), update the
cheat-sheet alongside the other agent-facing copies (`cli/src/templates.ts`,
`worker/assets/docs.html`).
