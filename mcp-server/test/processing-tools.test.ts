import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 in offline mode with scripts/capture-console.mjs --prepare, which
 * set Input 1's first preamp filter to 100 (switched on where it has a switch), EQ band 2 to +3 dB at
 * 2500 Hz with Q 2, the gate on at -40 dB, and the compressor on at -20 dB with a 4:1 ratio. Expected
 * values come from those settings, with room for each console's quantization (the Qu-24 stores Q 2
 * as 1.83). Which fields exist comes from each console's definitions.
 */
interface ConsoleCase {
  fixture: string;
  model: string;
  hpf: Record<string, unknown>;
  /** Whether band 1 and band 2 have a filter type. */
  bandTypes: [boolean, boolean];
  /** Band 1's type name, where it has one. */
  band1Type?: string;
  ratioIsEnum: boolean;
}

const cases: ConsoleCase[] = [
  { fixture: 'qu24-prepared.json', model: 'Qu-24', hpf: { on: true }, bandTypes: [true, false], band1Type: 'PEQ', ratioIsEnum: true },
  { fixture: 'x32-offline.json', model: 'X32', hpf: { on: true }, bandTypes: [true, true], band1Type: 'PEQ', ratioIsEnum: true },
  { fixture: 'tf-offline.json', model: 'TF1', hpf: { on: true }, bandTypes: [true, false], band1Type: 'PEQ', ratioIsEnum: false },
  { fixture: 'sq-offline.json', model: 'SQ-5', hpf: { on: true, type: 'Butterworth 12' }, bandTypes: [true, false], band1Type: 'PEQ', ratioIsEnum: true },
  { fixture: 'ui24-offline.json', model: 'Ui24', hpf: { type: 'Lo-Cut 12dB' }, bandTypes: [false, false], ratioIsEnum: false },
];

function load(fixture: string): FakeState {
  return JSON.parse(readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8')) as FakeState;
}

describe.each(cases)('$model', (console) => {
  let fake: FakeMixingStation;
  let mcp: Harness;
  const open: Harness[] = [];

  async function client(write = false): Promise<Harness> {
    const harness = await connectHarness(fake.port, write ? { write: { enabled: true }, elicitation: 'accept' } : {});
    open.push(harness);
    return harness;
  }

  beforeEach(async () => {
    fake = await startFakeMixingStation(load(console.fixture));
    mcp = await client();
  });

  afterEach(async () => {
    for (const harness of open.splice(0)) await harness.close();
    await fake.close();
  });

  it('reads Input 1\'s high-pass filter, EQ, gate, and compressor in musician terms, in read-only mode', async () => {
    const result = await mcp.call('get_channel_processing', { name: 'Input 1' });
    expect(result.isError).toBe(false);
    const data = result.data as Record<string, any>;
    expect(data.channel).toBe('Input 1');
    expect(data.index).toBe(0);
    expect(data.hpf).toEqual(expect.objectContaining(console.hpf));
    expect(data.hpf.freqHz).toBeCloseTo(100, -1);
    expect(data.eq.on).toBe(true);
    expect(data.eq.bands.map((b: { band: number }) => b.band)).toEqual([1, 2, 3, 4]);
    const band2 = data.eq.bands[1];
    expect(band2.gainDb).toBeCloseTo(3, 1);
    expect(Math.abs(band2.freqHz - 2500)).toBeLessThan(25);
    expect(Math.abs(band2.q - 2)).toBeLessThan(0.2);
    expect('type' in data.eq.bands[0]).toBe(console.bandTypes[0]);
    expect('type' in band2).toBe(console.bandTypes[1]);
    if (console.band1Type) expect(data.eq.bands[0].type).toBe(console.band1Type);
    expect(data.gate).toMatchObject({ on: true });
    expect(data.gate.thresholdDb).toBeCloseTo(-40, 0);
    expect(data.compressor).toMatchObject({ on: true, ratio: 4 });
    expect(data.compressor.thresholdDb).toBeCloseTo(-20, 0);
    for (const field of ['attackMs', 'holdMs', 'releaseMs', 'rangeDb']) expect(typeof data.gate[field]).toBe('number');
    for (const field of ['attackMs', 'releaseMs', 'makeupDb']) expect(typeof data.compressor[field]).toBe('number');
  });

  it('writes EQ band 2 and the compressor ratio, and reads them back', async () => {
    const writer = await client(true);
    const result = await writer.call('set_channel_processing', {
      index: 0,
      eq: { bands: [{ band: 2, gainDb: 2, freqHz: 1000 }] },
      compressor: { ratio: 2 },
    });
    expect(result.isError, result.text).toBe(false);
    const paths = fake.writes.map((w) => w.path).sort();
    expect(paths).toEqual(['ch.0.dyn.ratio', 'ch.0.peq.bands.1.freq', 'ch.0.peq.bands.1.gain']);
    const ratioWrite = fake.writes.find((w) => w.path === 'ch.0.dyn.ratio')!;
    expect(ratioWrite.format).toBe(console.ratioIsEnum ? 'norm' : 'val');
    const after = (await writer.call('get_channel_processing', { index: 0 })).data as Record<string, any>;
    expect(after.eq.bands[1]).toMatchObject({ gainDb: 2, freqHz: 1000 });
    expect(after.compressor.ratio).toBe(2);
  });

  it('refuses an EQ boost above the ceiling, stating the limit', async () => {
    const writer = await client(true);
    const result = await writer.call('set_channel_processing', { index: 0, eq: { bands: [{ band: 2, gainDb: 9 }] } });
    expect(result.text).toBe('9 dB is above the 6 dB ceiling for EQ gain (MIXING_STATION_MAX_EQ_BOOST_DB), so "ch.0.peq.bands.1.gain" was not changed.');
    expect(fake.writes).toEqual([]);
  });

  it('refuses a band the channel does not have', async () => {
    const writer = await client(true);
    const result = await writer.call('set_channel_processing', { index: 0, eq: { bands: [{ band: 5, gainDb: 1 }] } });
    expect(result.text).toBe('Input 1 has 4 EQ bands; there is no band 5.');
  });
});

describe('features a channel lacks', () => {
  let fake: FakeMixingStation;
  let mcp: Harness;

  beforeEach(async () => {
    fake = await startFakeMixingStation(load('ui24-offline.json'));
    mcp = await connectHarness(fake.port, { write: { enabled: true }, elicitation: 'accept' });
  });

  afterEach(async () => {
    await mcp.close();
    await fake.close();
  });

  it('names a missing field instead of failing on its path', async () => {
    const result = await mcp.call('set_channel_processing', { index: 0, eq: { bands: [{ band: 1, type: 'PEQ' }] } });
    expect(result.text).toBe("Input 1's EQ band 1 has no filter type.");
    const hpf = await mcp.call('set_channel_processing', { index: 0, hpf: { on: true } });
    expect(hpf.text).toBe("Input 1's high-pass filter has no on switch.");
    expect(fake.writes).toEqual([]);
  });

  it('reports a section the channel does not have as null, and refuses to write it', async () => {
    // A Ui24 channel without a gate, as its tree shows on channels such as the line inputs.
    const channels = (fake.state.paths as { child: Record<string, { child: Record<string, { child: Record<string, unknown> }> }> }).child['ch']!.child;
    delete channels['0']!.child['gate'];
    const read = await mcp.call('get_channel_processing', { index: 0 });
    expect((read.data as Record<string, unknown>).gate).toBeNull();
    const write = await mcp.call('set_channel_processing', { index: 0, gate: { on: true } });
    expect(write.text).toBe('Input 1 has no gate.');
  });
});

describe('ratios and units', () => {
  let fake: FakeMixingStation;
  let mcp: Harness;

  beforeEach(async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    mcp = await connectHarness(fake.port, { write: { enabled: true }, elicitation: 'decline' });
  });

  afterEach(async () => {
    await mcp.close();
    await fake.close();
  });

  it('refuses a ratio the console does not offer, listing the ones it does', async () => {
    const result = await mcp.call('set_channel_processing', { index: 0, compressor: { ratio: 3 } });
    expect(result.text).toBe(
      "Input 1's compressor has no 3:1 ratio. Choose one of: 1, 1.05, 1.1, 1.2, 1.3, 1.4, 1.6, 1.8, 2, 2.2, 2.6, 3.2, 4, 5, 6, 10, inf.",
    );
  });

  it('accepts "inf" where the console offers it', async () => {
    const result = await mcp.call('set_channel_processing', { index: 0, compressor: { ratio: 'inf' } });
    expect(result.isError, result.text).toBe(false);
    const after = (await mcp.call('get_channel_processing', { index: 0 })).data as Record<string, any>;
    expect(after.compressor.ratio).toBe('inf');
  });

  it('refuses a field whose unit is not the one the tool uses', async () => {
    (fake.state.definitions as Record<string, { unit?: string }>)['ch.0.gate.attack']!.unit = ' s';
    const result = await mcp.call('set_channel_processing', { index: 0, gate: { attackMs: 10 } });
    expect(result.text).toBe('"ch.0.gate.attack" is in s, not ms, so the gate attack was not changed. Use set_parameter with the value in s.');
    expect(fake.writes).toEqual([]);
  });

  it('asks before raising the compressor make-up gain by more than the step limit', async () => {
    const result = await mcp.call('set_channel_processing', { index: 0, compressor: { makeupDb: 12 } });
    expect(result.text).toMatch(/^Not changed: the person did not approve the change \(raises "ch\.0\.dyn\.gain"/);
    expect(fake.writes).toEqual([]);
  });
});
