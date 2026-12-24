import { WebSocket } from 'ws';
import type { Platform, ScreenshotCookie } from '../types';
import { MAX_HEIGHT, SHOT_CSS, VIEWPORT } from '../screenshot-page';

const LOAD_MS = 10_000;
const TOTAL_MS = 30_000;

type Params = Record<string, unknown>;
interface Message {
  id?: number;
  sessionId?: string;
  method?: string;
  params?: Params;
  result?: Params;
  error?: { message: string };
}

/** A DevTools connection to a running Chrome: just the calls a screenshot needs. */
class DevTools {
  private lastId = 0;
  private readonly pending = new Map<
    number,
    { resolve: (result: Params) => void; reject: (err: Error) => void }
  >();
  private readonly listeners = new Set<(message: Message) => void>();

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as Message;
      const call = message.id === undefined ? undefined : this.pending.get(message.id);
      if (!call) return this.listeners.forEach((listener) => listener(message));
      this.pending.delete(message.id!);
      if (message.error) call.reject(new Error(`browser: ${message.error.message}`));
      else call.resolve(message.result ?? {});
    });
    socket.on('error', () => this.fail());
    socket.on('close', () => this.fail());
  }

  static async connect(browserUrl: string): Promise<DevTools> {
    const res = await fetch(new URL('/json/version', browserUrl), {
      signal: AbortSignal.timeout(5_000),
    }).catch(() => {
      throw new Error(`no browser answers at ${browserUrl} (SNAPSHOT_BROWSER)`);
    });
    if (!res.ok) throw new Error(`the browser at ${browserUrl} answered ${res.status}`);
    const { webSocketDebuggerUrl } = (await res.json()) as { webSocketDebuggerUrl: string };
    const address = new URL(webSocketDebuggerUrl);
    address.host = new URL(browserUrl).host;
    const socket = new WebSocket(address, { handshakeTimeout: 5_000 });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return new DevTools(socket);
  }

  private fail(): void {
    for (const { reject } of this.pending.values()) reject(new Error('the browser went away'));
    this.pending.clear();
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<Params> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('the browser went away'));
    }
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  listen(listener: (message: Message) => void): void {
    this.listeners.add(listener);
  }

  /** Resolves true on the page's lifecycle event, false after `ms`. */
  lifecycle(name: string, sessionId: string, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (seen: boolean): void => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(seen);
      };
      const listener = (message: Message): void => {
        if (
          message.sessionId === sessionId &&
          message.method === 'Page.lifecycleEvent' &&
          message.params?.name === name
        ) {
          done(true);
        }
      };
      const timer = setTimeout(() => done(false), ms);
      this.listeners.add(listener);
    });
  }

  close(): void {
    this.socket.terminate();
  }
}

async function shoot(
  browserUrl: string,
  url: string,
  cookie: () => Promise<ScreenshotCookie>,
): Promise<ArrayBuffer> {
  const browser = await DevTools.connect(browserUrl);
  const deadline = setTimeout(() => browser.close(), TOTAL_MS);
  try {
    // Chrome drops the context, its tab and its cookies when this connection
    // ends, which also stops a page that hangs.
    const { browserContextId } = await browser.send('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    const { targetId } = await browser.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const session = (await browser.send('Target.attachToTarget', { targetId, flatten: true }))
      .sessionId as string;
    const page = (method: string, params?: Params) => browser.send(method, params, session);

    let status = 0;
    browser.listen(({ sessionId, method, params }) => {
      if (sessionId !== session) return;
      // An alert() would block the page until someone answers it.
      if (method === 'Page.javascriptDialogOpening') {
        page('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      }
      if (
        method === 'Network.responseReceived' &&
        params?.type === 'Document' &&
        params.frameId === targetId
      ) {
        status = (params.response as { status: number }).status;
      }
    });

    await page('Page.enable');
    await page('Network.enable');
    await page('Emulation.setDeviceMetricsOverride', {
      ...VIEWPORT,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await page('Network.setCookie', { ...(await cookie()), url, path: '/', httpOnly: true });
    await page('Page.setLifecycleEventsEnabled', { enabled: true });
    // A page that never goes quiet (a poll, an open stream) is shot as it is.
    const quiet = browser.lifecycle('networkAlmostIdle', session, LOAD_MS);
    const navigation = page('Page.navigate', { url });
    navigation.catch(() => {}); // a server that never answers leaves this open
    const early = await Promise.race([navigation, quiet]);
    if (typeof early === 'object' && early.errorText) {
      throw new Error(`could not open ${url}: ${String(early.errorText)}`);
    }
    await quiet;
    if (status >= 400) throw new Error(`${url} answered ${status}`);

    const css = JSON.stringify(SHOT_CSS);
    await page('Runtime.evaluate', {
      expression: `document.head.append(Object.assign(document.createElement('style'),{textContent:${css}}))`,
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { cssContentSize } = (await page('Page.getLayoutMetrics')) as {
      cssContentSize: { height: number };
    };
    const height = Math.min(
      MAX_HEIGHT,
      Math.max(VIEWPORT.height, Math.ceil(cssContentSize.height)),
    );
    const { data } = await page('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 75,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: VIEWPORT.width, height, scale: 1 },
    });
    return new Uint8Array(Buffer.from(data as string, 'base64')).buffer;
  } finally {
    clearTimeout(deadline);
    browser.close();
  }
}

/** Screenshots from a headless Chrome at `browserUrl` (its DevTools address).
 *  One page at a time, so a burst of deploys cannot fill the browser's memory. */
export function nodeScreenshot(browserUrl: string): NonNullable<Platform['screenshot']> {
  let last: Promise<unknown> = Promise.resolve();
  return (url, cookie) => {
    const picture = last.then(() => shoot(browserUrl, url, cookie));
    last = picture.catch(() => {});
    return picture;
  };
}
