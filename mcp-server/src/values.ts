import { encodePath, type MixingStationHttp } from './client/http.js';
import type { ParameterDefinition, ParameterValue, ValueResponse } from './client/types.js';
import { MixingStationError } from './errors.js';

export type EnumEntry = { id: number; name: string };

/**
 * An enum's "norm" is its position in the definition's list. Its "val" is usually the entry's id, but
 * not always: an enum compressor ratio's "val" is the ratio itself. So enums are read and written by
 * position and reported by id.
 */
export function enumsOf(definition: ParameterDefinition): EnumEntry[] | undefined {
  return definition.type === 'enum' ? definition.enums : undefined;
}

export function idAt(enums: EnumEntry[], norm: unknown): ParameterValue {
  const entry = typeof norm === 'number' ? enums[Math.round(norm * (enums.length - 1))] : undefined;
  if (!entry) throw new MixingStationError(`Mixing Station answered ${JSON.stringify(norm)}, which is not a position in the list.`);
  return entry.id;
}

export function normOf(enums: EnumEntry[], id: unknown): number {
  return enums.length > 1 ? enums.findIndex((entry) => entry.id === id) / (enums.length - 1) : 0;
}

/** A parameter's value in real units, or an enum's id. */
export async function readValue(http: MixingStationHttp, path: string, enums?: EnumEntry[]): Promise<ParameterValue> {
  const answer = await http
    .get<ValueResponse>(`/console/data/get/${encodePath(path)}/${enums ? 'norm' : 'val'}`)
    .catch((error: unknown) => {
      if (error instanceof MixingStationError && error.status === 404) {
        throw new MixingStationError(`There is no parameter at "${path}". Use browse_parameters to see what exists.`);
      }
      throw error;
    });
  return enums ? idAt(enums, answer.value) : answer.value;
}
