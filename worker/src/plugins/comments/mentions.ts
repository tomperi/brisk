/** Shared by the server (which resolves and stores mentions) and the widget
 *  (which renders them and offers the @ picker). Pure: no DOM, no db. */

/** The coding agents a comment can tag, each run as a local session through the
 *  Brisk skill and CLI. Their handles are reserved: a teammate whose email
 *  starts with one (`codex@`) is still taggable by full email. */
export const AGENTS = [
  { id: 'claude', name: 'Claude', tool: 'Claude Code' },
  { id: 'codex', name: 'Codex', tool: 'Codex CLI' },
  { id: 'opencode', name: 'OpenCode', tool: 'OpenCode' },
  { id: 'gemini', name: 'Gemini', tool: 'Gemini CLI' },
  { id: 'cursor', name: 'Cursor', tool: 'Cursor CLI' },
  { id: 'copilot', name: 'Copilot', tool: 'GitHub Copilot CLI' },
] as const;
export type Agent = (typeof AGENTS)[number];
export type AgentId = Agent['id'];
/** `@agent`: whichever listening agent session claims the thread first takes it. */
export const ANY_AGENT = 'agent';

export const agentOf = (id: unknown): Agent | undefined => AGENTS.find((a) => a.id === id);
export const isAgentId = (id: unknown): id is AgentId => !!agentOf(id);

export interface Person {
  email: string;
  name: string;
  picture?: string;
  /** What an @ tag for this person reads, from `GET /api/users`. */
  handle?: string;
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
 *  one person has it. Agent handles and `agent` always mean the agents. */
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
  for (const a of AGENTS) map.set(a.id, a.id);
  map.set(ANY_AGENT, ANY_AGENT);
  return map;
}

/** Who the text tags: emails, agent ids and `agent`, deduped, in order. Handles that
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
 *  only when its handle names someone in `mentions` (what the server stored),
 *  so the highlight always matches who was actually notified, with no people
 *  list needed. */
export function mentionRuns(
  text: string,
  mentions: readonly string[],
): { text: string; mention: string | null }[] {
  const map = handleMap(
    mentions.filter((m) => m.includes('@')).map((email) => ({ email, name: '' })),
  );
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

/** An `@agent` thread's claim: the agent session that took it, and when. */
export interface Claim {
  agent: string;
  at: string;
}

const mentionsOf = (e: Entry): string[] =>
  Array.isArray(e.mentions) ? e.mentions.filter((m): m is string => typeof m === 'string') : [];

/** The thread's messages, oldest first. Reactions and deleted entries do not count. */
const messages = (top: Entry, replies: readonly Entry[]): Entry[] =>
  [top, ...replies]
    .filter((e) => !e.deleted && !e.reaction)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

/** How long an unanswered `@agent` claim holds before another session may take it. */
export const CLAIM_MS = 10 * 60_000;

export const liveClaim = (claim: Claim | null | undefined, now: number): Claim | null =>
  claim && isAgentId(claim.agent) && now - Date.parse(claim.at) < CLAIM_MS ? claim : null;

/** The agents that follow a thread: each one tagged by name, and for an `@agent`
 *  tag the first agent that answered after it, else a live claim, else `agent`
 *  (any agent may take it). */
export function followers(
  top: Entry,
  replies: readonly Entry[],
  claim: Claim | null = null,
  now = Date.now(),
): string[] {
  const said = messages(top, replies);
  const out: string[] = [];
  let anyFrom = -1;
  said.forEach((e, i) => {
    for (const m of mentionsOf(e)) {
      if (isAgentId(m) && !out.includes(m)) out.push(m);
      if (m === ANY_AGENT && anyFrom < 0) anyFrom = i;
    }
  });
  if (anyFrom >= 0) {
    const answered = said.slice(anyFrom).find((e) => isAgentId(e.agent))?.agent as
      | string
      | undefined;
    const taker = answered ?? liveClaim(claim, now)?.agent ?? ANY_AGENT;
    if (!out.includes(taker)) out.push(taker);
  }
  return out;
}

/** True when the newest message is from a person. Agents answer people, never
 *  each other, so two agents in one thread cannot loop. */
export function waitsOnAgent(top: Entry, replies: readonly Entry[]): boolean {
  const said = messages(top, replies);
  return said.length > 0 && !isAgentId(said[said.length - 1]!.agent);
}

/** True when agent `id` should answer the thread now: it follows it, or the
 *  thread waits on any agent, and the newest message is from a person. */
export function awaitingAgent(
  id: AgentId,
  top: Entry,
  replies: readonly Entry[],
  claim: Claim | null = null,
  now = Date.now(),
): boolean {
  if (!waitsOnAgent(top, replies)) return false;
  const f = followers(top, replies, claim, now);
  return f.includes(id) || f.includes(ANY_AGENT);
}

/** True when any message in the thread tagged an agent. */
export const followedByAgent = (top: Entry, replies: readonly Entry[]): boolean =>
  [top, ...replies].some(
    (e) => !e.deleted && mentionsOf(e).some((m) => isAgentId(m) || m === ANY_AGENT),
  );

/** How long an agent heartbeat counts as "listening". Wider than the poll
 *  interval because a session goes quiet while it edits and redeploys. */
export const LISTENING_MS = 120_000;

export const isListening = (at: unknown, now = Date.now()): boolean =>
  typeof at === 'string' && now - Date.parse(at) < LISTENING_MS;
