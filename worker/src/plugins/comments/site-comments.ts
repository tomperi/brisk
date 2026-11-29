import { anchorFields, anchorOfRecord } from './anchor';
import { seenDocId } from './inbox';
import { isAgentId } from './mentions';
import { roomSocket, type RoomEvent } from './room-socket';
import { buildThreads, type Draft, type StoredDoc, type Thread } from './threads';

export type Action = 'create' | 'reply' | 'react' | 'delete' | 'resolve' | 'reopen';

/** The one place that knows the `brisk:comments:<site>:<k>` localStorage format. */
export const storageKey = (site: string, k: string): string => `brisk:comments:${site}:${k}`;

export type Me = { email: string; name: string };

/** One site's comments as this browser holds them: the only reader and writer
 *  of that site's published list, read state, drafts and realtime feed. */
export interface SiteComments {
  readonly site: string;
  /** Settles when the first read of the published list ends, ok or not. */
  readonly loaded: Promise<void>;
  /** Drafts and published threads, numbered within this site. */
  threads(): Thread[];
  drafts(): readonly Draft[];
  /** Without realtime, re-reads the list after the write so it shows. */
  act(name: Action, args: Record<string, string>): Promise<StoredDoc>;
  saveDraft(d: Draft): void;
  dropDrafts(ids: readonly string[] | 'all'): void;
  /** Publishes a draft and drops it; null when no such draft is left. */
  publish(draftId: string): Promise<StoredDoc | null>;
  /** Shows the stamp at once and rolls it back if the write fails. '' = unread. */
  markSeen(threadId: string, stamp: string): Promise<void>;
  refresh(): Promise<void>;
  /** On screen: keep this site's socket open, re-reading on each open and on each
   *  return to the screen. Off: close it. */
  watch(on: boolean): void;
  /** Whether the socket is open. */
  live(): boolean;
  /** Each agent session's last heartbeat on this site, by agent id. */
  beats(): ReadonlyMap<string, StoredDoc>;
  readBeat(): Promise<void>;
}

const COLLECTION = '_plugin:comments';
const SEEN = '_plugin:comments:seen';
const AGENT = '_plugin:comments:agent';

/** Server data held from reads plus socket events. An event that lands while a read
 *  is in flight is applied again on top of that read's response, which may predate it. */
function mirror<T>(empty: T, step: (v: T, e: RoomEvent) => T) {
  let value = empty;
  let reading = 0;
  let sinceRead: RoomEvent[] = [];
  return {
    get: () => value,
    apply(e: RoomEvent) {
      value = step(value, e);
      if (reading) sinceRead.push(e);
    },
    /** `load` resolving undefined keeps the value. */
    async read(load: () => Promise<T | undefined>) {
      reading++;
      try {
        const v = await load();
        if (v !== undefined) value = sinceRead.reduce(step, v);
      } finally {
        if (--reading === 0) sinceRead = [];
      }
    },
  };
}

/** `changed` fires when server data or a read-state write lands; draft edits
 *  are the caller's own, so it renders after them itself. */
export function siteComments(
  site: string,
  ctx: { me: Promise<Me | null>; changed: () => void; created?: (d: StoredDoc) => void },
): SiteComments {
  const headers = { 'x-brisk-site': site };
  const draftsKey = storageKey(site, 'drafts');
  let drafts: Draft[] = (() => {
    try {
      return JSON.parse(localStorage.getItem(draftsKey) || '[]') as Draft[];
    } catch {
      return [];
    }
  })();
  const saveDrafts = () => localStorage.setItem(draftsKey, JSON.stringify(drafts));

  let me: Me = { email: '', name: '' };
  const myDocId = () => seenDocId(me.email);
  const published = mirror<StoredDoc[]>([], (list, e) =>
    e.event === 'delete'
      ? list.filter((p) => p.id !== e.id)
      : e.event === 'update'
        ? list.map((p) => (p.id === e.doc.id ? e.doc : p))
        : [e.doc, ...list.filter((p) => p.id !== e.doc.id)],
  );
  const serverSeen = mirror<Record<string, string>>({}, (seen, e) =>
    e.event !== 'delete' && e.doc.id === myDocId()
      ? { ...(e.doc.seen as Record<string, string> | undefined) }
      : seen,
  );
  const beats = mirror<ReadonlyMap<string, StoredDoc>>(new Map(), (m, e) => {
    const id = e.event === 'delete' ? e.id : e.doc.id;
    if (!isAgentId(id)) return m;
    const next = new Map(m);
    if (e.event === 'delete') next.delete(id);
    else next.set(id, e.doc);
    return next;
  });
  const mirrors: Record<string, { apply(e: RoomEvent): void } | undefined> = {
    [COLLECTION]: published,
    [SEEN]: serverSeen,
    [AGENT]: beats,
  };
  const pendingSeen = new Map<string, string>();
  let seenReady = false;
  const publishing = new Map<string, Promise<StoredDoc | null>>();
  /** A list, not `GET /:agent`: with no session ever started there is no doc. */
  const readBeat = async () => {
    await beats.read(async () => {
      const res = await fetch(`/api/db/${AGENT}?limit=50`, { headers });
      if (!res.ok) throw new Error(`agent heartbeat: ${res.status}`);
      const docs = ((await res.json()) as { docs: StoredDoc[] }).docs;
      return new Map(docs.filter((d) => isAgentId(d.id)).map((d) => [d.id, d]));
    });
    ctx.changed();
  };

  const readComments = async () => {
    await published.read(async () => {
      const res = await fetch(`/api/db/${COLLECTION}?limit=500&sort=-created`, { headers });
      if (!res.ok) return undefined;
      return ((await res.json()) as { docs: StoredDoc[] }).docs;
    });
    ctx.changed();
  };

  /** A list, not `GET /:id`: until you first read a thread you have no doc, and
   *  that 404 lands in the console. Past one full page, ask for the doc by id. */
  const readMySeen = async (): Promise<StoredDoc | undefined> => {
    const res = await fetch(`/api/db/${SEEN}?limit=500`, { headers });
    if (!res.ok) throw new Error(`seen state: ${res.status}`);
    const { docs } = (await res.json()) as { docs: StoredDoc[] };
    const mine = docs.find((d) => d.id === myDocId());
    if (mine || docs.length < 500) return mine;
    const one = await fetch(`/api/db/${SEEN}/${encodeURIComponent(myDocId())}`, { headers });
    if (!one.ok && one.status !== 404) throw new Error(`seen state: ${one.status}`);
    return one.ok ? ((await one.json()) as StoredDoc) : undefined;
  };
  const readSeen = async () => {
    const who = await ctx.me;
    if (!who) return;
    me = who;
    try {
      await serverSeen.read(async () => ({
        ...((await readMySeen())?.seen as Record<string, string> | undefined),
      }));
      seenReady = true;
      ctx.changed();
    } catch (err) {
      console.warn('[comments] unread state unavailable:', err);
    }
  };

  const post = async (name: string, args: Record<string, string>): Promise<StoredDoc> => {
    const res = await fetch(`/api/plugins/comments/actions/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `site` last: a caller's own field must not send the write to another site.
      body: JSON.stringify({ args: { ...args, site } }),
    });
    if (!res.ok) throw new Error(`${name} failed: ${res.status}`);
    return ((await res.json()) as { result: StoredDoc }).result;
  };
  const act = async (name: Action, args: Record<string, string>) => {
    const doc = await post(name, args);
    if (!socket.open()) void readComments();
    return doc;
  };

  const refresh = async () => {
    await Promise.all([readComments(), readSeen()]);
  };
  const warnBeat = (err: unknown) => console.warn('[comments] agent status unavailable:', err);
  const reload = () => {
    refresh().catch((err: unknown) => console.warn('[comments] comments unavailable:', err));
    readBeat().catch(warnBeat);
  };
  const socket = roomSocket(site, [COLLECTION, SEEN, AGENT], {
    opened: reload,
    event(e) {
      const m = mirrors[e.collection];
      if (!m) return;
      m.apply(e);
      ctx.changed();
      if (e.collection === COLLECTION && e.event === 'create') ctx.created?.(e.doc);
    },
  });
  let watching: boolean | 'never' = 'never';
  const loaded = readComments().catch((err: unknown) =>
    console.warn('[comments] comments unavailable:', err),
  );
  void readSeen();
  readBeat().catch(warnBeat);

  return {
    site,
    loaded,
    threads() {
      const seen = { ...serverSeen.get(), ...Object.fromEntries(pendingSeen) };
      const out = buildThreads({ site, drafts, docs: published.get(), seen, me: me.email });
      if (!seenReady) for (const t of out) t.unread = false;
      return out;
    },
    drafts: () => drafts,
    act,
    saveDraft(d) {
      const i = drafts.findIndex((x) => x.id === d.id);
      drafts = i < 0 ? [...drafts, d] : drafts.map((x, j) => (j === i ? d : x));
      saveDrafts();
    },
    dropDrafts(ids) {
      drafts = ids === 'all' ? [] : drafts.filter((d) => !ids.includes(d.id));
      saveDrafts();
    },
    publish(draftId) {
      const inFlight = publishing.get(draftId);
      if (inFlight) return inFlight;
      const d = drafts.find((x) => x.id === draftId);
      if (!d) return Promise.resolve(null);
      const p = act('create', {
        text: d.text,
        page: d.page,
        ...(d.route !== undefined ? { route: d.route } : {}),
        ...anchorFields(anchorOfRecord(d)),
        label: d.label,
        textSnippet: d.textSnippet,
        html: d.html,
      })
        .then((doc) => {
          drafts = drafts.filter((x) => x.id !== draftId);
          saveDrafts();
          return doc;
        })
        .finally(() => publishing.delete(draftId));
      publishing.set(draftId, p);
      return p;
    },
    async markSeen(threadId, stamp) {
      if (!seenReady || pendingSeen.get(threadId) === stamp) return;
      pendingSeen.set(threadId, stamp);
      ctx.changed();
      try {
        const doc = await post(stamp ? 'seen' : 'unseen', { id: threadId });
        if (pendingSeen.get(threadId) === stamp) pendingSeen.delete(threadId);
        serverSeen.apply({ collection: SEEN, event: 'update', doc });
        ctx.changed();
      } catch (err) {
        if (pendingSeen.get(threadId) === stamp) pendingSeen.delete(threadId);
        ctx.changed();
        throw err;
      }
    },
    refresh,
    watch(on) {
      if (on && watching === false) reload();
      watching = on;
      socket.want(on);
    },
    live: () => socket.open(),
    beats: () => beats.get(),
    readBeat,
  };
}
