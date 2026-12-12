import { encodePath, type MixingStationHttp } from './client/http.js';
import type { PathNode } from './client/types.js';
import type { Channel } from './console.js';
import { MixingStationError } from './errors.js';
import { readValue } from './values.js';

/**
 * Band center frequencies of a graphic EQ, by band count. Mixing Station names every band "Gain"
 * and gives no frequency, so these come from the ISO third-octave series.
 */
const ISO_28 = [31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000];
const FREQUENCIES: Record<number, number[]> = { 28: ISO_28, 31: [20, 25, ...ISO_28, 20000] };

export interface GraphicEqBand {
  /** 1-based, from the lowest frequency. */
  band: number;
  frequencyHz: number;
  path: string;
}

export interface GraphicEqLayout {
  /** Path of the on switch, when the EQ has one. */
  onPath?: string;
  bands: GraphicEqBand[];
}

export class GraphicEq {
  constructor(private readonly http: MixingStationHttp) {}

  /** Where a channel's graphic EQ lives, refusing a channel without one or a band count it cannot label. */
  async layout(channel: Channel): Promise<GraphicEqLayout> {
    const node = await this.http
      .get<PathNode>(`/console/data/paths/${encodePath(`ch.${channel.index}.geq`)}`)
      .catch((error: unknown) => {
        if (error instanceof MixingStationError && error.status === 404) throw new MixingStationError(`${channel.label} has no graphic EQ.`);
        throw error;
      });
    const levels = (node.child?.['levels']?.val ?? []).filter((key) => /^\d+$/.test(key)).sort((a, b) => Number(a) - Number(b));
    const frequencies = FREQUENCIES[levels.length];
    if (!frequencies) {
      throw new MixingStationError(
        `${channel.label}'s graphic EQ has ${levels.length} bands, and this server knows the frequencies of 28-band and 31-band graphic EQs only.`,
      );
    }
    const base = `ch.${channel.index}.geq`;
    return {
      ...((node.val ?? []).includes('on') ? { onPath: `${base}.on` } : {}),
      bands: levels.map((key, i) => ({ band: i + 1, frequencyHz: frequencies[i]!, path: `${base}.levels.${key}` })),
    };
  }

  async read(channel: Channel): Promise<Record<string, unknown>> {
    const layout = await this.layout(channel);
    const bands = [];
    for (const band of layout.bands) {
      bands.push({ band: band.band, frequencyHz: band.frequencyHz, gainDb: await readValue(this.http, band.path) });
    }
    return {
      channel: channel.label,
      index: channel.index,
      ...(layout.onPath ? { on: await readValue(this.http, layout.onPath) } : {}),
      bands,
    };
  }
}

/** The band at a frequency, refusing one the EQ does not have rather than picking the nearest. */
export function bandAt(channel: Channel, layout: GraphicEqLayout, frequencyHz: number): GraphicEqBand {
  const band = layout.bands.find((b) => Math.abs(b.frequencyHz - frequencyHz) < 0.01);
  if (!band) {
    const list = layout.bands.map((b) => b.frequencyHz).join(', ');
    throw new MixingStationError(`${channel.label}'s graphic EQ has no ${frequencyHz} Hz band. Its bands: ${list} Hz.`);
  }
  return band;
}
