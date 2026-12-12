import { encodePath, type MixingStationHttp } from './client/http.js';
import type { ParameterValue, ValueResponse } from './client/types.js';
import type { WriteConfig } from './config.js';
import { channelsFromInfo, type ConsoleReader } from './console.js';
import { MixingStationError } from './errors.js';
import type { ParameterExplorer } from './parameters.js';
import { checkWritablePath, planWrite, type WritePlan } from './safety.js';

export interface PreparedWrite extends WritePlan {
  /** Label of the channel a `ch.<index>` path belongs to. */
  channel?: string;
  /** Size of the parameter's range, to tell console rounding from a replaced value. */
  span?: number;
}

export interface AppliedWrite {
  path: string;
  channel?: string;
  previous: ParameterValue;
  requested: number | boolean | string;
  /** What the console applied. During a fade, the fade's target. */
  applied: ParameterValue;
  /** Present when the console applied something other than what was asked, beyond its own rounding. */
  adjusted?: true;
  fadeMs?: number;
}

/** Writes to the console. Every value is planned by safety.ts before it is sent. */
export class ConsoleWriter {
  /** Targets of faded writes that may still be moving, so a relative change does not read mid-fade. */
  private readonly fading = new Map<string, { target: ParameterValue; until: number }>();

  constructor(
    private readonly http: MixingStationHttp,
    private readonly reader: ConsoleReader,
    private readonly explorer: ParameterExplorer,
    private readonly limits: WriteConfig,
  ) {}

  /** The value a write starts from: the target of a fade still running, or the console's value. */
  async current(path: string): Promise<ParameterValue> {
    const fade = this.fading.get(path);
    if (fade && fade.until > Date.now()) return fade.target;
    const answer = await this.http.get<ValueResponse>(`/console/data/get/${encodePath(path)}/val`).catch((error: unknown) => {
      if (error instanceof MixingStationError && error.status === 404) {
        throw new MixingStationError(`There is no parameter at "${path}". Use browse_parameters to see what exists.`);
      }
      throw error;
    });
    return answer.value;
  }

  async prepare(path: string, value: unknown): Promise<PreparedWrite> {
    checkWritablePath(path);
    const definition = await this.explorer.definition(path);
    const current = await this.current(path);
    const [root, index] = path.split('.');
    const channel =
      root === 'ch' ? channelsFromInfo(await this.reader.consoleInfo()).find((c) => String(c.index) === index) : undefined;
    const plan = planWrite({ path, value, definition, current, channelType: channel?.type }, this.limits);
    const span = typeof definition.min === 'number' && typeof definition.max === 'number' ? definition.max - definition.min : undefined;
    return { ...plan, ...(channel ? { channel: channel.label } : {}), ...(span !== undefined ? { span } : {}) };
  }

  async apply(plan: PreparedWrite): Promise<AppliedWrite> {
    const answer = await this.http.post<ValueResponse>(`/console/data/set/${encodePath(plan.path)}/val`, {
      value: plan.value,
      ...(plan.fadeMs ? { fade: plan.fadeMs } : {}),
    });
    if (plan.fadeMs) this.fading.set(plan.path, { target: plan.value, until: Date.now() + plan.fadeMs + 100 });
    return {
      path: plan.path,
      ...(plan.channel ? { channel: plan.channel } : {}),
      previous: plan.previous,
      requested: plan.value,
      applied: answer.value,
      ...(adjusted(plan, answer.value) ? { adjusted: true as const } : {}),
      ...(plan.fadeMs ? { fadeMs: plan.fadeMs } : {}),
    };
  }
}

/** Consoles round numbers to their own steps; anything beyond 1% of the range, or any other change, is reported. */
function adjusted(plan: PreparedWrite, applied: ParameterValue): boolean {
  if (typeof plan.value === 'number' && typeof applied === 'number') {
    return Math.abs(applied - plan.value) > (plan.span ?? 0) * 0.01;
  }
  return !Object.is(applied, plan.value);
}
