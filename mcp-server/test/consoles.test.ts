import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 in offline mode with scripts/capture-console.mjs --prepare, which
 * set channels 1 to 3 to Kick/Snare/Vox, levels -5/-12.5/0 dB, channel 2 muted, pans -20/0/20, and
 * channel 1's first preamp filter to 100. Expected values below come from those settings and the
 * Mixing Station UI, after the console's own quantization.
 */
interface ConsoleCase {
  fixture: string;
  manufacturer: string;
  model: string;
  totalChannels: number;
  lastChannel: { index: number; label: string };
  levels: [number, number, number];
  hpf: { path: string; title: string; unit: string | null; min: number; max: number };
}

const cases: ConsoleCase[] = [
  {
    fixture: 'x32-offline.json',
    manufacturer: 'Behringer',
    model: 'X32/M32',
    totalChannels: 80,
    lastChannel: { index: 79, label: 'DCA 8' },
    levels: [-5, -12.5, 0],
    hpf: { path: 'ch.0.preamp.filter.0.freq', title: 'Lowcut', unit: null, min: 20, max: 400 },
  },
  {
    fixture: 'tf-offline.json',
    manufacturer: 'Yamaha',
    model: 'TF1',
    totalChannels: 69,
    lastChannel: { index: 68, label: 'DCA 8' },
    levels: [-5, -12.5, 0],
    hpf: { path: 'ch.0.preamp.filter.0.freq', title: 'Lowcut', unit: 'Hz', min: 20.000002, max: 600.00006 },
  },
  {
    fixture: 'sq-offline.json',
    manufacturer: 'Allen&Heath',
    model: 'SQ-5',
    totalChannels: 99,
    lastChannel: { index: 98, label: 'DCA 8' },
    levels: [-5, -12.6, -0.1],
    hpf: { path: 'ch.0.preamp.filter.0.freq', title: 'Lowcut', unit: null, min: 20, max: 2000 },
  },
  {
    fixture: 'ui24-offline.json',
    manufacturer: 'Soundcraft',
    model: 'Ui24',
    totalChannels: 66,
    lastChannel: { index: 65, label: 'DCA 6' },
    levels: [-5, -12.5, 0],
    hpf: { path: 'ch.0.preamp.filter.0.freq', title: 'Freq', unit: null, min: 20, max: 1000 },
  },
];

describe.each(cases)('$manufacturer $model in offline mode', (console) => {
  let fake: FakeMixingStation;
  let mcp: Harness;

  beforeEach(async () => {
    const state = JSON.parse(readFileSync(new URL(`./fixtures/${console.fixture}`, import.meta.url), 'utf8')) as FakeState;
    fake = await startFakeMixingStation(state);
    mcp = await connectHarness(fake.port);
  });

  afterEach(async () => {
    await mcp.close();
    await fake.close();
  });

  it('reports the offline mixer', async () => {
    const result = await mcp.call('get_status');
    expect(result.data).toMatchObject({
      connected: true,
      mixer: { manufacturer: console.manufacturer, model: console.model, address: null },
    });
  });

  it('lists every channel, numbered by type', async () => {
    const channels = (await mcp.call('list_channels')).data!.channels as { index: number; label: string }[];
    expect(channels).toHaveLength(console.totalChannels);
    expect(channels[0]).toMatchObject({ index: 0, label: 'Input 1', name: 'Kick' });
    expect(channels.at(-1)).toMatchObject(console.lastChannel);
  });

  it('reads names, levels, mutes, and pans of the channels that were set', async () => {
    const result = await mcp.call('get_mix_overview', { type: 'Input' });
    const mix = (result.data!.channels as Record<string, unknown>[])
      .slice(0, 3)
      .map(({ name, levelDb, muted, pan }) => ({ name, levelDb, muted, pan }));
    expect(mix).toEqual([
      { name: 'Kick', levelDb: console.levels[0], muted: false, pan: -20 },
      { name: 'Snare', levelDb: console.levels[1], muted: true, pan: 0 },
      { name: 'Vox', levelDb: console.levels[2], muted: false, pan: 20 },
    ]);
  });

  it('reads every channel level with one wildcard', async () => {
    const result = await mcp.call('read_parameters', { paths: ['ch.*.mix.lvl'] });
    expect(result.data!.values).toHaveLength(console.totalChannels);
  });

  it('describes the fader as -90 to +10 dB', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.mix.lvl' });
    expect(result.data).toEqual({ path: 'ch.0.mix.lvl', title: 'Level', type: 'float', unit: 'dB', min: -90, max: 10 });
  });

  it('finds the high-pass filter under the preamp and describes it', async () => {
    const browse = await mcp.call('browse_parameters', { path: 'ch.0.preamp' });
    expect(browse.data!.branches).toContainEqual({ path: 'ch.0.preamp.filter', title: 'Filter (HPF/LPF)' });
    const result = await mcp.call('describe_parameter', { path: console.hpf.path });
    expect(result.data).toEqual({
      path: console.hpf.path,
      title: console.hpf.title,
      type: 'float',
      unit: console.hpf.unit,
      min: console.hpf.min,
      max: console.hpf.max,
    });
  });
});

describe('Behringer X32 integer parameters', () => {
  let fake: FakeMixingStation;
  let mcp: Harness;

  beforeEach(async () => {
    const state = JSON.parse(readFileSync(new URL('./fixtures/x32-offline.json', import.meta.url), 'utf8')) as FakeState;
    fake = await startFakeMixingStation(state);
    mcp = await connectHarness(fake.port);
  });

  afterEach(async () => {
    await mcp.close();
    await fake.close();
  });

  it('describes an integer with its range', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.cfg.icon' });
    expect(result.data).toEqual({ path: 'ch.0.cfg.icon', title: 'Icon', type: 'integer', unit: null, min: 0, max: 73 });
  });

  it('describes an integer that has no range', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.cfg.hId' });
    expect(result.data).toEqual({ path: 'ch.0.cfg.hId', title: null, type: 'integer' });
  });
});
