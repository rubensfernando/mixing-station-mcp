import WebSocket from 'ws';
import type { Config } from '../config.js';
import { MixingStationError, unreachableError } from '../errors.js';
import type { ParameterValue, SocketMessage } from './types.js';

const VALUE_PREFIX = '/console/data/get/';

export type ValueFormat = 'val' | 'norm';

export interface ReadManyOptions {
  format?: ValueFormat;
  /** Resolve once no new value has arrived for this long after the last one. */
  quietMs?: number;
}

export interface WatchOptions {
  format?: ValueFormat;
  /**
   * Exact paths to watch in "norm" whatever the format, such as enums. They are subscribed before the
   * patterns: Mixing Station sends a path only on the first subscription of a connection that covers it.
   */
  normPaths?: readonly string[];
  /** How long to record updates after the current values have arrived. */
  durationMs: number;
}

export interface WatchResult {
  /** Values when the watch started. */
  initial: Map<string, ParameterValue>;
  /** Every update received during the watch, in order. */
  updates: { path: string; value: ParameterValue }[];
}

/** One `metering2` request item: type 1 is a channel with its dynamics, type 10 the RTA. */
export interface MeterParam {
  type: number;
  index: number;
}

/** One entry of a metering frame: a bare number for one value, or an array. */
export type MeterEntry = number | number[];

const METER_PREFIX = '/console/metering2/';

/** One subscription: a pattern and the format its values arrive in. */
interface Subscription {
  path: string;
  format: ValueFormat;
}

interface Collector {
  subscriptions: { pattern: string[]; format: ValueFormat }[];
  onValue: (path: string, value: ParameterValue) => void;
}

/** True when a concrete data path matches a pattern where `*` stands for exactly one segment. */
export function matchesPattern(patternSegments: readonly string[], path: string): boolean {
  const segments = path.split('.');
  return (
    segments.length === patternSegments.length &&
    patternSegments.every((segment, i) => segment === '*' || segment === segments[i])
  );
}

/**
 * WebSocket client for Mixing Station. Opens lazily, reopens on the next call after a drop,
 * and serializes bulk reads so their subscriptions never overlap.
 */
export class MixingStationSocket {
  private socket: WebSocket | undefined;
  private opening: Promise<WebSocket> | undefined;
  private readonly collectors = new Set<Collector>();
  private readonly meterListeners = new Map<number, (v: unknown) => void>();
  private nextMeterId = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  /**
   * @param keepAliveMs How often to ping. Mixing Station closes a WebSocket that carries no frame in
   * either direction for 30 s, even in the middle of a watch.
   */
  constructor(
    private readonly config: Config,
    private readonly keepAliveMs = 10_000,
  ) {}

  get url(): string {
    return `ws://${this.config.host}:${this.config.port}`;
  }

  /**
   * Reads every parameter matching one or more patterns such as `ch.*.mix.lvl`: Mixing Station
   * sends the current values when a subscription starts. The subscriptions are removed before
   * this resolves. Patterns that match nothing resolve empty after the timeout.
   */
  readMany(patterns: string | readonly string[], options: ReadManyOptions = {}): Promise<Map<string, ParameterValue>> {
    const list = [...new Set(typeof patterns === 'string' ? [patterns] : patterns)];
    return this.enqueue(() => this.collect(list, options.format ?? 'val', options.quietMs ?? 150));
  }

  /**
   * Subscribes to the patterns, takes the values Mixing Station sends first as the starting point,
   * then records every update for `durationMs`. The subscriptions are removed before this resolves.
   * Other reads wait until the watch ends.
   */
  watch(patterns: readonly string[], options: WatchOptions): Promise<WatchResult> {
    const list = [...new Set(patterns)];
    return this.enqueue(async () => {
      const format = options.format ?? 'val';
      const latest = new Map<string, ParameterValue>();
      const updates: WatchResult['updates'] = [];
      let initial: Map<string, ParameterValue> | undefined;
      const settle = this.settler();
      const onValue = (path: string, value: ParameterValue) => {
        if (initial) updates.push({ path, value });
        else settle.poke();
        latest.set(path, value);
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        const subscriptions: Subscription[] = [
          ...(options.normPaths ?? []).map((path) => ({ path, format: 'norm' as const })),
          ...list.map((path) => ({ path, format })),
        ];
        const open = await this.subscribed(subscriptions, onValue, async (lost) => {
          await Promise.race([settle.done, lost]);
          initial = new Map(latest);
          if (initial.size === 0) return;
          await Promise.race([new Promise((resolve) => (timer = setTimeout(resolve, options.durationMs))), lost]);
        });
        if (!open) throw new MixingStationError('The connection to Mixing Station was lost during the watch. Try again.');
      } finally {
        clearTimeout(timer);
        settle.dispose();
      }
      return { initial: initial ?? new Map(), updates };
    });
  }

  /**
   * Subscribes to metering, one subscription per group, records every frame for `durationMs`, and
   * removes the subscriptions before resolving, also on failure. Answers the frames of each group,
   * each frame holding one entry per param. Runs alone: the metering interval is global per client.
   */
  meter(groups: readonly MeterParam[][], options: { intervalMs: number; durationMs: number }): Promise<MeterEntry[][][]> {
    return this.enqueue(async () => {
      const socket = await this.open();
      const ids = groups.map(() => this.nextMeterId++);
      const frames: MeterEntry[][][] = groups.map(() => []);
      // With a single param, Mixing Station sends that param's entry itself as "v", not a list of entries.
      ids.forEach((id, i) =>
        this.meterListeners.set(id, (v) => frames[i]!.push(groups[i]!.length === 1 ? [v as MeterEntry] : (v as MeterEntry[]))),
      );
      let onClose!: () => void;
      const lost = new Promise<'lost'>((resolve) => (onClose = () => resolve('lost')));
      socket.once('close', onClose);
      let timer: NodeJS.Timeout | undefined;
      try {
        groups.forEach((params, i) =>
          this.send(socket, '/console/metering2/subscribe', { id: ids[i], interval: options.intervalMs, binary: false, params }),
        );
        const ended = await Promise.race([new Promise<'done'>((resolve) => (timer = setTimeout(() => resolve('done'), options.durationMs))), lost]);
        if (ended === 'lost') throw new MixingStationError('The connection to Mixing Station was lost during the meter sample. Try again.');
      } finally {
        clearTimeout(timer);
        socket.off('close', onClose);
        for (const id of ids) {
          this.meterListeners.delete(id);
          if (socket.readyState === WebSocket.OPEN) this.send(socket, '/console/metering/unsubscribe', { id });
        }
      }
      return frames;
    });
  }

  /**
   * Mixing Station never acknowledges a subscription, so the current values are complete once the
   * first one has arrived and then none for `quietMs`, or after the timeout when none arrives.
   */
  private settler(quietMs = 150) {
    let quietTimer: NodeJS.Timeout | undefined;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const overall = setTimeout(finish, this.config.timeoutMs);
    return {
      done,
      poke() {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, quietMs);
      },
      dispose() {
        clearTimeout(quietTimer);
        clearTimeout(overall);
      },
    };
  }

  /** Runs one task at a time, so subscriptions of different calls never overlap. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  close(): void {
    this.closed = true;
    this.socket?.close();
    this.socket = undefined;
  }

  private async collect(
    patterns: readonly string[],
    format: ValueFormat,
    quietMs: number,
  ): Promise<Map<string, ParameterValue>> {
    const values = new Map<string, ParameterValue>();
    const settle = this.settler(quietMs);
    const onValue = (path: string, value: ParameterValue) => {
      values.set(path, value);
      settle.poke();
    };
    try {
      const subscriptions = patterns.map((path) => ({ path, format }));
      const open = await this.subscribed(subscriptions, onValue, (lost) => Promise.race([settle.done, lost]));
      if (!open && values.size === 0) {
        throw new MixingStationError('The connection to Mixing Station was lost while reading values. Try again.');
      }
    } finally {
      settle.dispose();
    }
    return values;
  }

  /**
   * Subscribes to the patterns, runs `body`, and unsubscribes with the exact same patterns.
   * `body` gets a promise that resolves if the connection drops. Resolves true when the
   * connection is still open at the end.
   */
  private async subscribed(
    subscriptions: readonly Subscription[],
    onValue: Collector['onValue'],
    body: (lost: Promise<void>) => Promise<unknown>,
  ): Promise<boolean> {
    const socket = await this.open();
    const collector: Collector = {
      subscriptions: subscriptions.map(({ path, format }) => ({ pattern: path.split('.'), format })),
      onValue,
    };
    let onClose!: () => void;
    const lost = new Promise<void>((resolve) => (onClose = resolve));

    this.collectors.add(collector);
    socket.once('close', onClose);
    try {
      for (const { path, format } of subscriptions) this.send(socket, '/console/data/subscribe', { path, format });
      await body(lost);
    } finally {
      socket.off('close', onClose);
      this.collectors.delete(collector);
      if (socket.readyState === WebSocket.OPEN) {
        for (const { path, format } of subscriptions) this.send(socket, '/console/data/unsubscribe', { path, format });
      }
    }
    return socket.readyState === WebSocket.OPEN;
  }

  private send(socket: WebSocket, path: string, body: unknown): void {
    socket.send(JSON.stringify({ path, method: 'POST', body } satisfies SocketMessage));
  }

  private open(): Promise<WebSocket> {
    if (this.closed) return Promise.reject(new MixingStationError('The Mixing Station connection was closed.'));
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve(this.socket);
    if (this.opening) return this.opening;

    this.opening = new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(this.url, { handshakeTimeout: this.config.timeoutMs });
      let settled = false;
      socket.on('open', () => {
        const keepAlive = setInterval(() => socket.ping(), this.keepAliveMs).unref();
        socket.once('close', () => clearInterval(keepAlive));
        settled = true;
        this.socket = socket;
        resolve(socket);
      });
      socket.on('message', (data, isBinary) => {
        if (!isBinary) this.handleMessage(data.toString());
      });
      socket.on('error', (error) => {
        if (settled) return;
        settled = true;
        const code = (error as NodeJS.ErrnoException).code;
        reject(unreachableError(`http://${this.config.host}:${this.config.port}`, this.config.port, code));
      });
      socket.on('close', () => {
        if (this.socket === socket) this.socket = undefined;
      });
    }).finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private handleMessage(raw: string): void {
    let message: SocketMessage;
    try {
      message = JSON.parse(raw) as SocketMessage;
    } catch {
      return;
    }
    if (typeof message?.path !== 'string' || message.error) return;
    if (message.path.startsWith(METER_PREFIX)) {
      const v = (message.body as { v?: unknown } | null)?.v;
      if (v !== undefined) this.meterListeners.get(Number(message.path.slice(METER_PREFIX.length)))?.(v);
      return;
    }
    if (!message.path.startsWith(VALUE_PREFIX)) return;

    // Updates arrive on /console/data/get/<path>; the format is in the body, not in the path.
    const dataPath = message.path.slice(VALUE_PREFIX.length);
    const body = message.body as { format?: string; value?: ParameterValue } | null;
    const format = body?.format;
    const value = body?.value ?? null;
    for (const collector of this.collectors) {
      if (collector.subscriptions.some((s) => s.format === format && matchesPattern(s.pattern, dataPath))) {
        collector.onValue(dataPath, value);
      }
    }
  }
}
