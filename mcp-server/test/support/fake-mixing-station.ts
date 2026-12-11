import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';

export interface FakeState {
  appState: { topState: string; state: string; msg?: string; progress?: number };
  mixer: Record<string, unknown>;
  consoleInformation: Record<string, unknown>;
  /** Parameter values by data path, in "val" format. */
  values: Record<string, number | boolean | string>;
}

export interface FakeMixingStation {
  port: number;
  state: FakeState;
  /** Subscriptions currently open, as "<format>:<pattern>". */
  activeSubscriptions(): string[];
  close(): Promise<void>;
}

function matches(pattern: string, path: string): boolean {
  const p = pattern.split('.');
  const s = path.split('.');
  return p.length === s.length && p.every((segment, i) => segment === '*' || segment === s[i]);
}

/** A stand-in for Mixing Station Desktop's REST and WebSocket API, serving the given state. */
export async function startFakeMixingStation(initial: FakeState): Promise<FakeMixingStation> {
  const state: FakeState = structuredClone(initial);
  const subscriptions = new Set<string>();

  const http: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = req.url ?? '';
    if (req.method !== 'GET') return send(405, { errorMsg: 'Method not allowed' });
    if (url === '/app/state') return send(200, state.appState);
    if (state.appState.topState !== 'connected') return send(500, { errorMsg: 'No mixer connected' });
    if (url === '/app/mixers/current') return send(200, state.mixer);
    if (url === '/console/information') return send(200, state.consoleInformation);
    const value = /^\/console\/data\/get\/(.+)\/(val|norm)$/.exec(url);
    if (value && value[1]! in state.values) return send(200, { fade: 0, format: value[2], value: state.values[value[1]!] });
    return send(404, { errorMsg: 'No data found at path' });
  });

  const wss = new WebSocketServer({ server: http });
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as { path: string; method: string; body: { path: string; format: string } };
      const reply = (body: unknown, error: string | null = null) =>
        socket.send(JSON.stringify({ path: message.path, method: message.method, body, error }));

      if (message.path === '/console/data/subscribe') {
        const { path: pattern, format } = message.body;
        // Like the real app (3.2.4), a subscription is never acknowledged: only the values arrive,
        // on /console/data/get/<path> with the format in the body, not in the path.
        subscriptions.add(`${format}:${pattern}`);
        for (const [path, value] of Object.entries(state.values)) {
          if (!matches(pattern, path)) continue;
          socket.send(JSON.stringify({ path: `/console/data/get/${path}`, method: 'GET', body: { fade: 0, format, value } }));
        }
      } else if (message.path === '/console/data/unsubscribe') {
        subscriptions.delete(`${message.body.format}:${message.body.path}`);
      } else {
        reply(null, `Unknown path ${message.path}`);
      }
    });
  });

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    port: (http.address() as AddressInfo).port,
    state,
    activeSubscriptions: () => [...subscriptions],
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
