import { encodePath, type MixingStationHttp } from './client/http.js';
import type { ParameterDefinition, PathNode } from './client/types.js';
import type { Channel } from './console.js';
import { MixingStationError } from './errors.js';
import type { ParameterExplorer } from './parameters.js';
import { enumsOf, readValue } from './values.js';

/**
 * A channel's high-pass filter, parametric EQ, gate, and compressor in musician terms. Which
 * sections and fields exist comes from the channel's parameter tree on the connected console.
 */

type Kind = 'switch' | 'number' | 'type' | 'ratio';

interface Field {
  /** Musician name used by the tools, such as "freqHz". */
  key: string;
  /** Parameter name under the section's path, such as "freq". */
  parameter: string;
  kind: Kind;
  /** Unit the tool uses; a definition without a unit is assumed to use it. */
  unit?: 'Hz' | 'dB' | 'ms';
  /** Words for messages, such as "frequency". */
  label: string;
}

const ON: Field = { key: 'on', parameter: 'on', kind: 'switch', label: 'on switch' };
const TYPE: Field = { key: 'type', parameter: 'type', kind: 'type', label: 'filter type' };
const FREQ: Field = { key: 'freqHz', parameter: 'freq', kind: 'number', unit: 'Hz', label: 'frequency' };
const THRESHOLD: Field = { key: 'thresholdDb', parameter: 'thr', kind: 'number', unit: 'dB', label: 'threshold' };
const ATTACK: Field = { key: 'attackMs', parameter: 'attack', kind: 'number', unit: 'ms', label: 'attack' };
const RELEASE: Field = { key: 'releaseMs', parameter: 'release', kind: 'number', unit: 'ms', label: 'release' };

const BAND_FIELDS: Field[] = [
  TYPE,
  FREQ,
  { key: 'gainDb', parameter: 'gain', kind: 'number', unit: 'dB', label: 'gain' },
  { key: 'q', parameter: 'q', kind: 'number', label: 'Q' },
];

interface Section {
  name: 'hpf' | 'eq' | 'gate' | 'compressor';
  label: string;
  /** Path below `ch.<index>`. */
  base: string;
  fields: Field[];
}

const SECTIONS: Section[] = [
  // The first preamp filter is the high-pass (low-cut) filter on every console surveyed.
  { name: 'hpf', label: 'high-pass filter', base: 'preamp.filter.0', fields: [ON, TYPE, FREQ] },
  { name: 'eq', label: 'EQ', base: 'peq', fields: [ON] },
  {
    name: 'gate',
    label: 'gate',
    base: 'gate',
    fields: [
      ON,
      THRESHOLD,
      { key: 'rangeDb', parameter: 'range', kind: 'number', unit: 'dB', label: 'range' },
      ATTACK,
      { key: 'holdMs', parameter: 'hold', kind: 'number', unit: 'ms', label: 'hold' },
      RELEASE,
    ],
  },
  {
    name: 'compressor',
    label: 'compressor',
    base: 'dyn',
    fields: [
      ON,
      THRESHOLD,
      { key: 'ratio', parameter: 'ratio', kind: 'ratio', label: 'ratio' },
      ATTACK,
      RELEASE,
      { key: 'makeupDb', parameter: 'gain', kind: 'number', unit: 'dB', label: 'make-up gain' },
    ],
  },
];

export type Ratio = number | 'inf';

export interface BandChange {
  /** 1-based band number. */
  band: number;
  [key: string]: unknown;
}

export interface ProcessingChange {
  hpf?: Record<string, unknown>;
  eq?: { bands?: BandChange[]; [key: string]: unknown };
  gate?: Record<string, unknown>;
  compressor?: Record<string, unknown>;
}

/** A value for a parameter path, ready for the write layer (an enum as its id or name). */
export interface ProcessingWrite {
  path: string;
  value: unknown;
}

function nodeAt(root: PathNode, path: string): PathNode | undefined {
  let node: PathNode | undefined = root;
  for (const segment of path.split('.')) node = node?.child?.[segment];
  return node;
}

/** Ratio from an enum entry's name: "4:1" and "4.0" are 4, "Inf." is infinity. */
function ratioOf(name: string): Ratio | undefined {
  if (/^inf/i.test(name.trim())) return 'inf';
  const value = Number.parseFloat(name);
  return Number.isFinite(value) ? value : undefined;
}

export class ChannelProcessing {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly explorer: ParameterExplorer,
  ) {}

  private async tree(channel: Channel): Promise<PathNode> {
    return this.http.get<PathNode>(`/console/data/paths/${encodePath(`ch.${channel.index}`)}`);
  }

  /** The fields of a section that exist on the channel, with their paths. */
  private present(channelNode: PathNode, section: Section, channel: Channel) {
    const node = nodeAt(channelNode, section.base);
    if (!node) return undefined;
    const names = new Set(node.val ?? []);
    const at = (base: string, fields: Field[], names: Set<string>) =>
      fields.filter((f) => names.has(f.parameter)).map((f) => ({ field: f, path: `ch.${channel.index}.${base}.${f.parameter}` }));
    const bandsNode = section.name === 'eq' ? node.child?.['bands'] : undefined;
    const bands = Object.keys(bandsNode?.child ?? {})
      .filter((key) => /^\d+$/.test(key))
      .sort((a, b) => Number(a) - Number(b))
      .map((key) => at(`${section.base}.bands.${key}`, BAND_FIELDS, new Set(bandsNode!.child![key]!.val ?? [])));
    return { fields: at(section.base, section.fields, names), bands };
  }

  private async valueOf(path: string, field: Field): Promise<unknown> {
    const definition = await this.explorer.definition(path);
    const enums = enumsOf(definition);
    const raw = await readValue(this.http, path, enums);
    if (!enums) return raw;
    const name = enums.find((entry) => entry.id === raw)?.name;
    return field.kind === 'ratio' && name !== undefined ? (ratioOf(name) ?? name) : name;
  }

  async read(channel: Channel): Promise<Record<string, unknown>> {
    const channelNode = await this.tree(channel);
    const result: Record<string, unknown> = { channel: channel.label, index: channel.index };
    for (const section of SECTIONS) {
      const present = this.present(channelNode, section, channel);
      if (!present) {
        result[section.name] = null;
        continue;
      }
      const values: Record<string, unknown> = {};
      for (const { field, path } of present.fields) values[field.key] = await this.valueOf(path, field);
      if (section.name === 'eq') {
        const bands = [];
        for (const [i, fields] of present.bands.entries()) {
          const band: Record<string, unknown> = { band: i + 1 };
          for (const { field, path } of fields) band[field.key] = await this.valueOf(path, field);
          bands.push(band);
        }
        values['bands'] = bands;
      }
      result[section.name] = values;
    }
    return result;
  }

  /** Maps musician-term changes to parameter writes, refusing what the channel does not have. */
  async plan(channel: Channel, change: ProcessingChange): Promise<ProcessingWrite[]> {
    const channelNode = await this.tree(channel);
    const writes: ProcessingWrite[] = [];
    for (const section of SECTIONS) {
      const wanted = change[section.name];
      if (!wanted) continue;
      const present = this.present(channelNode, section, channel);
      if (!present) throw new MixingStationError(`${channel.label} has no ${section.label}.`);
      const { bands: bandChanges, ...fields } = wanted as Record<string, unknown> & { bands?: BandChange[] };
      writes.push(...(await this.fieldWrites(fields, present.fields, section, `${channel.label}'s ${section.label}`)));
      for (const bandChange of bandChanges ?? []) {
        const fieldsOfBand = present.bands[bandChange.band - 1];
        if (!fieldsOfBand) {
          throw new MixingStationError(`${channel.label} has ${present.bands.length} EQ bands; there is no band ${bandChange.band}.`);
        }
        const { band, ...bandFields } = bandChange;
        writes.push(...(await this.fieldWrites(bandFields, fieldsOfBand, section, `${channel.label}'s EQ band ${band}`)));
      }
    }
    if (writes.length === 0) throw new MixingStationError('Nothing to change: give at least one setting in hpf, eq, gate, or compressor.');
    return writes;
  }

  private async fieldWrites(
    values: Record<string, unknown>,
    present: { field: Field; path: string }[],
    section: Section,
    owner: string,
  ): Promise<ProcessingWrite[]> {
    const writes: ProcessingWrite[] = [];
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) continue;
      const found = present.find((p) => p.field.key === key);
      if (!found) {
        const field = [...section.fields, ...BAND_FIELDS].find((f) => f.key === key);
        throw new MixingStationError(`${owner} has no ${field?.label ?? key}.`);
      }
      const definition = await this.explorer.definition(found.path);
      checkUnit(found.path, found.field, definition, section);
      writes.push({ path: found.path, value: found.field.kind === 'ratio' ? ratioValue(found.path, value as Ratio, definition, owner) : value });
    }
    return writes;
  }
}

function checkUnit(path: string, field: Field, definition: ParameterDefinition, section: Section): void {
  const unit = definition.unit?.trim();
  if (field.unit && unit && unit !== field.unit) {
    throw new MixingStationError(
      `"${path}" is in ${unit}, not ${field.unit}, so the ${section.label} ${field.label} was not changed. Use set_parameter with the value in ${unit}.`,
    );
  }
}

/** The enum id for a ratio, or the ratio itself where the console takes a number. */
function ratioValue(path: string, ratio: Ratio, definition: ParameterDefinition, owner: string): unknown {
  const enums = enumsOf(definition);
  if (!enums) {
    if (ratio === 'inf') throw new MixingStationError(`${owner} takes a ratio from ${definition.min} to ${definition.max}, not inf.`);
    return ratio;
  }
  const entry = enums.find((e) => ratioOf(e.name) === ratio);
  if (!entry) {
    const choices = enums.map((e) => String(ratioOf(e.name) ?? e.name)).join(', ');
    throw new MixingStationError(`${owner} has no ${ratio === 'inf' ? 'infinite' : `${ratio}:1`} ratio. Choose one of: ${choices}.`);
  }
  return entry.id;
}

