import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';
import { qu24State } from './support/qu24.js';

const WRITE_TOOLS = ['set_channel_mix', 'set_channel_processing', 'set_channel_send', 'set_graphic_eq', 'set_parameter'];

/**
 * Qu-24 fixture (see support/qu24.ts). Input 1 (ch.0) is at -5.04 dB and unmuted, Input 4 (ch.3) at
 * -90 dB, and Main 1 (ch.46) at -2 dB and unmuted. Definitions of ch.46 and the mute groups were
 * captured from the same app (Mixing Station 3.2.4, offline Qu-24); the fixture only holds ch.0's.
 */
function state() {
  const s = qu24State();
  s.definitions!['ch.46.mix.lvl'] = { unit: 'dB', tap: false, min: -90, max: 10, delta: 0.040000003, title: 'Level', type: 'float' };
  s.definitions!['ch.46.mix.on'] = { type: 'boolean' };
  s.definitions!['mutegrp.0.mute'] = { type: 'boolean' };
  s.definitions!['ch.3.mix.lvl'] = s.definitions!['ch.0.mix.lvl'];
  s.definitions!['ch.1.mix.on'] = s.definitions!['ch.0.mix.on'];
  // Mix 1's graphic EQ band, as captured from the same app.
  s.definitions!['ch.31.geq.levels.19'] = { unit: 'dB', tap: false, min: -12, max: 12, delta: 0.050000004, title: 'Gain', type: 'float' };
  s.definitions!['ch.0.dyn.gain'] = { unit: 'dB', tap: false, min: 0, max: 18, delta: 0.1, title: 'Gain', type: 'float' };
  Object.assign(s.values, {
    'ch.0.headamp.+48v': false,
    'ch.0.headamp.gain': 10,
    'ch.0.routing.srcCfg.0': 0,
    'ch.0.cfg.srcSel': 0,
    'ch.0.dyn.mode': 0,
    'ch.31.geq.levels.19': 0,
    'ch.0.peq.bands.1.gain': 0,
    'ch.0.peq.selBand.gain': 0,
    'ch.0.dyn.ratio': 1, // 1:1, the offline default; an enum ratio's "val" is the ratio itself.
    'ch.0.mix.sends.0.lvl': -90,
    'ch.0.dyn.gain': 0,
    'mutegrp.0.mute': false,
    'show.load': false,
  });
  return s;
}

let fake: FakeMixingStation;
let mcp: Harness;
const open: Harness[] = [];

/** A client with writes enabled and approvals answered as given. Default limits unless overridden. */
async function writer(options: HarnessOptions = {}): Promise<Harness> {
  const client = await connectHarness(fake.port, { elicitation: 'accept', ...options, write: { enabled: true, ...options.write } });
  open.push(client);
  return client;
}

beforeEach(async () => {
  fake = await startFakeMixingStation(state());
  mcp = await writer();
});

afterEach(async () => {
  for (const client of open.splice(0)) await client.close();
  await fake.close();
});

describe('write tools', () => {
  it('are not registered while writes are disabled, which is the default', async () => {
    const readOnly = await connectHarness(fake.port);
    open.push(readOnly);
    const names = await readOnly.listToolNames();
    for (const tool of WRITE_TOOLS) expect(names).not.toContain(tool);
  });

  it('are registered and marked destructive when writes are enabled', async () => {
    const annotations = await mcp.toolAnnotations();
    for (const tool of WRITE_TOOLS) expect(annotations[tool]).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(annotations['read_parameters']).toMatchObject({ readOnlyHint: true });
  });
});

describe('set_channel_mix', () => {
  it('sets a level with a fade and returns the previous value', async () => {
    const result = await mcp.call('set_channel_mix', { name: 'Input 1', levelDb: -10 });
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({
      changes: [{ path: 'ch.0.mix.lvl', channel: 'Input 1', previous: -5.0390625, requested: -10, applied: -10, fadeMs: 200 }],
    });
    expect(fake.writes).toEqual([{ path: 'ch.0.mix.lvl', format: 'val', value: -10, fade: 200 }]);
  });

  it('mutes by writing mix.on = false, without a fade', async () => {
    const result = await mcp.call('set_channel_mix', { index: 0, muted: true });
    expect(result.data).toMatchObject({ changes: [{ path: 'ch.0.mix.on', previous: true, applied: false }] });
    expect(fake.writes).toEqual([{ path: 'ch.0.mix.on', format: 'val', value: false }]);
  });

  it('applies a relative change from the target of a fade still running, not from a value mid-fade', async () => {
    await mcp.call('set_channel_mix', { name: 'Kick', levelDb: -8 });
    fake.state.values['ch.0.mix.lvl'] = -6.5; // What the console reads while the fade is still moving.
    const result = await mcp.call('set_channel_mix', { name: 'Kick', levelChangeDb: -3 });
    expect(result.data).toMatchObject({ changes: [{ previous: -8, requested: -11 }] });
  });

  it('refuses an ambiguous name, a channel without pan, and conflicting arguments', async () => {
    fake.state.values['ch.1.cfg.name'] = 'Kick';
    expect((await mcp.call('set_channel_mix', { name: 'Kick', levelDb: -10 })).text).toMatch(/matches several channels/);
    expect((await mcp.call('set_channel_mix', { name: 'Mix 1', pan: 5 })).text).toBe('Mix 1 has no pan.');
    expect((await mcp.call('set_channel_mix', { index: 0, levelDb: -10, levelChangeDb: 1 })).text).toBe(
      'Give "levelDb" or "levelChangeDb", not both.',
    );
    expect(fake.writes).toEqual([]);
  });
});

describe('the level ceiling', () => {
  const ceiling = /above the 0 dB ceiling for levels \(MIXING_STATION_MAX_LEVEL_DB\)/;

  it.each([
    ['set_channel_mix absolute', 'set_channel_mix', { index: 0, levelDb: 3 }],
    ['set_channel_mix relative', 'set_channel_mix', { index: 0, levelChangeDb: 8 }],
    ['set_parameter on a fader', 'set_parameter', { path: 'ch.0.mix.lvl', value: 3 }],
    ['set_parameter on a send', 'set_parameter', { path: 'ch.0.mix.sends.0.lvl', value: 0.5 }],
  ])('refuses a level above it through %s, stating the limit', async (_label, tool, args) => {
    const result = await mcp.call(tool, args);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(ceiling);
    expect(fake.writes).toEqual([]);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it('follows the configured ceiling', async () => {
    const strict = await writer({ write: { maxLevelDb: -10 } });
    expect((await strict.call('set_channel_mix', { index: 0, levelDb: -8 })).text).toMatch(/above the -10 dB ceiling/);
  });
});

describe('the EQ boost ceiling', () => {
  it.each(['ch.0.peq.bands.1.gain', 'ch.0.peq.selBand.gain', 'ch.31.geq.levels.19'])('refuses EQ gain above it on "%s", stating the limit', async (path) => {
    const result = await mcp.call('set_parameter', { path, value: 6.5 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(`6.5 dB is above the 6 dB ceiling for EQ gain (MIXING_STATION_MAX_EQ_BOOST_DB), so "${path}" was not changed.`);
    expect(fake.writes).toEqual([]);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it('stops a graphic EQ band from reaching +12 dB in two steps that each need no approval', async () => {
    expect((await mcp.call('set_parameter', { path: 'ch.31.geq.levels.19', value: 6 })).isError).toBe(false);
    const second = await mcp.call('set_parameter', { path: 'ch.31.geq.levels.19', value: 12 });
    expect(second.text).toMatch(/12 dB is above the 6 dB ceiling for EQ gain/);
    expect(fake.state.values['ch.31.geq.levels.19']).toBe(6);
  });

  it('allows a boost up to it, and follows the configured ceiling', async () => {
    expect((await mcp.call('set_parameter', { path: 'ch.0.peq.bands.1.gain', value: 6 })).isError).toBe(false);
    const strict = await writer({ write: { maxEqBoostDb: 2 } });
    expect((await strict.call('set_parameter', { path: 'ch.0.peq.bands.1.gain', value: 3 })).text).toMatch(/above the 2 dB ceiling for EQ gain/);
  });
});

describe('approval of large increases', () => {
  it('needs none to bring a channel up from the bottom to the bring-up level', async () => {
    const result = await mcp.call('set_channel_mix', { name: 'Input 4', levelDb: -20 });
    expect(result.isError).toBe(false);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it('needs none for a raise within the step limit', async () => {
    expect((await mcp.call('set_channel_mix', { name: 'Input 1', levelChangeDb: 5 })).isError).toBe(false);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it('asks the person above the bring-up level and applies the change when they accept', async () => {
    const result = await mcp.call('set_channel_mix', { name: 'Input 4', levelDb: -10 });
    expect(mcp.approvalRequests).toHaveLength(1);
    expect(mcp.approvalRequests[0]).toMatch(/Input 4: raises "ch\.3\.mix\.lvl" from -90 dB to -10 dB, more than 6 dB above the -20 dB bring-up level/);
    expect(result.isError).toBe(false);
    expect(fake.writes).toEqual([{ path: 'ch.3.mix.lvl', format: 'val', value: -10, fade: 200 }]);
  });

  it.each(['decline', 'cancel', 'accept-unchecked'] as const)('refuses the change when the person answers %s', async (answer) => {
    const client = await writer({ elicitation: answer });
    const result = await client.call('set_channel_mix', { name: 'Input 4', levelDb: -10 });
    expect(client.approvalRequests).toHaveLength(1);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Not changed: the person did not approve the change/);
    expect(fake.writes).toEqual([]);
  });

  it('refuses the change when the client cannot ask for approval', async () => {
    const client = await writer({ elicitation: 'unsupported' });
    const result = await client.call('set_parameter', { path: 'ch.3.mix.lvl', value: -10 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/needs a person's approval .* this MCP client cannot ask for it/);
    expect(fake.writes).toEqual([]);
  });

  it('asks again when the console changed between the question and the answer', async () => {
    mcp.beforeNextAnswer(() => (fake.state.values['ch.3.mix.lvl'] = -40));
    const result = await mcp.call('set_channel_mix', { name: 'Input 4', levelDb: -10 });
    expect(mcp.approvalRequests).toHaveLength(2);
    expect(mcp.approvalRequests[1]).toMatch(/from -40 dB to -10 dB/);
    expect(result.isError).toBe(false);
  });

  it('follows the configured step limit and bring-up level', async () => {
    const strict = await writer({ write: { maxStepDb: 2, bringUpDb: -40 } });
    await strict.call('set_channel_mix', { name: 'Input 4', levelDb: -30 });
    expect(strict.approvalRequests[0]).toMatch(/more than 2 dB above the -40 dB bring-up level/);
  });
});

describe('approval of high-risk changes', () => {
  it.each([
    ['phantom power', { path: 'ch.0.headamp.+48v', value: true }, /changes phantom power/],
    ['preamp gain', { path: 'ch.0.headamp.gain', value: 11 }, /changes preamp gain/],
    ['input patching', { path: 'ch.0.routing.srcCfg.0', value: 1 }, /changes routing or patching/],
    ['source selection', { path: 'ch.0.cfg.srcSel', value: 'On' }, /changes routing or patching/],
    ['a mute group', { path: 'mutegrp.0.mute', value: true }, /changes a mute group/],
    ['muting the main output', { path: 'ch.46.mix.on', value: false }, /mutes the Main channel/],
    ['lowering the main output', { path: 'ch.46.mix.lvl', value: -10 }, /lowers the Main fader/],
  ])('asks before %s, whatever the size', async (_label, args, reason) => {
    const declining = await writer({ elicitation: 'decline' });
    const result = await declining.call('set_parameter', args);
    expect(declining.approvalRequests[0]).toMatch(reason);
    expect(result.isError).toBe(true);
    expect(fake.writes).toEqual([]);
    const accepted = await mcp.call('set_parameter', args);
    expect(accepted.isError).toBe(false);
    expect(fake.writes).toHaveLength(1);
  });

  it('asks before muting the main output through set_channel_mix too', async () => {
    await mcp.call('set_channel_mix', { name: 'Main 1', muted: true });
    expect(mcp.approvalRequests[0]).toMatch(/Main 1: mutes the Main channel/);
  });

  it('needs no approval to unmute the main output', async () => {
    fake.state.values['ch.46.mix.on'] = false;
    await mcp.call('set_parameter', { path: 'ch.46.mix.on', value: true });
    expect(mcp.approvalRequests).toEqual([]);
  });
});

describe('paths written in another form', () => {
  // Mixing Station 3.2.4 reads "ch.046", "ch.+46", "ch..46", and a trailing "." as ch.46 (Main 1 on the Qu-24).
  it.each(['ch.046.mix.on', 'ch.+46.mix.on', 'ch..46.mix.on', 'ch.46.mix.on.'])('refuses "%s" instead of missing the Main check', async (path) => {
    const result = await mcp.call('set_parameter', { path, value: false });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(`"${path}" is not a canonical parameter path. Write it as browse_parameters lists it, such as "ch.0.mix.lvl".`);
    expect(fake.writes).toEqual([]);
    expect(mcp.approvalRequests).toEqual([]);
  });
});

describe('a channel the console information does not list', () => {
  it('is refused rather than written without the Main and DCA checks', async () => {
    fake.state.values['ch.60.mix.on'] = true;
    fake.state.definitions!['ch.60.mix.on'] = { type: 'boolean' };
    const channels = (fake.state.paths as { child: Record<string, { child: Record<string, unknown> }> }).child['ch']!.child;
    channels['60'] = { name: '', child: { mix: { name: '', val: ['on'] } } };
    const result = await mcp.call('set_parameter', { path: 'ch.60.mix.on', value: false });
    expect(result.text).toBe('"ch.60.mix.on" names no channel on this console. Use list_channels to see the channel indices.');
    expect(fake.writes).toEqual([]);
  });
});

describe('other gain in dB', () => {
  it('asks before raising any dB parameter by more than the step limit', async () => {
    const declining = await writer({ elicitation: 'decline' });
    const result = await declining.call('set_parameter', { path: 'ch.0.dyn.gain', value: 12 });
    expect(declining.approvalRequests[0]).toMatch(/raises "ch\.0\.dyn\.gain" from 0 dB to 12 dB, more than 6 dB above the current level/);
    expect(result.isError).toBe(true);
    expect(fake.writes).toEqual([]);
  });

  it('needs no approval for a raise within the step limit', async () => {
    expect((await mcp.call('set_parameter', { path: 'ch.0.dyn.gain', value: 6 })).isError).toBe(false);
    expect(mcp.approvalRequests).toEqual([]);
  });
});

describe('set_parameter validation against the definition', () => {
  it.each([
    ['a number out of range', { path: 'ch.0.mix.pan', value: 99 }, '99 is outside the range of "ch.0.mix.pan", -37 to 37.'],
    ['text for a number', { path: 'ch.0.mix.lvl', value: 'loud' }, '"ch.0.mix.lvl" takes a number, got "loud".'],
    ['a number for a switch', { path: 'ch.0.mix.on', value: 1 }, '"ch.0.mix.on" takes true or false, got 1.'],
    ['true for a fader', { path: 'ch.0.mix.lvl', value: true }, '"ch.0.mix.lvl" takes a number, got true.'],
    [
      'an unknown enum value',
      { path: 'ch.0.dyn.mode', value: 7 },
      '7 is not a value of "ch.0.dyn.mode". Choose one of: 0 (Manual Peak), 1 (Manual RMS), 2 (Auto Opto), 3 (Auto Punch).',
    ],
    ['a name that is too long', { path: 'ch.0.cfg.name', value: 'TOOLONGNAME' }, '"ch.0.cfg.name" takes at most 6 characters, got 11.'],
    ['a scene path', { path: 'show.load', value: true }, '"show.load" loads or selects scenes, which this server does not write.'],
    ['a branch', { path: 'ch.0.mix', value: 0 }, '"ch.0.mix" is a branch, not a parameter. Use browse_parameters to list what it holds.'],
  ])('refuses %s', async (_label, args, message) => {
    const result = await mcp.call('set_parameter', args);
    expect(result.isError).toBe(true);
    expect(result.text).toBe(message);
    expect(fake.writes).toEqual([]);
  });

  it('accepts an enum by name and sends its id', async () => {
    const result = await mcp.call('set_parameter', { path: 'ch.0.dyn.mode', value: 'manual rms' });
    expect(result.data).toMatchObject({ changes: [{ requested: 1, applied: 1 }] });
  });

  it('writes an enum by its position, since a ratio enum\'s "val" is the ratio and not the id', async () => {
    const result = await mcp.call('set_parameter', { path: 'ch.0.dyn.ratio', value: '4:1' });
    expect(result.data).toMatchObject({ changes: [{ previous: 0, requested: 12, applied: 12 }] });
    expect(fake.state.values['ch.0.dyn.ratio']).toBe(4);
  });

  it('reports when the console applied something other than what was asked', async () => {
    // The real Qu-24 silently replaces enum ids it does not support with 0.
    fake.applies = (path, value) => (path === 'ch.0.dyn.mode' ? 0 : value);
    const result = await mcp.call('set_parameter', { path: 'ch.0.dyn.mode', value: 'Auto Opto' });
    expect(result.data).toMatchObject({ changes: [{ requested: 2, applied: 0, adjusted: true }] });
  });

  it('does not flag the console rounding a level to its own step', async () => {
    fake.applies = (path, value) => (path === 'ch.0.mix.lvl' ? -12.558594 : value);
    const result = await mcp.call('set_parameter', { path: 'ch.0.mix.lvl', value: -12.5 });
    expect((result.data!.changes as Record<string, unknown>[])[0]).not.toHaveProperty('adjusted');
  });
});

describe('undo', () => {
  it('restores the previous value from a write response', async () => {
    const write = await mcp.call('set_channel_mix', { name: 'Input 1', pan: 20 });
    const { path, previous } = (write.data!.changes as { path: string; previous: number }[])[0]!;
    await mcp.call('set_parameter', { path, value: previous });
    expect(fake.state.values['ch.0.mix.pan']).toBe(-9.999998);
  });
});
