import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 in offline mode. Which bus each send feeds was checked in the
 * Mixing Station UI (#23): on the SQ-5 and Ui24, Input 1's send 1 is Mix 2, and the SQ-5's send 13 and the
 * Ui24's send 17 are FX 2; on the Qu-24, send 9 is FX 1 (#35). Bus names are the captured mixTargets names.
 */
function load(fixture: string): FakeState {
  return JSON.parse(readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8')) as FakeState;
}

let fake: FakeMixingStation;
const open: Harness[] = [];

async function client(options: HarnessOptions = {}): Promise<Harness> {
  const harness = await connectHarness(fake.port, options);
  open.push(harness);
  return harness;
}

const writer = (options: HarnessOptions = {}) => client({ elicitation: 'accept', ...options, write: { enabled: true, ...options.write } });

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close();
  await fake.close();
});

type Send = { send: number; bus: string; busLabel?: string; levelDb?: number; on: boolean; assignment?: boolean };

const QU24_INPUT_BUSES = [
  'Mix 1', 'Mix 2', 'Mix 3', 'Mix 4', 'StMix 5-6', 'StMix 7-8', 'StMix 9-10', 'StGrp 1-2', 'StGrp 3-4',
  'FxSnd 1', 'FxSnd 2', 'FxSnd 3', 'FxSnd 4',
];

describe('get_channel_sends', () => {
  it('lists every send of Input 1 with the bus it feeds, in send order (Qu-24)', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await client()).call('get_channel_sends', { index: 0 });
    expect(result.isError, result.text).toBe(false);
    const sends = result.data!.sends as Send[];
    expect(sends.map((s) => s.bus)).toEqual(QU24_INPUT_BUSES);
    expect(sends.map((s) => s.send)).toEqual([...Array(13).keys()]);
    expect(sends[1]).toMatchObject({ bus: 'Mix 2', busLabel: 'Mix 2', levelDb: -90, on: true });
    expect(sends[4]).toMatchObject({ bus: 'StMix 5-6', busLabel: 'St Mix 1' });
    expect(sends[7]).toMatchObject({ bus: 'StGrp 1-2', assignment: true });
    expect(sends[7]).not.toHaveProperty('levelDb');
  });

  it('maps a mix to the matrices it feeds (Qu-24 Mix 1)', async () => {
    const state = load('qu24-prepared.json');
    // The capture holds values for channel 1 only.
    for (const send of [0, 1]) Object.assign(state.values, { [`ch.31.mix.sends.${send}.lvl`]: -90, [`ch.31.mix.sends.${send}.on`]: true });
    fake = await startFakeMixingStation(state);
    const result = await (await client()).call('get_channel_sends', { name: 'Mix 1' });
    expect((result.data!.sends as Send[]).map((s) => s.bus)).toEqual(['StMtx 1-2', 'StMtx 3-4']);
  });

  it('refuses a channel whose sends do not match the bus list, rather than guess', async () => {
    const state = load('qu24-prepared.json');
    const targets = (state.mixTargets as { targets: { name: string }[] }).targets;
    targets.splice(targets.findIndex((t) => t.name === 'FxSnd 4'), 1);
    fake = await startFakeMixingStation(state);
    expect((await (await client()).call('get_channel_sends', { index: 0 })).text).toBe(
      'Input 1 has 13 sends, but Mixing Station lists 12 buses for it, so its sends cannot be matched to buses.',
    );
  });
});

describe('set_channel_send', () => {
  it.each([
    ['qu24-prepared.json', 'Mix 2', 1],
    ['x32-offline.json', 'Bus 2', 1],
    ['tf-offline.json', 'Mix 2', 1],
    ['sq-offline.json', 'Mix 2', 1],
    ['ui24-offline.json', 'Mix 2', 1],
    ['sq-offline.json', 'FxSnd 2', 13],
    ['ui24-offline.json', 'FxSnd 02', 17],
    ['qu24-prepared.json', 'FxSnd 1', 9],
  ])('on %s, sets Input 1 to %s at -10 dB on send %i', async (fixture, bus, send) => {
    fake = await startFakeMixingStation(load(fixture));
    const result = await (await writer()).call('set_channel_send', { index: 0, bus, levelDb: -10 });
    expect(result.isError, result.text).toBe(false);
    expect(fake.writes).toEqual([expect.objectContaining({ path: `ch.0.mix.sends.${send}.lvl`, value: -10 })]);
  });

  it('finds a bus by the name given to its channel', async () => {
    const state = load('qu24-prepared.json');
    state.values['ch.32.cfg.name'] = 'Monitors';
    fake = await startFakeMixingStation(state);
    await (await writer()).call('set_channel_send', { index: 0, bus: 'Monitors', levelDb: -10 });
    expect(fake.writes).toEqual([expect.objectContaining({ path: 'ch.0.mix.sends.1.lvl' })]);
  });

  it('refuses an unknown bus, listing the buses', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await writer()).call('set_channel_send', { index: 0, bus: 'Mix 9', levelDb: -10 });
    expect(result.text).toBe(`Input 1 has no send to "Mix 9". Its buses: ${QU24_INPUT_BUSES.join(', ')}.`);
    expect(fake.writes).toEqual([]);
  });

  it('refuses an ambiguous bus, listing the buses it could be', async () => {
    const state = load('qu24-prepared.json');
    state.values['ch.33.cfg.name'] = 'Mix 2';
    fake = await startFakeMixingStation(state);
    const result = await (await writer()).call('set_channel_send', { index: 0, bus: 'Mix 2', levelDb: -10 });
    expect(result.text).toBe('"Mix 2" could be Mix 2 or Mix 3. Name the bus exactly.');
    expect(fake.writes).toEqual([]);
  });

  it('starts a relative change from the minimum when the send reads -99, which is -∞', async () => {
    const state = load('qu24-prepared.json');
    state.values['ch.0.mix.sends.9.lvl'] = -99; // As a real Qu-24 reported it (#35).
    fake = await startFakeMixingStation(state);
    const result = await (await writer()).call('set_channel_send', { index: 0, bus: 'FxSnd 1', levelChangeDb: 6 });
    expect(result.isError, result.text).toBe(false);
    expect(fake.writes).toEqual([expect.objectContaining({ path: 'ch.0.mix.sends.9.lvl', value: -84 })]);
  });

  it('refuses a level on an assignment, and switches it', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const mcp = await writer();
    expect((await mcp.call('set_channel_send', { index: 0, bus: 'StGrp 1-2', levelDb: -10 })).text).toBe(
      'Input 1 is assigned to StGrp 1-2 without a send level; it can only be switched on or off.',
    );
    const on = await mcp.call('set_channel_send', { index: 0, bus: 'StGrp 1-2', on: false });
    expect(on.isError, on.text).toBe(false);
    expect(fake.writes).toEqual([expect.objectContaining({ path: 'ch.0.mix.sends.7.on', value: false })]);
  });

  it('keeps the level ceiling of safety.ts', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await writer()).call('set_channel_send', { index: 0, bus: 'Mix 2', levelDb: 5 });
    expect(result.text).toMatch(/above the 0 dB ceiling/);
    expect(fake.writes).toEqual([]);
  });
});
