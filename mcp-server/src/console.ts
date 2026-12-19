import type { MixingStationHttp } from './client/http.js';
import type { MixingStationSocket } from './client/socket.js';
import type { AppState, ConsoleInformation, CurrentMixer, ParameterValue } from './client/types.js';
import { MixingStationError, notConnectedError } from './errors.js';

/** A channel of the console. `index` is Mixing Station's 0-based data index (`ch.<index>`). */
export interface Channel {
  index: number;
  /** Generic label such as "Input 1": channel type name plus the 1-based number within that type. */
  label: string;
  /** Name set on the console, or null when unnamed. */
  name: string | null;
  type: string;
  shortType: string;
  /** 1-based number within the channel type. */
  number: number;
  stereo: boolean;
}

export interface ChannelMix {
  levelDb: number | null;
  muted: boolean | null;
  pan: number | null;
}

export type ChannelWithMix = Channel & ChannelMix;

/** Builds the channel list from the console architecture, without names. */
export function channelsFromInfo(info: ConsoleInformation): Omit<Channel, 'name'>[] {
  const channels: Omit<Channel, 'name'>[] = [];
  for (const type of info.channelTypes) {
    for (let i = 0; i < type.count; i++) {
      channels.push({
        index: type.offset + i,
        label: `${type.name} ${i + 1}`,
        type: type.name,
        shortType: type.shortName,
        number: i + 1,
        stereo: type.stereo,
      });
    }
  }
  return channels.sort((a, b) => a.index - b.index);
}

/** Maps `ch.<index>.<rest>` keys to their channel index. */
function byChannelIndex(values: Map<string, ParameterValue>): Map<number, ParameterValue> {
  const result = new Map<number, ParameterValue>();
  for (const [path, value] of values) {
    const index = Number(path.split('.')[1]);
    if (Number.isInteger(index)) result.set(index, value);
  }
  return result;
}

/** Rounds to 0.1: consoles quantize values, so raw readings carry noise such as -5.0390625. */
function asNumber(value: ParameterValue | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function asName(value: ParameterValue | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** `mix.on` is true when the channel is unmuted. */
function asMuted(value: ParameterValue | undefined): boolean | null {
  return typeof value === 'boolean' ? !value : null;
}

/** Read-only view of the console that Mixing Station is connected to. */
export class ConsoleReader {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly socket: MixingStationSocket,
  ) {}

  appState(): Promise<AppState> {
    return this.http.get<AppState>('/app/state');
  }

  currentMixer(): Promise<CurrentMixer> {
    return this.http.get<CurrentMixer>('/app/mixers/current');
  }

  /** Fails with an actionable error unless Mixing Station is connected to a mixer (online or offline). */
  async requireConnected(): Promise<AppState> {
    const state = await this.appState();
    if (state.topState !== 'connected') throw notConnectedError(state.topState, state.state);
    return state;
  }

  consoleInfo(): Promise<ConsoleInformation> {
    return this.http.get<ConsoleInformation>('/console/information');
  }

  async channels(): Promise<Channel[]> {
    const [info, names] = await Promise.all([
      this.consoleInfo(),
      this.socket.readMany('ch.*.cfg.name').then(byChannelIndex),
    ]);
    return channelsFromInfo(info).map((channel) => ({ ...channel, name: asName(names.get(channel.index)) }));
  }

  async mix(): Promise<ChannelWithMix[]> {
    const channels = await this.channels();
    const levels = byChannelIndex(await this.socket.readMany('ch.*.mix.lvl'));
    const on = byChannelIndex(await this.socket.readMany('ch.*.mix.on'));
    const pans = byChannelIndex(await this.socket.readMany('ch.*.mix.pan'));
    return channels.map((channel) => ({
      ...channel,
      levelDb: asNumber(levels.get(channel.index)),
      muted: asMuted(on.get(channel.index)),
      pan: asNumber(pans.get(channel.index)),
    }));
  }
}

export interface ChannelSelector {
  index?: number | undefined;
  name?: string | undefined;
}

/**
 * Finds one channel by data index, or by name (the console name or the generic label such as
 * "Input 1", case-insensitive). Ambiguous and unknown names are errors.
 */
export function resolveChannel<T extends Channel>(channels: readonly T[], selector: ChannelSelector): T {
  if ((selector.index === undefined) === (selector.name === undefined)) {
    throw new MixingStationError('Give exactly one of "index" or "name" to select a channel.');
  }
  if (selector.index !== undefined) {
    const channel = channels.find((c) => c.index === selector.index);
    if (!channel) {
      const last = channels.at(-1)?.index ?? 0;
      throw new MixingStationError(`There is no channel with index ${selector.index}. Valid indices are 0 to ${last}.`);
    }
    return channel;
  }

  const wanted = selector.name!.trim().toLowerCase();
  const matches = channels.filter((c) => c.label.toLowerCase() === wanted || c.name?.toLowerCase() === wanted);
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    const list = matches.map((c) => `${c.label} (index ${c.index}${c.name ? `, "${c.name}"` : ''})`).join(', ');
    throw new MixingStationError(`"${selector.name}" matches several channels: ${list}. Select one by index.`);
  }
  throw new MixingStationError(
    `No channel is named or labeled "${selector.name}". Use list_channels to see the available channels.`,
  );
}

/**
 * How Mixing Station's app endpoints identify a channel: its type number, then its offset among all the
 * channels with that type number, in order. On a Qu-24, St Mix 1 is type 4, offset 4, after Mix 1-4.
 */
export interface ChannelRef {
  type: number;
  offset: number;
}

export function channelRef(info: ConsoleInformation, index: number): ChannelRef {
  const type = info.channelTypes.find((t) => index >= t.offset && index < t.offset + t.count);
  if (!type) throw new MixingStationError(`There is no channel with index ${index}.`);
  const before = info.channelTypes.filter((t) => t.type === type.type && t.offset < type.offset).reduce((n, t) => n + t.count, 0);
  return { type: type.type, offset: before + index - type.offset };
}

export function channelAt(info: ConsoleInformation, ref: ChannelRef): number | undefined {
  let seen = 0;
  for (const t of info.channelTypes.filter((c) => c.type === ref.type)) {
    if (ref.offset >= 0 && ref.offset < seen + t.count) return t.offset + ref.offset - seen;
    seen += t.count;
  }
  return undefined;
}

/** Channels of one type, matched by name or short name, case-insensitively. All channels without a type. */
export function filterByType<T extends { type: string; shortType: string }>(channels: T[], type: string | undefined): T[] {
  if (!type) return channels;
  const wanted = type.trim().toLowerCase();
  const filtered = channels.filter((c) => c.type.toLowerCase() === wanted || c.shortType.toLowerCase() === wanted);
  if (filtered.length === 0) {
    const types = [...new Set(channels.map((c) => c.type))].join(', ');
    throw new MixingStationError(`There are no channels of type "${type}". Available types: ${types}.`);
  }
  return filtered;
}
