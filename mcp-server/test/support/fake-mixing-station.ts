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
  /** `/app/presets/scopes`, as captured. */
  scopes?: unknown;
  /** A scene `/app/presets/scenes/create` answered, as captured; the fake fills in the current faders. */
  scene?: PresetBody;
  /** A channel preset `/app/presets/channel/create` answered, as captured. */
  channelPreset?: PresetBody;
  /** The `msg` of `/app/presets/lastError`. No captured recall filled it; the shape is the OpenAPI's. */
  lastRecallError?: string;
}

/** The parts of a captured scene or channel preset the fake reads and changes. */
type ChannelData = { main?: { generic?: Record<string, unknown> } };
type PresetBody = {
  data: ChannelData & { ch?: { ref: { type: number; offset: number }; data: ChannelData }[] };
  [key: string]: unknown;
};

/** A request to the app's own endpoints (`/app/...`). */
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
  /** Every request to the app's preset endpoints, in order. */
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
}

/** A stand-in for Mixing Station Desktop's REST and WebSocket API, serving the given state. */
export async function startFakeMixingStation(
  initial: FakeState,
  { idleTimeoutMs = 30_000 }: FakeOptions = {},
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
  let recall: { state: string; progress: number } | undefined;
  let recallDone: NodeJS.Timeout | undefined;

  // Like the app (3.2.4, Qu-24): a channel is its type number plus its offset among the channels with that
  // type number, in order ("St Mix 1" is type 4, offset 4, after Mix 1-4).
  const channelTypes = () => (state.consoleInformation as { channelTypes: { type: number; offset: number; count: number }[] }).channelTypes;
  const indexOf = ({ type, offset }: { type: number; offset: number }) => {
    let seen = 0;
    for (const t of channelTypes().filter((c) => c.type === type)) {
      if (offset < seen + t.count) return t.offset + offset - seen;
      seen += t.count;
    }
    return undefined;
  };
  const fader = (index: number) => state.values[`ch.${index}.mix.lvl`];
  const withFader = (data: ChannelData, level: unknown): ChannelData => ({ ...data, main: { ...data.main, generic: { ...data.main?.generic, 'mix.lvl': level } } });
  const recallStarted = () => {
    clearTimeout(recallDone);
    recall = { state: 'loading', progress: 48 };
    recallDone = setTimeout(() => (recall = { state: 'idle', progress: 0 }), 30);
  };

  /** The preset endpoints, as Mixing Station 3.2.4 answered them on an offline Qu-24 (#6). The fake models faders only. */
  const presetEndpoint = (method: string, url: string, body: Record<string, unknown> | undefined): [number, unknown] | null => {
    if (method === 'GET' && url === '/app/presets/scopes') return [200, state.scopes];
    if (method === 'GET' && url === '/app/presets/state') return [200, recall ?? { progress: 0 }];
    if (method === 'GET' && url === '/app/presets/lastError') return [200, state.lastRecallError ? { msg: state.lastRecallError } : {}];
    if (method === 'POST' && url === '/app/presets/scenes/create') {
      const scene = state.scene!;
      const ch = scene.data.ch!.map((c) => ({ ...c, data: withFader(c.data, fader(indexOf(c.ref)!)) }));
      return [200, { ...scene, data: { ...scene.data, ch } }];
    }
    if (method === 'POST' && url === '/app/presets/scenes/apply') {
      const scene = body as PresetBody | undefined;
      if (!scene?.data) return [500, { errorMsg: 'Server error: Cannot invoke "blob.bs.c.c(String, int)" because "<parameter1>" is null' }];
      // With no channel scopes the whole scene is recalled; levels are applied as saved, above any ceiling.
      for (const c of scene.data.ch ?? []) {
        const level = c.data.main?.generic?.['mix.lvl'];
        const index = indexOf(c.ref);
        if (typeof level === 'number' && index !== undefined) state.values[`ch.${index}.mix.lvl`] = level;
      }
      recallStarted();
      return [200, undefined];
    }
    if (method === 'POST' && url === '/app/presets/channel/create') {
      const src = (body as { src: { type: number; offset: number } }).src;
      const preset = state.channelPreset!;
      return [200, { ...preset, scope: body!.scope, channel: src, data: withFader(preset.data, fader(indexOf(src)!)) }];
    }
    if (method === 'POST' && url === '/app/presets/channel/apply') {
      const { data, scope, channel } = body as { data: ChannelData; scope: number; channel: { type: number; offset: number } };
      const index = indexOf(channel);
      if (index === undefined) return [500, { errorMsg: 'Server error: null' }];
      // Bit 8 is the "Main" section, which holds the fader.
      const level = data.main?.generic?.['mix.lvl'];
      if ((scope & (1 << 8)) !== 0 && typeof level === 'number') state.values[`ch.${index}.mix.lvl`] = level;
      recallStarted();
      return [200, undefined];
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
    if (url.startsWith('/app/presets/')) {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
        appRequests.push({ method: req.method ?? 'GET', url, ...(body !== undefined ? { body } : {}) });
        if (state.appState.topState !== 'connected') return send(500, { errorMsg: 'No mixer connected' });
        const answer = presetEndpoint(req.method ?? 'GET', url, body);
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
    if (url === '/app/mixers/current') return send(200, state.mixer);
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
      clearTimeout(recallDone);
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
