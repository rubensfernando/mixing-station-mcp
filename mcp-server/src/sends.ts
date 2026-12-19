import { encodePath, type MixingStationHttp } from './client/http.js';
import type { DefinitionResponse, MixTarget, ParameterValue, PathNode } from './client/types.js';
import type { Channel, ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';
import { readValue } from './values.js';

/** One send of a channel and the bus it feeds. */
export interface ChannelSend {
  /** 0-based index M of `ch.<index>.mix.sends.<M>`. */
  send: number;
  /** The bus as Mixing Station names it in /console/mixTargets, such as "Mix 2" or "FxSnd 1". */
  bus: string;
  /** Data index, label, and name of the bus channel, when the bus is a channel. */
  busIndex?: number;
  busLabel?: string;
  busName?: string;
  /** True when the send only assigns the channel to the bus, with no level. */
  assignment: boolean;
  /** Path of the send branch, such as "ch.0.mix.sends.1". */
  path: string;
}

/**
 * Which bus each send feeds. The channel type's signalTargets give the kinds of bus in send order, with
 * the most the console can have; /console/mixTargets lists the buses that exist now. Send i feeds the
 * i-th existing bus of those kinds, in order. Checked in the Mixing Station UI on five consoles (#23).
 */
export class ChannelSends {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
  ) {}

  async layout(channel: Channel): Promise<ChannelSend[]> {
    const info = await this.reader.consoleInfo();
    const type = info.channelTypes.find((t) => channel.index >= t.offset && channel.index < t.offset + t.count);
    const { targets } = await this.http.get<{ targets: MixTarget[] }>('/console/mixTargets');
    const buses = (type?.signalTargets ?? []).flatMap(({ channelType: kind }) =>
      targets.filter((t) => t.channelType?.type === kind.type && t.channelType.stereo === kind.stereo),
    );
    const node = await this.http
      .get<PathNode>(`/console/data/paths/${encodePath(`ch.${channel.index}.mix.sends`)}`)
      .catch((error: unknown) => {
        if (error instanceof MixingStationError && error.status === 404) return {} as PathNode;
        throw error;
      });
    const sends = Object.entries(node.child ?? {}).sort(([a], [b]) => Number(a) - Number(b));
    const contiguous = sends.every(([key], i) => key === String(i));
    if (sends.length !== buses.length || !contiguous) {
      throw new MixingStationError(
        `${channel.label} has ${sends.length} sends, but Mixing Station lists ${buses.length} buses for it, so its sends cannot be matched to buses.`,
      );
    }
    if (sends.length === 0) throw new MixingStationError(`${channel.label} has no sends.`);
    const channels = await this.reader.channels();
    return sends.map(([key, send], i) => {
      const bus = buses[i]!;
      const busChannel = bus.isChannel && bus.channelIndex !== undefined ? channels.find((c) => c.index === bus.channelIndex) : undefined;
      return {
        send: i,
        bus: bus.name,
        ...(busChannel
          ? { busIndex: busChannel.index, busLabel: busChannel.label, ...(busChannel.name ? { busName: busChannel.name } : {}) }
          : {}),
        assignment: !(send.val ?? []).includes('lvl'),
        path: `ch.${channel.index}.mix.sends.${key}`,
      };
    });
  }

  /**
   * A send's level, counting anything at or below its minimum as the minimum: Mixing Station reports -∞
   * as -90 or as -99, below the -90 minimum of the definition (#35).
   */
  async level(send: ChannelSend): Promise<number> {
    const path = `${send.path}.lvl`;
    const [value, definition] = await Promise.all([
      readValue(this.http, path),
      this.http.get<DefinitionResponse>(`/console/data/definitions2/${encodePath(path)}`),
    ]);
    const min = definition.value?.min;
    return typeof min === 'number' && (value as number) <= min ? min : (value as number);
  }

  async read(channel: Channel): Promise<Record<string, unknown>> {
    const sends = [];
    for (const send of await this.layout(channel)) {
      const { path, assignment, ...rest } = send;
      const on: ParameterValue = await readValue(this.http, `${path}.on`);
      sends.push({ ...rest, ...(assignment ? { assignment: true } : { levelDb: await readValue(this.http, `${path}.lvl`) }), on });
    }
    return { channel: channel.label, index: channel.index, sends };
  }
}

/** The send to a bus named by its Mixing Station name, its channel label, or its channel name. */
export function sendTo(channel: Channel, sends: readonly ChannelSend[], bus: string): ChannelSend {
  const wanted = bus.trim().toLowerCase();
  const matches = sends.filter((s) => [s.bus, s.busLabel, s.busName].some((name) => name?.toLowerCase() === wanted));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) {
    throw new MixingStationError(`${channel.label} has no send to "${bus}". Its buses: ${sends.map((s) => s.bus).join(', ')}.`);
  }
  const names = matches.map((s) => s.bus);
  throw new MixingStationError(`"${bus}" could be ${names.slice(0, -1).join(', ')} or ${names.at(-1)}. Name the bus exactly.`);
}
