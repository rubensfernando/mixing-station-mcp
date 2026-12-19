import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';

/** A node of the parameter tree as `/console/data/paths` returns it. */
export interface PathNode {
  name: string;
  val?: string[];
  child?: Record<string, PathNode>;
}

export interface FakeState {
  appState: { topState: string; state: string; msg?: string; progress?: number };
  mixer: Record<string, unknown>;
  consoleInformation: Record<string, unknown>;
  /** Parameter values by data path, in "val" format. */
  values: Record<string, number | boolean | string>;
  /** The parameter tree served by `/console/data/paths`. */
  paths?: PathNode;
  /** `definitions2` answers by parameter path, without the `{"value": ...}` envelope. */
  definitions?: Record<string, unknown>;
  /** The `name` that `/console/data/paths/{path}` answers for a parameter (a leaf of the tree). */
  leafNames?: Record<string, string>;
  /** One metering2 entry per `"<type>:<index>"`, as captured: a bare number or an array. */
  meters?: Record<string, MeterEntry>;
  /** `/console/mixTargets`, as captured. */
  mixTargets?: unknown;
  /** `/app/mixers/available`, as captured. */
  available?: { consoles: AvailableSeries[] };
  /** `/app/network/interfaces`, as captured. */
  networkInterfaces?: { interfaces: Record<string, unknown>[] };
  /** Users the console accepts at `/console/auth/login`. The captured offline Qu-24 has none. */
  consoleUsers?: { user: string; password: string }[];
}

export interface AvailableSeries {
  consoleId: number;
  name: string;
  manufacturer?: string;
  canSearch?: boolean;
  models?: string[];
  modelEnums: { id: number; name: string }[];
  [key: string]: unknown;
}

/** A request to the app's own endpoints (`/app/...`, `/console/auth/...`). */
export interface FakeAppRequest {
  method: string;
  url: string;
  body?: unknown;
}

export type MeterEntry = number | number[];

/**
 * The path Mixing Station 3.2.4 resolves a request to: it skips empty segments and reads numeric
 * segments as numbers, so "ch.046", "ch.+46", "ch..46", and "ch.46." all reach ch.46.
 */
function appPath(raw: string): string {
  return decodeURIComponent(raw)
    .split('.')
    .filter((segment) => segment !== '')
    .map((segment) => (/^\+?\d+$/.test(segment) ? String(Number(segment)) : segment))
    .join('.');
}

export interface FakeWrite {
  path: string;
  format: string;
  value: unknown;
  fade?: number;
}

export interface FakeMixingStation {
  port: number;
  state: FakeState;
  /** Every accepted `POST /console/data/set` request, in order. */
  writes: FakeWrite[];
  /**
   * What the console applies for a requested value. Defaults to the value itself. The real console
   * quantizes levels and silently replaces enum ids it does not support with 0.
   */
  applies: (path: string, value: number | boolean | string) => number | boolean | string;
  /** Subscriptions currently open on any connection, as "<format>:<pattern>". */
  activeSubscriptions(): string[];
  /** Changes a value as someone at the console would, pushing it to matching subscriptions. */
  setValue(path: string, value: number | boolean | string): void;
  close(): Promise<void>;
  /**
   * Metering frames to send, in order, each keyed like `FakeState.meters`; the last one repeats.
   * Keys a frame leaves out come from `state.meters`. Empty: every frame is `state.meters`.
   */
  meterFrames: Record<string, MeterEntry>[];
  /** Metering subscriptions still active, on every connection. */
  meteringSubscriptions(): number;
  /** Every metering2 subscribe request: its id and how many params it asked for. */
  meteringRequests: { id: number; params: number }[];
  /** Drops every WebSocket connection, as when the app closes or the network fails. */
  dropConnections(): void;
  /** Every request to the app's own endpoints, in order. */
  appRequests: FakeAppRequest[];
}

function matches(pattern: string, path: string): boolean {
  const p = pattern.split('.');
  const s = path.split('.');
  return p.length === s.length && p.every((segment, i) => segment === '*' || segment === s[i]);
}

/** The node at a path of the tree, or undefined. */
function nodeAt(root: PathNode | undefined, path: string): PathNode | undefined {
  let node = root;
  for (const segment of path.split('.')) node = node?.child?.[segment];
  return node;
}

/** True when the tree lists the path as a parameter (a `val` entry of its parent). */
function isLeaf(root: PathNode | undefined, path: string): boolean {
  const cut = path.lastIndexOf('.');
  return cut > 0 && (nodeAt(root, path.slice(0, cut))?.val ?? []).includes(path.slice(cut + 1));
}

export interface FakeOptions {
  /**
   * Like the real app (3.2.4), a WebSocket with no frame in either direction for this long is closed
   * with 1001 "Connection Idle Timeout". The real app waits 30 s.
   */
  idleTimeoutMs?: number;
  /** How long a connection to an unreachable address takes to fail. The real app took 8 s. */
  connectTimeoutMs?: number;
  /**
   * Addresses where a console answers, with the current mixer it reports once connected. The steps
   * between `connecting` and `connected` have not been captured; the fake goes straight there.
   */
  reachable?: Record<string, Record<string, unknown>>;
  /**
   * Answers an offline start with HTTP 200 but stays idle. Seen on 3.2.4 when a start followed a
   * disconnect closely (#23, #7); not reproduced on demand since.
   */
  ignoresOfflineStart?: boolean;
}

/** A stand-in for Mixing Station Desktop's REST and WebSocket API, serving the given state. */
export async function startFakeMixingStation(
  initial: FakeState,
  { idleTimeoutMs = 30_000, connectTimeoutMs = 8_000, reachable = {}, ignoresOfflineStart = false }: FakeOptions = {},
): Promise<FakeMixingStation> {
  const state: FakeState = structuredClone(initial);
  // Like the real app (3.2.4): subscriptions are kept per connection and keyed by the exact pattern;
  // subscribing again to the same pattern replaces its format.
  const subscriptions = new Map<WebSocket, Map<string, string>>();
  const writes: FakeWrite[] = [];

  // Like the real app (3.2.4, Qu-24, X32, TF, SQ, Ui24): an enum's "norm" is its position in the
  // definition's list, from 0 to 1. Its "val" is the entry's id, except for an enum compressor ratio,
  // whose "val" is the ratio itself ("4:1" is 4, and "Inf." is 1000 on the Qu-24).
  const enumEntries = (path: string) =>
    (state.definitions?.[path] as { enums?: { id: number; name: string }[] } | undefined)?.enums;
  const entryValue = (path: string, entry: { id: number; name: string }) =>
    path.endsWith('dyn.ratio') ? (entry.name.startsWith('Inf') ? 1000 : Number.parseFloat(entry.name)) : entry.id;
  const fromNorm = (path: string, norm: number) => {
    const entries = enumEntries(path)!;
    return entryValue(path, entries[Math.round(norm * (entries.length - 1))]!);
  };
  const toNorm = (path: string, current: unknown) => {
    const entries = enumEntries(path)!;
    return entries.findIndex((entry) => entryValue(path, entry) === current) / (entries.length - 1);
  };
  let applies: FakeMixingStation['applies'] = (_path, value) => value;
  let pushValue: (path: string, value: number | boolean | string) => void = () => {};

  const appRequests: FakeAppRequest[] = [];
  let connecting: NodeJS.Timeout | undefined;
  const busy = { errorMsg: 'App state is not idle, please disconnect first' };
  const setAppState = (topState: string, appStateName: string, msg = '') => {
    state.appState = { msg, progress: 0, state: appStateName, topState };
  };

  /**
   * The app's own endpoints, as Mixing Station 3.2.4 answers them (#7). `undefined` body: HTTP 200 with
   * an empty body. Returns null for a URL that is not one of them.
   */
  const appEndpoint = (method: string, url: string, body: Record<string, unknown>): [number, unknown] | null => {
    if (method === 'GET' && url === '/app/mixers/available') return [200, state.available];
    // With no mixer open, the current mixer is an empty answer, not an error.
    if (method === 'GET' && url === '/app/mixers/current') return [200, state.appState.topState === 'connected' ? state.mixer : undefined];
    if (method === 'GET' && url === '/app/mixers/searchResults') return [200, { results: [] }];
    if (method === 'GET' && url === '/app/network/interfaces') return [200, state.networkInterfaces];
    // An interface name the app does not know is ignored, with the list as the answer.
    if (method === 'POST' && url === '/app/network/interfaces/primary') return [200, state.networkInterfaces];
    if (method === 'POST' && url === '/app/save') return [200, undefined];
    if (method === 'POST' && url === '/app/mixers/disconnect') {
      clearTimeout(connecting);
      setAppState('idle', 'idle');
      return [200, undefined];
    }
    if (method === 'POST' && url === '/app/mixers/offline') {
      if (state.appState.topState !== 'idle') return [400, busy];
      if (ignoresOfflineStart) return [200, undefined];
      const series = state.available!.consoles.find((c) => c.consoleId === body.consoleId)!;
      const model = series.modelEnums.find((m) => m.id === body.modelId)!;
      state.mixer = { ...series, currentModelId: model.id, currentModel: model.name, hs: false };
      setAppState('connected', 'connected');
      return [200, undefined];
    }
    if (method === 'POST' && url === '/app/mixers/search') {
      if (state.appState.topState !== 'idle') return [400, busy];
      setAppState('connecting', 'searching');
      return [200, undefined];
    }
    if (method === 'POST' && url === '/app/mixers/connect') {
      if (state.appState.topState !== 'idle' && state.appState.state !== 'searching') {
        return [400, { errorMsg: 'App state is not idle or searching, please disconnect first' }];
      }
      const ip = String(body.ip);
      setAppState('connecting', 'connecting', ip);
      const mixer = reachable[ip];
      connecting = setTimeout(
        () => {
          if (mixer) {
            state.mixer = mixer;
            setAppState('connected', 'connected');
          } else setAppState('connecting', 'connectionLost', 'Could not connect: Connect timed out');
        },
        mixer ? 20 : connectTimeoutMs,
      );
      return [200, undefined];
    }
    if (method === 'POST' && url === '/console/auth/login') {
      const users = state.consoleUsers ?? [];
      return [200, { success: users.some((u) => u.user === body.user && u.password === body.password) }];
    }
    const select = /^\/app\/ui\/selectedChannel\/(.+)$/.exec(url);
    if (method === 'GET' && select) {
      if (state.appState.topState !== 'connected') return [500, { errorMsg: 'No mixer connected' }];
      const index = Number(decodeURIComponent(select[1]!));
      const total = (state.consoleInformation as { totalChannels: number }).totalChannels;
      if (!Number.isInteger(index)) return [400, { errorMsg: 'Channel not found' }];
      if (index < 0 || index >= total) return [400, { errorMsg: 'Index out of bounds' }];
      const named = state.values[`ch.${index}.cfg.name`];
      return [200, { genericName: `Ch ${index + 1}`, name: named || `Ch ${index + 1}`, index }];
    }
    return null;
  };

  const http: Server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const notFound = () => send(404, { errorMsg: 'No data found at path' });
    const url = req.url ?? '';
    if (url.startsWith('/app/') && url !== '/app/state' || url.startsWith('/console/auth/')) {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
        appRequests.push({ method: req.method ?? 'GET', url, ...(body !== undefined ? { body } : {}) });
        const answer = appEndpoint(req.method ?? 'GET', url, body ?? {});
        return answer ? send(answer[0], answer[1]) : notFound();
      });
      return;
    }
    const set = /^\/console\/data\/set\/(.+)\/(val|norm)$/.exec(url);
    if (req.method === 'POST' && set) {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        if (state.appState.topState !== 'connected') return send(500, { errorMsg: 'No mixer connected' });
        const path = appPath(set[1]!);
        const body = JSON.parse(raw || '{}') as { value?: number | boolean | string | null; fade?: number };
        // Like the real app (3.2.4): a branch, an unknown path, and a missing value are rejected.
        if (nodeAt(state.paths, path)) return send(404, { errorMsg: 'Path exists has no value assigned' });
        if (!(path in state.values)) return notFound();
        if (body.value === undefined || body.value === null) return send(400, { errorMsg: "Value can't be null" });
        writes.push({ path, format: set[2]!, value: body.value, ...(body.fade !== undefined ? { fade: body.fade } : {}) });
        const enumNorm = set[2] === 'norm' && enumEntries(path);
        const requested = enumNorm ? fromNorm(path, Number(body.value)) : body.value;
        const applied = applies(path, requested);
        pushValue(path, applied);
        // During a fade the real app answers the target value.
        return send(200, { fade: 0, format: set[2], value: enumNorm ? toNorm(path, applied) : applied });
      });
      return;
    }
    if (req.method !== 'GET') return send(405, { errorMsg: 'Method not allowed' });
    if (url === '/app/state') return send(200, state.appState);
    if (state.appState.topState !== 'connected') return send(500, { errorMsg: 'No mixer connected' });
    if (url === '/console/information') return send(200, state.consoleInformation);
    if (url === '/console/mixTargets') return state.mixTargets ? send(200, state.mixTargets) : notFound();
    if (url === '/console/data/paths') return state.paths ? send(200, state.paths) : notFound();

    const subtree = /^\/console\/data\/paths\/(.+)$/.exec(url);
    if (subtree) {
      const path = appPath(subtree[1]!);
      const node = nodeAt(state.paths, path);
      if (node) return send(200, node);
      const leafName = state.leafNames?.[path];
      return leafName !== undefined ? send(200, { name: leafName }) : notFound();
    }

    const definition = /^\/console\/data\/definitions2\/(.+)$/.exec(url);
    if (definition) {
      const path = appPath(definition[1]!);
      if (nodeAt(state.paths, path)) return send(200, { node: {} });
      const value = state.definitions?.[path];
      return value !== undefined && isLeaf(state.paths, path) ? send(200, { value }) : notFound();
    }

    const value = /^\/console\/data\/get\/(.+)\/(val|norm)$/.exec(url);
    const valuePath = value && appPath(value[1]!);
    if (valuePath && valuePath in state.values) {
      const current = state.values[valuePath]!;
      const answer = value[2] === 'norm' && enumEntries(valuePath) ? toNorm(valuePath, current) : current;
      return send(200, { fade: 0, format: value[2], value: answer });
    }
    return notFound();
  });

  const idleTimers = new Map<WebSocket, NodeJS.Timeout>();
  const traffic = (socket: WebSocket) => {
    clearTimeout(idleTimers.get(socket));
    idleTimers.set(
      socket,
      setTimeout(() => socket.close(1001, 'Connection Idle Timeout'), idleTimeoutMs),
    );
  };
  // Like the real app (3.2.4, Qu-24): a "norm" subscription to an enum answers its position, as REST does.
  const push = (socket: WebSocket, path: string, format: string, value: unknown) => {
    traffic(socket);
    const answer = format === 'norm' && enumEntries(path) ? toNorm(path, value) : value;
    socket.send(JSON.stringify({ path: `/console/data/get/${path}`, method: 'GET', body: { fade: 0, format, value: answer } }));
  };

  const wss = new WebSocketServer({ server: http });
  let meterFrames: Record<string, MeterEntry>[] = [];
  const metering = new Map<WebSocket, Map<number, { params: { type: number; index: number }[]; sent: number }>>();
  const meterTimers = new Map<WebSocket, NodeJS.Timeout>();
  const meteringRequests: { id: number; params: number }[] = [];
  // Like the real app (3.2.4): frames arrive on /console/metering2/<id> as {"v": [...]}, one entry per
  // param; an index past the channels gives [], and an RTA the console lacks (TF1) is left out.
  const meterFrame = (sent: number, params: { type: number; index: number }[]) => {
    const frame = { ...state.meters, ...(meterFrames[Math.min(sent, meterFrames.length - 1)] ?? {}) };
    return params.flatMap(({ type, index }) => {
      const entry = frame[`${type}:${index}`];
      if (entry !== undefined) return [entry];
      return type === 10 ? [] : [[]];
    });
  };
  // The metering interval is shared by the whole connection: the last subscription sets it.
  const restartMetering = (socket: WebSocket, intervalMs: number) => {
    clearInterval(meterTimers.get(socket));
    const mine = metering.get(socket)!;
    if (mine.size === 0) return;
    const timer = setInterval(() => {
      for (const [id, subscription] of mine) {
        if (socket.readyState !== socket.OPEN) return;
        traffic(socket);
        const entries = meterFrame(subscription.sent++, subscription.params);
        // With a single param, "v" is that param's entry itself, even a bare number, not a list of entries.
        const v = subscription.params.length === 1 ? (entries[0] ?? []) : entries;
        socket.send(JSON.stringify({ path: `/console/metering2/${id}`, body: { v } }));
      }
    }, Math.min(1000, Math.max(30, intervalMs)));
    meterTimers.set(socket, timer);
  };

  wss.on('connection', (socket) => {
    const mine = new Map<string, string>();
    subscriptions.set(socket, mine);
    metering.set(socket, new Map());
    traffic(socket);
    socket.on('ping', () => traffic(socket));
    socket.on('close', () => {
      clearTimeout(idleTimers.get(socket));
      clearInterval(meterTimers.get(socket));
      subscriptions.delete(socket);
      metering.delete(socket);
    });
    socket.on('message', (raw) => {
      traffic(socket);
      const message = JSON.parse(raw.toString()) as { path: string; method: string; body: { path: string; format: string } };
      const reply = (body: unknown, error: string | null = null) =>
        socket.send(JSON.stringify({ path: message.path, method: message.method, body, error }));

      if (message.path === '/console/data/subscribe') {
        const { path: pattern, format } = message.body;
        // Never acknowledged: only the values arrive, on /console/data/get/<path> with the format in the body.
        // A path that an earlier pattern of this connection already covers gets no second value.
        const covered = (path: string) => [...mine.keys()].some((other) => matches(other, path));
        const fresh = Object.entries(state.values).filter(([path]) => matches(pattern, path) && !covered(path));
        mine.set(pattern, format);
        for (const [path, value] of fresh) push(socket, path, format, value);
      } else if (message.path === '/console/data/unsubscribe') {
        // Only the exact pattern used to subscribe removes a subscription.
        mine.delete(message.body.path);
      } else if (message.path === '/console/metering2/subscribe') {
        // Not acknowledged. An empty params list clears the subscription.
        const body = message.body as unknown as { id: number; interval: number; params: { type: number; index: number }[] };
        const subscriptionsOf = metering.get(socket)!;
        meteringRequests.push({ id: body.id, params: body.params.length });
        if (body.params.length === 0) subscriptionsOf.delete(body.id);
        else subscriptionsOf.set(body.id, { params: body.params, sent: 0 });
        restartMetering(socket, body.interval);
      } else if (message.path === '/console/metering/unsubscribe') {
        // Not acknowledged.
        metering.get(socket)!.delete((message.body as unknown as { id: number }).id);
      } else {
        reply(null, `Unknown path ${message.path}`);
      }
    });
  });

  const setValue = (path: string, value: number | boolean | string) => {
    state.values[path] = value;
    // One update per connection, even when several of its patterns match the path.
    for (const [socket, mine] of subscriptions) {
      const match = [...mine].find(([pattern]) => matches(pattern, path));
      if (match) push(socket, path, match[1], value);
    }
  };
  pushValue = setValue;

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    get meterFrames() {
      return meterFrames;
    },
    set meterFrames(frames) {
      meterFrames = frames;
    },
    meteringRequests,
    appRequests,
    dropConnections() {
      for (const client of wss.clients) client.terminate();
    },
    meteringSubscriptions() {
      return [...metering.values()].reduce((total, mine) => total + mine.size, 0);
    },
    writes,
    get applies() {
      return applies;
    },
    set applies(fn) {
      applies = fn;
    },
    port: (http.address() as AddressInfo).port,
    state,
    activeSubscriptions: () =>
      [...subscriptions.values()].flatMap((mine) => [...mine].map(([pattern, format]) => `${format}:${pattern}`)),
    setValue,
    close: async () => {
      clearTimeout(connecting);
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
