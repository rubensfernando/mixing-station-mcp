import type { MixingStationHttp } from './client/http.js';
import type { AppState, CurrentMixer } from './client/types.js';
import type { ConsoleLogin } from './config.js';
import type { ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';

/** One series of `/app/mixers/available`. */
interface AvailableSeries {
  consoleId: number;
  name: string;
  manufacturer?: string;
  canSearch?: boolean;
  modelEnums: { id: number; name: string }[];
}

/** A mixer model as `/app/mixers/offline` and `/app/mixers/connect` address it. */
export interface MixerModel {
  consoleId: number;
  modelId: number;
  series: string;
  model: string;
}

/** What is open in Mixing Station before a connection change. */
interface Opened {
  state: AppState;
  mixer: CurrentMixer | undefined;
}

/** Compares model names the way people write them: "Qu-24" is "Qu24", but "SQ5+" is not "SQ-5". */
const simple = (name: string) => name.toLowerCase().replace(/[\s\-_.]/g, '');

const POLL_MS = 100;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Opens and closes Mixing Station's connection to a mixer. Behavior observed on 3.2.4 (#7): the app
 * refuses offline mode and search unless idle, and connect unless idle or searching; a failed
 * connection stays in connecting/connectionLost until a disconnect.
 */
export class MixerConnection {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
    private readonly settleTimeoutMs: number,
    private readonly login?: ConsoleLogin,
  ) {}

  async series(): Promise<AvailableSeries[]> {
    return (await this.http.get<{ consoles: AvailableSeries[] }>('/app/mixers/available')).consoles;
  }

  async findSeries(name: string): Promise<AvailableSeries> {
    const all = await this.series();
    const found = all.find((s) => simple(s.name) === simple(name));
    if (!found) throw new MixingStationError(`No mixer series is called "${name}". Its series: ${all.map((s) => s.name).join(', ')}.`);
    return found;
  }

  /** The model by name, such as "Qu-24" or "X32"; `series` picks one when several series have the model. */
  async findModel(model: string, series?: string): Promise<MixerModel> {
    const all = series ? [await this.findSeries(series)] : await this.series();
    const wanted = simple(model);
    const matches = all.flatMap((s) =>
      s.modelEnums
        .filter((m) => simple(m.name) === wanted || m.name.split('/').some((part) => simple(part) === wanted))
        .map((m) => ({ consoleId: s.consoleId, modelId: m.id, series: s.name, model: m.name })),
    );
    if (matches.length === 0) {
      throw new MixingStationError(`No mixer model is called "${model}". Call list_mixer_models for the supported models.`);
    }
    if (matches.length > 1) {
      throw new MixingStationError(`"${model}" is a model of more than one series: ${matches.map((m) => m.series).join(', ')}. Give "series" too.`);
    }
    return matches[0]!;
  }

  async interfaces(): Promise<Record<string, unknown>[]> {
    return (await this.http.get<{ interfaces: Record<string, unknown>[] }>('/app/network/interfaces')).interfaces;
  }

  /** What is open now. Refuses when it is a real console: only a person's explicit disconnect closes one. */
  async notRealConsole(): Promise<Opened> {
    const state = await this.reader.appState();
    const mixer = state.topState === 'connected' ? await this.reader.currentMixer() : undefined;
    if (mixer?.ipAddress) {
      throw new MixingStationError(
        `Mixing Station is connected to the ${mixer.currentModel} at ${mixer.ipAddress}, a real console. ` +
          'Disconnect it first with disconnect_mixer; nothing was changed.',
      );
    }
    return { state, mixer };
  }

  /** Starts offline mode, closing an open offline mixer first, and checks the model that opened. */
  async startOffline(target: MixerModel, opened: Opened): Promise<void> {
    if (opened.state.topState !== 'idle') await this.disconnect();
    await this.http.post('/app/mixers/offline', { consoleId: target.consoleId, modelId: target.modelId });
    const state = await this.settle((s) => s.topState !== 'idle' || s.state !== 'idle');
    const mixer = state.topState === 'connected' ? await this.reader.currentMixer() : undefined;
    if (mixer?.consoleId !== target.consoleId || mixer.currentModelId !== target.modelId) {
      throw new MixingStationError(
        `Mixing Station did not open the offline ${target.model} (state: ${describe(state)}${mixer ? `, mixer: ${mixer.currentModel}` : ''}). ` +
          'Call get_status, then try again.',
      );
    }
  }

  async connect(target: MixerModel, address: string, opened: Opened): Promise<void> {
    if (opened.state.topState !== 'idle') await this.disconnect();
    await this.http.post('/app/mixers/connect', { consoleId: target.consoleId, ip: address });
    const state = await this.settle((s) => s.topState === 'connected' || s.topState === 'idle' || s.state === 'connectionLost');
    if (state.topState === 'connected') return;
    if (state.topState === 'connecting' && state.state !== 'connectionLost') {
      throw new MixingStationError(
        `Mixing Station had not finished connecting to ${address} after ${this.settleTimeoutMs / 1000} s (${describe(state)}). ` +
          'Call get_status to follow it.',
      );
    }
    throw new MixingStationError(
      `Mixing Station could not connect to ${address} (${describe(state)}). ` +
        'Check the address and the network, then call disconnect_mixer before trying again.',
    );
  }

  async disconnect(): Promise<void> {
    await this.http.post('/app/mixers/disconnect', {});
    const state = await this.settle((s) => s.topState === 'idle');
    if (state.topState !== 'idle') {
      throw new MixingStationError(`Mixing Station did not return to idle after disconnecting (${describe(state)}). Call get_status.`);
    }
  }

  async search(series: AvailableSeries): Promise<void> {
    await this.http.post('/app/mixers/search', { consoleId: series.consoleId });
  }

  async searchResults(): Promise<Record<string, unknown>> {
    const [state, found] = await Promise.all([
      this.reader.appState(),
      this.http.get<{ results: unknown[] }>('/app/mixers/searchResults'),
    ]);
    return { state: `${state.topState}/${state.state}`, results: found.results };
  }

  /** Logs in to the console with the configured credentials, which never leave this method. */
  async logIn(): Promise<void> {
    if (!this.login) {
      throw new MixingStationError(
        'No console login is configured: set MIXING_STATION_CONSOLE_PASSWORD (and MIXING_STATION_CONSOLE_USER if the console has users) where the server starts.',
      );
    }
    const { user, password } = this.login;
    const answer = await this.http.post<{ success?: boolean }>('/console/auth/login', { user, password });
    if (answer?.success !== true) {
      throw new MixingStationError(
        `The console refused the login${user ? ` of user "${user}"` : ''}. Check MIXING_STATION_CONSOLE_USER and MIXING_STATION_CONSOLE_PASSWORD.`,
      );
    }
  }

  async setPrimaryInterface(name: string): Promise<Record<string, unknown>[]> {
    const state = await this.reader.appState();
    if (state.topState !== 'idle') {
      throw new MixingStationError(
        `The primary network interface can change only while Mixing Station is idle (now ${state.topState}/${state.state}). Disconnect first.`,
      );
    }
    const interfaces = await this.interfaces();
    // The app ignores a name it does not know, silently.
    if (!interfaces.some((i) => i.name === name)) {
      throw new MixingStationError(`Mixing Station has no network interface "${name}". Its interfaces: ${interfaces.map((i) => i.name).join(', ')}.`);
    }
    return (await this.http.post<{ interfaces: Record<string, unknown>[] }>('/app/network/interfaces/primary', { name })).interfaces;
  }

  /** Selects a channel in the UI. The app does it with a GET, so it is treated as a write. */
  async selectChannel(index: number): Promise<void> {
    await this.http.get(`/app/ui/selectedChannel/${index}`);
  }

  async save(): Promise<void> {
    await this.http.post('/app/save', {});
  }

  /** Follows the app state until `done` holds or the settle time runs out, and returns the last state. */
  private async settle(done: (state: AppState) => boolean): Promise<AppState> {
    const deadline = Date.now() + this.settleTimeoutMs;
    for (;;) {
      const state = await this.reader.appState();
      if (done(state) || Date.now() >= deadline) return state;
      await sleep(POLL_MS);
    }
  }
}

function describe(state: AppState): string {
  return `${state.topState}/${state.state}${state.msg ? `: ${state.msg}` : ''}`;
}
