import type { MixingStationHttp } from './client/http.js';
import type { MeterEntry, MeterParam, MixingStationSocket } from './client/socket.js';
import type { ConsoleInformation, PathNode } from './client/types.js';
import type { Channel, ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';

/** Frames per second asked of Mixing Station: every 100 ms. */
const INTERVAL_MS = 100;
/**
 * A subscription answers at most 500 values, and a channel gives at most 6 (L, R, and four for its
 * gate and compressor), so 80 channels per subscription stays under the limit.
 */
const CHANNELS_PER_SUBSCRIPTION = 80;

export interface Level {
  peakDb: number;
  averageDb: number;
}

export interface Dynamics {
  inputPeakDb: number;
  /** The deepest gain reduction sampled; reduction values are negative. */
  maxReductionDb: number;
}

export interface ChannelMeter extends Level {
  index: number;
  label: string;
  left?: Level;
  right?: Level;
  gate?: Dynamics;
  compressor?: Dynamics;
}

function level(samples: number[]): Level {
  return { peakDb: Math.max(...samples), averageDb: samples.reduce((sum, v) => sum + v, 0) / samples.length };
}

/** Where the meter scale clips: Mixing Station shows meters with the console's dbfsOffset of headroom above 0. */
function clipDbOf(info: ConsoleInformation): number {
  return info.dbfsOffset ?? 0;
}

function dynamics(input: number[], reduction: number[]): Dynamics {
  return { inputPeakDb: Math.max(...input), maxReductionDb: Math.min(...reduction) };
}

/** Samples of one value position across frames. */
function column(entries: number[][], position: number): number[] {
  return entries.map((entry) => entry[position]!).filter((v) => typeof v === 'number');
}

/**
 * One channel's meters from its type 1 entries. The entry size alone tells the layout, which neither
 * the `stereo` flag nor the parameter tree does reliably: 1 or 2 meters (mono or stereo), then 2
 * values for a gate, or 4 for a gate and a compressor.
 */
function channelMeter(channel: Channel, frames: MeterEntry[], hasGate: boolean): ChannelMeter {
  const entries = frames.map((entry) => (typeof entry === 'number' ? [entry] : entry)).filter((entry) => entry.length > 0);
  const result: ChannelMeter = { index: channel.index, label: channel.label, peakDb: -Infinity, averageDb: -Infinity };
  if (entries.length === 0) return result;
  const size = entries[0]!.length;
  const sides = size % 2 === 1 ? 1 : 2;
  const meters = Array.from({ length: sides }, (_, i) => column(entries, i));
  Object.assign(result, level(meters.flat()));
  if (sides === 2) {
    result.left = level(meters[0]!);
    result.right = level(meters[1]!);
  }
  const extras = size - sides;
  // A console may send a gate part for a channel without a gate (the Qu-24 sends -100, 0), so the
  // parameter tree decides whether to report it.
  if (extras >= 2 && hasGate) result.gate = dynamics(column(entries, sides), column(entries, sides + 1));
  if (extras === 4) result.compressor = dynamics(column(entries, sides + 2), column(entries, sides + 3));
  return result;
}

export class Meters {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
    private readonly socket: MixingStationSocket,
  ) {}

  async channels(channels: Channel[], seconds: number): Promise<{ seconds: number; clipDb: number; frames: number; channels: ChannelMeter[] }> {
    const groups: Channel[][] = [];
    for (let i = 0; i < channels.length; i += CHANNELS_PER_SUBSCRIPTION) groups.push(channels.slice(i, i + CHANNELS_PER_SUBSCRIPTION));
    const clipDb = clipDbOf(await this.reader.consoleInfo());
    const tree = await this.http.get<PathNode>('/console/data/paths/ch');
    const frames = await this.socket.meter(
      groups.map((group) => group.map((channel): MeterParam => ({ type: 1, index: channel.index }))),
      { intervalMs: INTERVAL_MS, durationMs: seconds * 1000 },
    );
    const result = groups.flatMap((group, g) =>
      group.map((channel, i) =>
        channelMeter(
          channel,
          frames[g]!.map((frame) => frame[i] ?? []),
          Boolean(tree.child?.[String(channel.index)]?.child?.['gate']),
        ),
      ),
    );
    return { seconds, clipDb, frames: Math.min(...frames.map((f) => f.length)), channels: result };
  }

  async rta(seconds: number): Promise<{ seconds: number; clipDb: number; frames: number; bands: ({ frequencyHz: number } & Level)[] }> {
    const info = await this.reader.consoleInfo();
    const frequencies = info.rtaFrequencies ?? [];
    if (frequencies.length === 0) throw new MixingStationError('This console reports no RTA bands.');
    const [frames] = await this.socket.meter([[{ type: 10, index: 0 }]], { intervalMs: INTERVAL_MS, durationMs: seconds * 1000 });
    const entries = frames!.map((frame) => frame[0]).filter((entry): entry is number[] => Array.isArray(entry) && entry.length > 0);
    if (entries.length === 0) throw new MixingStationError(`No RTA frame arrived within ${seconds} s. Try again.`);
    const bands = frequencies.map((frequencyHz, i) => ({ frequencyHz, ...level(column(entries, i)) }));
    return { seconds, clipDb: clipDbOf(info), frames: entries.length, bands };
  }
}
