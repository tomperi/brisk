/** Shared by the server (which resolves and stores mentions) and the widget
 *  (which renders them and offers the @ picker). Pure: no DOM, no db. */

/** The reserved handle for the local Claude Code agent. A teammate whose email
 *  starts with `claude@` is still taggable by full email. */
export const CLAUDE = 'claude';

export interface Person {
  email: string;
  name: string;
}

// `@` must open a token: start of text or after a non-word char, so the domain
// half of a plain email ("ping tom@x.com") is never read as a mention.
const TOKEN = /(^|[^\w@.+-])@([a-z0-9._%+-]+(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})?)/gi;

const lower = (s: string) => s.trim().toLowerCase();
const localPart = (email: string) => lower(email).split('@')[0] ?? '';

/** Every `@handle` in the text, lowercased, trailing sentence dots dropped. */
export function mentionTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN)) out.push(lower(m[2]!).replace(/\.+$/, ''));
  return out;
}

/** The handle → email map: full emails always, a local part only when exactly
 *  one person has it. `claude` always means the agent. */
export function handleMap(people: readonly Person[]): Map<string, string> {
  const map = new Map<string, string>();
  const locals = new Map<string, string[]>();
  for (const p of people) {
    const email = lower(p.email);
    if (!email.includes('@')) continue;
    map.set(email, email);
    const local = localPart(email);
    locals.set(local, [...(locals.get(local) ?? []), email]);
  }
  for (const [local, emails] of locals) if (emails.length === 1) map.set(local, emails[0]!);
  map.set(CLAUDE, CLAUDE);
  return map;
}

/** Who the text tags: emails (and `claude`), deduped, in order. Handles that
 *  match nobody stay plain text — `@media` in a CSS note is not an error. */
export function resolveMentions(text: string, people: readonly Person[]): string[] {
  const map = handleMap(people);
  const out: string[] = [];
  for (const token of mentionTokens(text)) {
    const who = map.get(token);
    if (who && !out.includes(who)) out.push(who);
  }
  return out;
}

/** What the @ picker inserts for a person: the short local part when it is
 *  unambiguous, else the full email. */
export function handleFor(email: string, people: readonly Person[]): string {
  const local = localPart(email);
  return handleMap(people).get(local) === lower(email) ? local : lower(email);
}

/** Splits text into plain and mention runs for rendering. A run is a mention
 *  only when its handle resolves to someone in `mentions` (what the server
 *  stored), so the highlight always matches who was actually notified. */
export function mentionRuns(
  text: string,
  mentions: readonly string[],
  people: readonly Person[],
): { text: string; mention: string | null }[] {
  const map = handleMap(people);
  const runs: { text: string; mention: string | null }[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index! + m[1]!.length;
    const raw = m[2]!.replace(/\.+$/, '');
    const who = map.get(lower(raw));
    if (!who || !mentions.includes(who)) continue;
    if (start > at) runs.push({ text: text.slice(at, start), mention: null });
    runs.push({ text: `@${raw}`, mention: who });
    at = start + 1 + raw.length;
  }
  if (at < text.length) runs.push({ text: text.slice(at), mention: null });
  return runs;
}

/** One entry of a thread as stored: the top comment or a reply. */
export interface Entry {
  createdAt: string;
  mentions?: unknown;
  agent?: unknown;
  reaction?: unknown;
  deleted?: unknown;
}

const mentionsOf = (e: Entry): string[] =>
  Array.isArray(e.mentions) ? e.mentions.filter((m): m is string => typeof m === 'string') : [];

/** True when Claude should answer this thread now: someone tagged @claude in
 *  it, and the newest message since then is from a person, not from Claude.
 *  Reactions and deleted entries do not count as messages. */
export function awaitingClaude(top: Entry, replies: readonly Entry[]): boolean {
  const said = [top, ...replies]
    .filter((e) => !e.deleted && !e.reaction)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const tagged = said.findIndex((e) => mentionsOf(e).includes(CLAUDE));
  if (tagged < 0) return false;
  return said[said.length - 1]!.agent !== CLAUDE;
}

/** True when any message in the thread tagged @claude. */
export const followedByClaude = (top: Entry, replies: readonly Entry[]): boolean =>
  [top, ...replies].some((e) => !e.deleted && mentionsOf(e).includes(CLAUDE));

/** How long a Claude heartbeat counts as "listening". Wider than the poll
 *  interval because a session goes quiet while it edits and redeploys. */
export const LISTENING_MS = 120_000;

export const isListening = (at: unknown, now = Date.now()): boolean =>
  typeof at === 'string' && now - Date.parse(at) < LISTENING_MS;
