import type { Config } from '../config.js';
import { MixingStationError, unreachableError } from '../errors.js';

/** Encodes a data path for a URL. Segments may hold characters such as "+" (`ch.0.headamp.+48v`). */
export function encodePath(path: string): string {
  return path.split('.').map(encodeURIComponent).join('.');
}

/** Thin REST client for Mixing Station Desktop. Every failure becomes a {@link MixingStationError}. */
export class MixingStationHttp {
  constructor(
    private readonly config: Config,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get baseUrl(): string {
    return `http://${this.config.host}:${this.config.port}`;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new MixingStationError(
          `Mixing Station did not answer ${method} ${path} within ${this.config.timeoutMs} ms. ` +
            'Check that the app is responsive, or raise MIXING_STATION_TIMEOUT_MS.',
        );
      }
      throw unreachableError(this.baseUrl, this.config.port, connectionDetail(error));
    }

    const text = await response.text();
    if (!response.ok) {
      throw new MixingStationError(
        `Mixing Station rejected ${method} ${path} with HTTP ${response.status}${describeErrorBody(text)}.`,
        response.status,
      );
    }
    if (text.trim() === '') return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new MixingStationError(`Mixing Station answered ${method} ${path} with a body that is not JSON.`);
    }
  }
}

function connectionDetail(error: unknown): string | undefined {
  const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined;
  return cause?.code;
}

function describeErrorBody(text: string): string {
  if (!text.trim()) return '';
  try {
    const body = JSON.parse(text) as { errorMsg?: unknown; error?: unknown };
    const message = body.errorMsg ?? body.error;
    if (typeof message === 'string' && message) return `: ${message}`;
  } catch {
    // Not JSON; fall through to the raw text.
  }
  return `: ${text.trim().slice(0, 200)}`;
}
