import type { ParameterDefinition, ParameterValue } from './client/types.js';
import type { WriteConfig } from './config.js';
import { MixingStationError } from './errors.js';

/**
 * The single place where write limits are enforced. Every write, through any tool, is planned here
 * before anything is sent to Mixing Station.
 */

export interface WriteRequest {
  path: string;
  /** The value asked for, in real units; enums take an id or a name. */
  value: unknown;
  /** The parameter's definition from Mixing Station, never inferred from its value. */
  definition: ParameterDefinition;
  /** The value before the write. During a fade, the fade's target. */
  current: ParameterValue;
  /** Channel type name when the path is under `ch.<index>`, such as "Main" or "Input". */
  channelType?: string | undefined;
  /** For `idca.<n>.mix.*`: the IDCA's members and their fader levels, which the IDCA moves and mutes. */
  members?: { label: string; levelDb: number }[] | undefined;
}

export interface WritePlan {
  path: string;
  /** The value to send, validated against the definition. */
  value: number | boolean | string;
  previous: ParameterValue;
  /** Fade for level changes, in milliseconds. */
  fadeMs?: number;
  /** Why a person has to approve this write, or undefined when no approval is needed. */
  approval?: string;
}

const ROUTING_SEGMENTS = new Set(['routing', 'outRouting', 'fxRouting', 'dirOut']);
const HEADAMP_PARAMETERS = new Set(['+48v', 'gain', 'pad']);
const PROTECTED_TYPES = new Set(['main', 'dca']);

/**
 * EQ gain: parametric `...peq.bands.<n>.gain` and `...peq.selBand.gain` (which moves the selected
 * band), and graphic `...geq.levels.<n>`.
 */
export function isEqGainPath(path: string): boolean {
  const segments = path.split('.');
  if (segments.at(-1) === 'gain' && segments.includes('peq')) return true;
  return segments.at(-3) === 'geq' && segments.at(-2) === 'levels';
}

/** Fader and send levels: `...mix.lvl` and `...mix.sends.<n>.lvl`. */
export function isLevelPath(path: string): boolean {
  const segments = path.split('.');
  return segments.at(-1) === 'lvl' && segments.includes('mix');
}

/** An IDCA's level or mute: `idca.<n>.mix.lvl`, `.on`, or `.rawOn`. It moves or mutes every member. */
function idcaMix(path: string): string | undefined {
  return /^idca\.\d+\.mix\.(lvl|on|rawOn)$/.exec(path)?.[1];
}

const dB = (value: number) => String(Math.round(value * 100) / 100);

function refuse(message: string): never {
  throw new MixingStationError(message);
}

/** Checks the value against the definition and converts it to what Mixing Station expects. */
function validate(path: string, value: unknown, definition: ParameterDefinition): number | boolean | string {
  switch (definition.type) {
    case 'float':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) refuse(`"${path}" takes a number, got ${JSON.stringify(value)}.`);
      if (definition.type === 'integer' && !Number.isInteger(value)) refuse(`"${path}" takes a whole number, got ${value}.`);
      const { min, max } = definition;
      if (typeof min === 'number' && typeof max === 'number' && (value < min || value > max)) {
        const unit = definition.unit?.trim() ? ` ${definition.unit.trim()}` : '';
        refuse(`${value}${unit} is outside the range of "${path}", ${min} to ${max}${unit}.`);
      }
      return value;
    }
    case 'boolean':
      if (typeof value !== 'boolean') refuse(`"${path}" takes true or false, got ${JSON.stringify(value)}.`);
      return value;
    case 'enum': {
      const choices = definition.enums ?? [];
      const match = choices.find((c) => c.id === value || (typeof value === 'string' && c.name.toLowerCase() === value.trim().toLowerCase()));
      if (!match) {
        const list = choices.map((c) => `${c.id} (${c.name})`).join(', ');
        refuse(`${JSON.stringify(value)} is not a value of "${path}". Choose one of: ${list}.`);
      }
      return match.id;
    }
    case 'string': {
      if (typeof value !== 'string') refuse(`"${path}" takes text, got ${JSON.stringify(value)}.`);
      for (const constraint of definition.constraints ?? []) {
        const maxLength = /^Max length (\d+)$/.exec(constraint);
        if (maxLength && value.length > Number(maxLength[1])) refuse(`"${path}" takes at most ${maxLength[1]} characters, got ${value.length}.`);
        // Printable ASCII only: control characters are refused too.
        if (constraint === 'ASCII text' && !/^[\x20-\x7e]*$/.test(value)) refuse(`"${path}" takes ASCII text only.`);
      }
      return value;
    }
    default:
      return refuse(`"${path}" has type "${definition.type}", which this server cannot validate, so it will not write it.`);
  }
}

/** Why a change needs a person's approval, if it does. */
function approvalReason(request: WriteRequest, value: number | boolean | string, limits: WriteConfig): string | undefined {
  const { path, current, channelType } = request;
  const segments = path.split('.');
  const last = segments.at(-1)!;
  const protectedChannel = channelType !== undefined && PROTECTED_TYPES.has(channelType.toLowerCase());

  if (Object.is(value, current)) return undefined;
  const idca = idcaMix(path);
  if (idca) return idcaApproval(request, idca, value, limits);
  const headamp = segments.indexOf('headamp');
  if (headamp >= 0 && headamp < segments.length - 1 && HEADAMP_PARAMETERS.has(last)) {
    return `changes ${last === '+48v' ? 'phantom power' : last === 'pad' ? 'the pad' : 'preamp gain'} on "${path}"`;
  }
  if (segments.some((s) => ROUTING_SEGMENTS.has(s)) || path.endsWith('cfg.srcSel')) return `changes routing or patching on "${path}"`;
  if (segments[0] === 'mutegrp') return `changes a mute group on "${path}"`;
  if (protectedChannel && last === 'on' && segments.at(-2) === 'mix' && value === false) return `mutes the ${channelType} channel ("${path}")`;
  const decibels = request.definition.unit?.trim() === 'dB';
  if ((isLevelPath(path) || decibels) && typeof value === 'number') {
    const before = typeof current === 'number' ? current : -Infinity;
    if (protectedChannel && value < before && segments.length === 4) return `lowers the ${channelType} fader from ${before} to ${value} dB`;
    // Only faders and sends come up from the bottom freely; any other gain in dB keeps the step rule.
    const base = isLevelPath(path) ? Math.max(before, limits.bringUpDb) : before;
    if ((!isLevelPath(path) || value > limits.bringUpDb) && value - base > limits.maxStepDb) {
      return `raises "${path}" from ${before === -Infinity ? 'nothing' : `${before} dB`} to ${value} dB, more than ${limits.maxStepDb} dB above ${base === limits.bringUpDb && before < limits.bringUpDb ? `the ${limits.bringUpDb} dB bring-up level` : 'the current level'}`;
    }
  }
  return undefined;
}

/**
 * An IDCA moves every member by its own change and mutes them all (Mixing Station 3.2.4, #8), so the
 * rules for faders apply to each member's resulting level, and muting or lowering it is like a DCA's.
 */
function idcaApproval(request: WriteRequest, leaf: string, value: number | boolean | string, limits: WriteConfig): string | undefined {
  const { path, members = [] } = request;
  const labels = members.map((m) => m.label).join(', ') || 'no members';
  if (leaf !== 'lvl') return value === false ? `mutes every member of "${path}": ${labels}` : undefined;
  const delta = (value as number) - (request.current as number);
  if (delta < 0) return `lowers every member of "${path}" by ${dB(-delta)} dB: ${labels}`;
  for (const { label, levelDb } of members) {
    const after = levelDb + delta;
    const base = Math.max(levelDb, limits.bringUpDb);
    if (after > limits.bringUpDb && after - base > limits.maxStepDb) {
      const from = base === limits.bringUpDb && levelDb < limits.bringUpDb ? `the ${limits.bringUpDb} dB bring-up level` : 'the current level';
      return `raises ${label} from ${dB(levelDb)} to ${dB(after)} dB through "${path}", more than ${limits.maxStepDb} dB above ${from}`;
    }
  }
  return undefined;
}

/** Refuses paths this server never writes, before anything is read about them. */
export function checkWritablePath(path: string): void {
  // Mixing Station also resolves "ch.046", "ch.+46", "ch..46", and "ch.46." to ch.46, which the
  // checks below would not recognize. Only the canonical form gets through.
  const canonical = path.split('.').every((segment) => segment !== '' && (!/^\+?\d+$/.test(segment) || /^(0|[1-9]\d*)$/.test(segment)));
  if (!canonical) {
    refuse(`"${path}" is not a canonical parameter path. Write it as browse_parameters lists it, such as "ch.0.mix.lvl".`);
  }
  if (path.split('.')[0] === 'show') refuse(`"${path}" loads or selects scenes, which this server does not write.`);
  if (/^idca\.\d+\.idca\.members$/.test(path)) refuse(`"${path}" lists an IDCA's members; change them with set_idca_members.`);
}

/** Plans one write, or refuses it with a message that says why and what the limit is. */
export function planWrite(request: WriteRequest, limits: WriteConfig): WritePlan {
  const { path, definition, current } = request;
  checkWritablePath(path);
  const value = validate(path, request.value, definition);
  const level = isLevelPath(path);
  if (idcaMix(path) === 'lvl' && typeof value === 'number') {
    // Fail closed: without its members, an IDCA's reach is unknown.
    if (!request.members) refuse(`"${path}" moves an IDCA whose members are unknown, so it was not changed.`);
    const delta = value - (request.current as number);
    const over = request.members.find((m) => m.levelDb + delta > limits.maxLevelDb);
    if (over) {
      refuse(
        `Moving "${path}" by ${dB(delta)} dB would take ${over.label} to ${dB(over.levelDb + delta)} dB, above the ${limits.maxLevelDb} dB ` +
          'ceiling for levels (MIXING_STATION_MAX_LEVEL_DB), so it was not changed.',
      );
    }
  }
  if (level && typeof value === 'number' && value > limits.maxLevelDb) {
    refuse(`${value} dB is above the ${limits.maxLevelDb} dB ceiling for levels (MIXING_STATION_MAX_LEVEL_DB), so "${path}" was not changed.`);
  }
  // Fail closed: a channel path whose channel is unknown would skip the Main and DCA checks.
  if (path.split('.')[0] === 'ch' && request.channelType === undefined) {
    refuse(`"${path}" names no channel on this console. Use list_channels to see the channel indices.`);
  }
  if (isEqGainPath(path) && typeof value === 'number' && value > limits.maxEqBoostDb) {
    refuse(`${value} dB is above the ${limits.maxEqBoostDb} dB ceiling for EQ gain (MIXING_STATION_MAX_EQ_BOOST_DB), so "${path}" was not changed.`);
  }
  const approval = approvalReason(request, value, limits);
  return {
    path,
    value,
    previous: current,
    ...(level && limits.fadeMs > 0 ? { fadeMs: limits.fadeMs } : {}),
    ...(approval ? { approval } : {}),
  };
}
