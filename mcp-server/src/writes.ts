import { encodePath, type MixingStationHttp } from './client/http.js';
import type { ParameterValue, ValueResponse } from './client/types.js';
import type { WriteConfig } from './config.js';
import { channelsFromInfo, type ConsoleReader } from './console.js';
import type { ParameterExplorer } from './parameters.js';
import { checkWritablePath, planWrite, type WritePlan } from './safety.js';
import { type EnumEntry, enumsOf, idAt, normOf, readValue } from './values.js';

export interface PreparedWrite extends WritePlan {
  /** Label of the channel a `ch.<index>` path belongs to. */
  channel?: string;
  /** Size of the parameter's range, to tell console rounding from a replaced value. */
  span?: number;
  /** An enum's entries, in the definition's order. */
  enums?: EnumEntry[];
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
  async current(path: string, enums?: EnumEntry[]): Promise<ParameterValue> {
    const fade = this.fading.get(path);
    if (fade && fade.until > Date.now()) return fade.target;
    return readValue(this.http, path, enums);
  }

  async prepare(path: string, value: unknown): Promise<PreparedWrite> {
    checkWritablePath(path);
    const definition = await this.explorer.definition(path);
    const enums = enumsOf(definition);
    const current = await this.current(path, enums);
    const [root, index] = path.split('.');
    const channel =
      root === 'ch' ? channelsFromInfo(await this.reader.consoleInfo()).find((c) => String(c.index) === index) : undefined;
    const idca = /^idca\.(\d+)\.mix\./.exec(path);
    const members = idca ? await this.idcaMembers(Number(idca[1])) : undefined;
    const plan = planWrite({ path, value, definition, current, channelType: channel?.type, members }, this.limits);
    const span = typeof definition.min === 'number' && typeof definition.max === 'number' ? definition.max - definition.min : undefined;
    return {
      ...plan,
      ...(channel ? { channel: channel.label } : {}),
      ...(span !== undefined ? { span } : {}),
      ...(enums ? { enums } : {}),
    };
  }

  /** An IDCA's members with their fader levels; `idca.<n>.idca.members` lists their data indices. */
  private async idcaMembers(n: number): Promise<{ label: string; levelDb: number }[]> {
    const listed = String(await readValue(this.http, `idca.${n}.idca.members`));
    const channels = channelsFromInfo(await this.reader.consoleInfo());
    const members = [];
    for (const index of listed.split(',').filter((i) => i.trim() !== '')) {
      const label = channels.find((c) => String(c.index) === index.trim())?.label ?? `channel ${index}`;
      members.push({ label, levelDb: Number(await this.current(`ch.${index.trim()}.mix.lvl`)) });
    }
    return members;
  }

  async apply(plan: PreparedWrite): Promise<AppliedWrite> {
    const { enums } = plan;
    const answer = await this.http.post<ValueResponse>(`/console/data/set/${encodePath(plan.path)}/${enums ? 'norm' : 'val'}`, {
      value: enums ? normOf(enums, plan.value) : plan.value,
      ...(plan.fadeMs ? { fade: plan.fadeMs } : {}),
    });
    const applied = enums ? idAt(enums, answer.value) : answer.value;
    if (plan.fadeMs) this.fading.set(plan.path, { target: plan.value, until: Date.now() + plan.fadeMs + 100 });
    return {
      path: plan.path,
      ...(plan.channel ? { channel: plan.channel } : {}),
      previous: plan.previous,
      requested: plan.value,
      applied,
      ...(adjusted(plan, applied) ? { adjusted: true as const } : {}),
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
