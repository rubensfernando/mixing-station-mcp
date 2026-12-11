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

interface Collector {
  segments: string[];
  format: ValueFormat;
  values: Map<string, ParameterValue>;
  onValue: () => void;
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
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private readonly config: Config) {}

  get url(): string {
    return `ws://${this.config.host}:${this.config.port}`;
  }

  /**
   * Reads every parameter matching a pattern such as `ch.*.mix.lvl` with one subscription:
   * Mixing Station sends the current values when a subscription starts. The subscription is
   * removed before this resolves. A pattern that matches nothing resolves empty after the timeout.
   */
  readMany(pattern: string, options: ReadManyOptions = {}): Promise<Map<string, ParameterValue>> {
    const run = () => this.collect(pattern, options.format ?? 'val', options.quietMs ?? 150);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  close(): void {
    this.closed = true;
    this.socket?.close();
    this.socket = undefined;
  }

  private async collect(pattern: string, format: ValueFormat, quietMs: number): Promise<Map<string, ParameterValue>> {
    const socket = await this.open();
    const values = new Map<string, ParameterValue>();
    let quietTimer: NodeJS.Timeout | undefined;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    // Mixing Station never acknowledges a subscription: wait for the first value, then for a quiet gap.
    const overall = setTimeout(finish, this.config.timeoutMs);
    const collector: Collector = {
      segments: pattern.split('.'),
      format,
      values,
      onValue: () => {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, quietMs);
      },
    };
    const onClose = () => finish();

    this.collectors.add(collector);
    socket.once('close', onClose);
    try {
      this.send(socket, '/console/data/subscribe', { path: pattern, format });
      await done;
    } finally {
      clearTimeout(quietTimer);
      clearTimeout(overall);
      socket.off('close', onClose);
      this.collectors.delete(collector);
      if (socket.readyState === WebSocket.OPEN) this.send(socket, '/console/data/unsubscribe', { path: pattern, format });
    }
    if (socket.readyState !== WebSocket.OPEN && values.size === 0) {
      throw new MixingStationError('The connection to Mixing Station was lost while reading values. Try again.');
    }
    return values;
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
    if (typeof message?.path !== 'string' || !message.path.startsWith(VALUE_PREFIX) || message.error) return;

    // Updates arrive on /console/data/get/<path>; the format is in the body, not in the path.
    const dataPath = message.path.slice(VALUE_PREFIX.length);
    const body = message.body as { format?: string; value?: ParameterValue } | null;
    const format = body?.format;
    const value = body?.value ?? null;
    for (const collector of this.collectors) {
      if (collector.format === format && matchesPattern(collector.segments, dataPath)) {
        collector.values.set(dataPath, value);
        collector.onValue();
      }
    }
  }
}
