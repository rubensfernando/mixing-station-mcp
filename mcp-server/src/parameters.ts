import { encodePath, type MixingStationHttp } from './client/http.js';
import { matchesPattern, type MixingStationSocket, type ValueFormat } from './client/socket.js';
import type { DefinitionResponse, ParameterDefinition, ParameterValue, PathNode } from './client/types.js';
import { channelsFromInfo, type ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';
import { enumsOf, readValue } from './values.js';

/** One level of the parameter tree. */
export interface ParameterBranch {
  path: string;
  title: string | null;
  /** Full paths of the parameters directly under this branch. */
  parameters: string[];
  /** Branches directly under this one. Channel branches (`ch.<index>`) carry the channel's label. */
  branches: { path: string; title: string | null; label?: string }[];
}

/** What a parameter is, taken from its definition and never from its current value. */
export interface ParameterDescription {
  path: string;
  title: string | null;
  type: string;
  unit?: string | null;
  min?: number;
  max?: number;
  /** Allowed values of an enum. */
  values?: { id: number; name: string }[];
  /** Rules for a string, such as "Max length 6". */
  constraints?: string[];
}

export interface ParameterReading {
  path: string;
  /** Label of the channel a `ch.<index>` path belongs to, such as "Input 1". */
  channel?: string;
  value: ParameterValue;
  /** Name of an enum's entry, such as "4:1". */
  name?: string;
}

/** Definitions fetched at once while looking for enums among read values. */
const ENUM_LOOKUPS_AT_ONCE = 50;

/** Most values one answer carries, to keep it small enough for an agent's context. */
export const MAX_VALUES = 500;

export interface ParameterChange {
  path: string;
  channel?: string;
  /** Value when the watch started, or null if the parameter sent none then. */
  from: ParameterValue;
  /** Last value received. */
  to: ParameterValue;
  /** How many times the value changed. */
  updates: number;
}

/** Folds a stream of updates into one change per path, ignoring repeats of the same value. */
function changesFrom(initial: Map<string, ParameterValue>, updates: { path: string; value: ParameterValue }[]) {
  const last = new Map(initial);
  const changes = new Map<string, Omit<ParameterChange, 'path' | 'channel'>>();
  for (const { path, value } of updates) {
    const previous = last.has(path) ? last.get(path)! : null;
    if (Object.is(previous, value)) continue;
    last.set(path, value);
    const change = changes.get(path) ?? { from: initial.get(path) ?? null, to: value, updates: 0 };
    change.to = value;
    change.updates++;
    changes.set(path, change);
  }
  return changes;
}

/** Orders path segments with numbers in numeric order, so `ch.2` comes before `ch.10`. */
export function compareSegments(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb)) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Keeps the first {@link MAX_VALUES} entries and says how many there were when it drops some. */
function limited<T>(key: string, entries: T[]) {
  return entries.length > MAX_VALUES
    ? { [key]: entries.slice(0, MAX_VALUES), total: entries.length, truncated: true }
    : { [key]: entries };
}

/** Mixing Station answers HTTP 404 for a path that does not exist on the connected console. */
function unknownPath(path: string) {
  return (error: unknown): never => {
    if (error instanceof MixingStationError && error.status === 404) {
      throw new MixingStationError(
        `There is no parameter or branch at "${path}". Use browse_parameters on its parent, or without a path, to see what exists.`,
      );
    }
    throw error;
  };
}

/** Orders full paths segment by segment, with numbers in numeric order. */
export function comparePaths(a: string, b: string): number {
  const sa = a.split('.');
  const sb = b.split('.');
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const order = compareSegments(sa[i]!, sb[i]!);
    if (order !== 0) return order;
  }
  return sa.length - sb.length;
}

/** The patterns that match none of the paths. */
function unmatched(patterns: readonly string[], paths: Iterable<string>): string[] {
  const found = [...paths];
  return [...new Set(patterns)].filter((pattern) => !found.some((path) => matchesPattern(pattern.split('.'), path)));
}

function nothingMatched(patterns: readonly string[]): MixingStationError {
  const list = [...new Set(patterns)].map((p) => `"${p}"`).join(', ');
  return new MixingStationError(
    `Nothing matched ${list}. Check the paths with browse_parameters: "*" stands for exactly one path segment.`,
  );
}

const join = (parent: string, segment: string) => (parent ? `${parent}.${segment}` : segment);
const titleOf = (name: string | undefined) => (name?.trim() ? name.trim() : null);

/** Explores the parameter tree of the connected console. */
export class ParameterExplorer {
  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
    private readonly socket: MixingStationSocket,
  ) {}

  /** Labels by channel index, such as "0" → "Input 1". */
  async channelLabels(): Promise<Map<string, string>> {
    return new Map(channelsFromInfo(await this.reader.consoleInfo()).map((c) => [String(c.index), c.label]));
  }

  /** Sorts entries by path and adds the channel label to those of `ch.<index>` paths. */
  private async labeled<T>(entries: Map<string, T>): Promise<({ path: string; channel?: string } & T)[]> {
    const labels = await this.channelLabels();
    return [...entries.keys()].sort(comparePaths).map((path) => {
      const [root, index] = path.split('.');
      const channel = root === 'ch' ? labels.get(index!) : undefined;
      return { path, ...(channel ? { channel } : {}), ...entries.get(path)! };
    });
  }

  /** Reads the current values; at most {@link MAX_VALUES}, with `total` and `truncated` when there are more. */
  async read(patterns: readonly string[], format: ValueFormat) {
    const values = await this.socket.readMany(patterns, { format });
    if (values.size === 0) throw nothingMatched(patterns);
    const readings: ParameterReading[] = await this.labeled(
      new Map([...values].map(([path, value]) => [path, { value }])),
    );
    if (format === 'val') await this.nameEnums(readings.slice(0, MAX_VALUES));
    return { ...limited('values', readings), unmatched: unmatched(patterns, values.keys()) };
  }

  /**
   * Reports enums by entry id and name, like describe_parameter: an enum's "val" is not always its id
   * (an enum compressor ratio answers the ratio itself), so enums are read again by position.
   */
  private async nameEnums(readings: ParameterReading[]): Promise<void> {
    for (let i = 0; i < readings.length; i += ENUM_LOOKUPS_AT_ONCE) {
      await Promise.all(
        readings.slice(i, i + ENUM_LOOKUPS_AT_ONCE).map(async (reading) => {
          const answer = await this.http
            .get<DefinitionResponse>(`/console/data/definitions2/${encodePath(reading.path)}`)
            .catch((error: unknown) => {
              // Without a definition the value is reported as read.
              if (error instanceof MixingStationError && error.status === 404) return undefined;
              throw error;
            });
          const enums = answer?.value && enumsOf(answer.value);
          if (!enums) return;
          reading.value = await readValue(this.http, reading.path, enums);
          const name = enums.find((entry) => entry.id === reading.value)?.name;
          if (name !== undefined) reading.name = name;
        }),
      );
    }
  }

  async browse(path: string): Promise<ParameterBranch> {
    const node = await this.http
      .get<PathNode>(path ? `/console/data/paths/${encodePath(path)}` : '/console/data/paths')
      .catch(unknownPath(path));
    // The tree has no empty branches: an answer without parameters or branches is a parameter.
    if (path && !node.val?.length && !node.child) {
      const title = titleOf(node.name);
      throw new MixingStationError(
        `"${path}" is a parameter${title ? ` ("${title}")` : ''}, not a branch. Use describe_parameter or read_parameters on it.`,
      );
    }
    const labels = path === 'ch' ? await this.channelLabels() : undefined;
    return {
      path,
      title: titleOf(node.name),
      parameters: [...(node.val ?? [])].sort(compareSegments).map((name) => join(path, name)),
      branches: Object.entries(node.child ?? {})
        .sort(([a], [b]) => compareSegments(a, b))
        .map(([segment, child]) => {
          const label = labels?.get(segment);
          return { path: join(path, segment), title: titleOf(child.name), ...(label ? { label } : {}) };
        }),
    };
  }

  /** The parameter's definition as Mixing Station gives it. Branches and unknown paths are errors. */
  async definition(path: string): Promise<ParameterDefinition> {
    const answer = await this.http
      .get<DefinitionResponse>(`/console/data/definitions2/${encodePath(path)}`)
      .catch(unknownPath(path));
    if (!answer.value) {
      throw new MixingStationError(`"${path}" is a branch, not a parameter. Use browse_parameters to list what it holds.`);
    }
    return answer.value;
  }

  async describe(path: string): Promise<ParameterDescription> {
    const definition = await this.definition(path);
    return {
      path,
      title: titleOf(definition.title),
      type: definition.type,
      ...(typeof definition.min === 'number' && typeof definition.max === 'number'
        ? { unit: titleOf(definition.unit), min: definition.min, max: definition.max }
        : {}),
      ...(definition.enums ? { values: definition.enums.map(({ id, name }) => ({ id, name })) } : {}),
      ...(definition.constraints ? { constraints: definition.constraints } : {}),
    };
  }

  /** Watches for `durationMs` and reports one change per parameter whose value changed. */
  async watch(patterns: readonly string[], format: ValueFormat, durationMs: number) {
    const { initial, updates } = await this.socket.watch(patterns, { format, durationMs });
    if (initial.size === 0) throw nothingMatched(patterns);
    const changes: ParameterChange[] = await this.labeled(changesFrom(initial, updates));
    return { watched: initial.size, unmatched: unmatched(patterns, initial.keys()), ...limited('changes', changes) };
  }
}
