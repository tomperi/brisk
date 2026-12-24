import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { configFromEnv } from '../src/platform/node/config';
import { nodeScreenshot } from '../src/platform/node/screenshot';

interface Call {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** A stand-in for Chrome's DevTools endpoint that records what it is asked. */
async function chrome(height: number, navigate: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const answers: Record<string, (call: Call) => unknown> = {
    'Target.createBrowserContext': () => ({ browserContextId: 'ctx' }),
    'Target.createTarget': () => ({ targetId: 'tab' }),
    'Target.attachToTarget': () => ({ sessionId: 'page' }),
    'Page.navigate': () => navigate,
    'Page.getLayoutMetrics': () => ({ cssContentSize: { height } }),
    'Page.captureScreenshot': () => ({ data: Buffer.from('jpeg').toString('base64') }),
  };
  server = createServer((_req, res) => {
    res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://elsewhere:1/devtools/browser/x' }));
  });
  new WebSocketServer({ server }).on('connection', (socket) => {
    socket.on('message', (data) => {
      const call = JSON.parse(String(data)) as Call;
      calls.push(call);
      socket.send(JSON.stringify({ id: call.id, result: answers[call.method]?.(call) ?? {} }));
      if (call.method === 'Page.navigate' && !navigate.errorText) {
        socket.send(
          JSON.stringify({
            sessionId: 'page',
            method: 'Page.lifecycleEvent',
            params: { name: 'networkAlmostIdle' },
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const shoot = nodeScreenshot(`http://127.0.0.1:${port}`);
  return { shoot: () => shoot('http://localhost:8787/s/a/', { name: 'c', value: 'v' }), calls };
}

describe('the Node screenshot browser', () => {
  it('signs in for the whole server and cuts a long page', async () => {
    const { shoot, calls } = await chrome(9000);
    expect(Buffer.from(await shoot()).toString()).toBe('jpeg');
    const params = (method: string) => calls.find((call) => call.method === method)?.params;
    expect(params('Network.setCookie')).toMatchObject({ name: 'c', path: '/', httpOnly: true });
    expect(params('Page.captureScreenshot')).toMatchObject({ clip: { width: 1440, height: 2040 } });
    expect(calls.at(-1)?.method).toBe('Target.disposeBrowserContext');
  });

  it('takes one picture at a time', async () => {
    const { shoot, calls } = await chrome(100);
    await Promise.all([shoot(), shoot()]);
    const order = calls.map((call) => call.method).filter((method) => /Context$/.test(method));
    expect(order).toEqual([
      'Target.createBrowserContext',
      'Target.disposeBrowserContext',
      'Target.createBrowserContext',
      'Target.disposeBrowserContext',
    ]);
  });

  it('reports a page that does not open, and still takes the next picture', async () => {
    const { shoot } = await chrome(100, { errorText: 'net::ERR_CONNECTION_REFUSED' });
    await expect(shoot()).rejects.toThrow('ERR_CONNECTION_REFUSED');
    await expect(shoot()).rejects.toThrow('ERR_CONNECTION_REFUSED');
  });

  it('must be named when SNAPSHOTS is on', () => {
    expect(() => configFromEnv({ SNAPSHOTS: 'on' })).toThrow('SNAPSHOT_BROWSER');
    expect(configFromEnv({ SNAPSHOTS: 'on', SNAPSHOT_BROWSER: 'http://x' }).SNAPSHOTS).toBe('on');
  });
});
