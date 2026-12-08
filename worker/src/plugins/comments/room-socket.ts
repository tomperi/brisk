import type { StoredDoc } from './threads';

export type RoomEvent =
  | { collection: string; event: 'create' | 'update'; doc: StoredDoc }
  | { collection: string; event: 'delete'; id: string };

export interface RoomSocket {
  /** Wanted: dial and stay open. Not wanted: close. Asking twice is a no-op. */
  want(on: boolean): void;
  open(): boolean;
}

type State =
  | { kind: 'idle' }
  | { kind: 'connecting'; ws: WebSocket }
  | { kind: 'open'; ws: WebSocket; since: number }
  | { kind: 'waiting'; timer: ReturnType<typeof setTimeout> }
  | { kind: 'stopped'; resume: Backoff };

/** The wait before the next dial, and how many dials in a row never opened; null
 *  once one has opened since `want(true)`, as from then on a close is an outage. */
type Backoff = { delay: number; refused: number | null };

const FIRST_DELAY = 500;
const MAX_DELAY = 15_000;
const MAX_REFUSED = 3;
/** An open shorter than this counts as a failed dial. */
const STABLE_OPEN = 10_000;
const FRESH: Backoff = { delay: FIRST_DELAY, refused: 0 };

/** One socket to a site's room, as in docs/realtime-protocol.md. Subscribes to
 *  `collections` on every open; `opened` fires after each open. */
export function roomSocket(
  site: string,
  collections: readonly string[],
  on: { event: (e: RoomEvent) => void; opened: () => void },
): RoomSocket {
  let state: State = { kind: 'idle' };

  const onVisible = () => {
    if (document.visibilityState !== 'visible' || state.kind !== 'stopped') return;
    document.removeEventListener('visibilitychange', onVisible);
    dial(state.resume);
  };
  const stop = (resume: Backoff) => {
    state = { kind: 'stopped', resume };
    document.addEventListener('visibilitychange', onVisible);
  };

  const dial = (b: Backoff) => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/ws?site=${encodeURIComponent(site)}`);
    state = { kind: 'connecting', ws };
    ws.onopen = () => {
      state = { kind: 'open', ws, since: Date.now() };
      for (const collection of collections) ws.send(JSON.stringify({ t: 'db:sub', collection }));
      on.opened();
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as { t: string } & RoomEvent;
      if (msg.t === 'db') on.event(msg);
    };
    ws.onclose = () => {
      if (state.kind === 'open' && Date.now() - state.since >= STABLE_OPEN)
        return wait({ delay: FIRST_DELAY, refused: null });
      if (state.kind === 'open' || b.refused === null) return wait({ ...b, refused: null });
      // Never open since `want(true)`: the server refuses this socket (signed out, say).
      if (b.refused + 1 < MAX_REFUSED) return wait({ ...b, refused: b.refused + 1 });
      stop(FRESH);
    };
  };

  const wait = (b: Backoff) => {
    const timer = setTimeout(() => {
      if (document.visibilityState === 'visible')
        dial({ ...b, delay: Math.min(b.delay * 2, MAX_DELAY) });
      else stop({ ...b, delay: FIRST_DELAY });
    }, b.delay);
    state = { kind: 'waiting', timer };
  };

  return {
    want(wanted) {
      if (wanted) {
        if (state.kind === 'idle') dial(FRESH);
        return;
      }
      if (state.kind === 'connecting' || state.kind === 'open') {
        state.ws.onclose = null;
        state.ws.close();
      } else if (state.kind === 'waiting') clearTimeout(state.timer);
      else if (state.kind === 'stopped')
        document.removeEventListener('visibilitychange', onVisible);
      state = { kind: 'idle' };
    },
    open: () => state.kind === 'open',
  };
}
