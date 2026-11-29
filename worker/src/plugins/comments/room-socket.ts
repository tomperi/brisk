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
  | { kind: 'open'; ws: WebSocket }
  | { kind: 'waiting'; timer: ReturnType<typeof setTimeout> }
  | { kind: 'stopped' };

const FIRST_DELAY = 500;
const MAX_DELAY = 15_000;
const MAX_FAILED_DIALS = 3;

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
    dial(0, FIRST_DELAY);
  };

  const dial = (failed: number, delay: number) => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/ws?site=${encodeURIComponent(site)}`);
    state = { kind: 'connecting', ws };
    ws.onopen = () => {
      state = { kind: 'open', ws };
      for (const collection of collections) ws.send(JSON.stringify({ t: 'db:sub', collection }));
      on.opened();
    };
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as { t: string } & RoomEvent;
      if (msg.t === 'db') on.event(msg);
    };
    ws.onclose = () => {
      if (state.kind === 'open') return wait(0, FIRST_DELAY);
      // Closing before it ever opens means the server refuses this socket (signed out, say).
      if (failed + 1 < MAX_FAILED_DIALS) return wait(failed + 1, delay);
      state = { kind: 'stopped' };
      document.addEventListener('visibilitychange', onVisible);
    };
  };

  const wait = (failed: number, delay: number) => {
    const timer = setTimeout(() => dial(failed, Math.min(delay * 2, MAX_DELAY)), delay);
    state = { kind: 'waiting', timer };
  };

  return {
    want(wanted) {
      if (wanted) {
        if (state.kind === 'idle') dial(0, FIRST_DELAY);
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
