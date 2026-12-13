import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

/**
 * Metering frames captured from Mixing Station 3.2.4 in offline mode by scripts/capture-console.mjs:
 * offline meters are silent, so every channel reads -90 and every RTA band -100. Realistic frames
 * below are built from the shapes those captures show: a bare number for a mono channel, [L, R] for a
 * stereo one, and [gate input, gate GR, comp input, comp GR] after them with dynamics (type 1).
 */
function load(fixture: string): FakeState {
  return JSON.parse(readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8')) as FakeState;
}

let fake: FakeMixingStation;
let mcp: Harness;

async function start(fixture: string): Promise<void> {
  fake = await startFakeMixingStation(load(fixture));
  mcp = await connectHarness(fake.port, { timeoutMs: 5000 });
}

afterEach(async () => {
  await mcp.close();
  await fake.close();
});

type Channel = Record<string, any>;

describe('sample_meters', () => {
  it('returns one entry per channel, in channel order, with peak and average in dB (offline Qu-24)', async () => {
    await start('qu24-prepared.json');
    const result = await mcp.call('sample_meters', { seconds: 1 });
    expect(result.isError, result.text).toBe(false);
    const channels = result.data!.channels as Channel[];
    expect(channels.map((c) => c.index)).toEqual([...Array(51).keys()]);
    expect(channels[0]).toMatchObject({ index: 0, label: 'Input 1', peakDb: -90, averageDb: -90 });
    expect(channels[50]).toMatchObject({ label: 'DCA 4' });
    expect(result.data!.frames as number).toBeGreaterThanOrEqual(5);
  });

  it('summarizes realistic frames: peak is the highest sample, average the mean, stereo sides apart', async () => {
    await start('qu24-prepared.json');
    // Input 1 (mono, gate and compressor) spikes once to -3, then stays at -12. Main 1 (stereo,
    // compressor, no gate) sits at L -6, R -8. FX Return 1 (stereo, no dynamics) sits at -30/-32.
    fake.meterFrames = [
      { '1:0': [-3, -10, -4, -9, -2], '1:46': [-6, -8, -100, 0, -7, -1.5], '1:27': [-30, -32] },
      { '1:0': [-12, -40, -1, -15, -1], '1:46': [-6, -8, -100, 0, -7, -1.5], '1:27': [-30, -32] },
    ];
    const result = await mcp.call('sample_meters', { seconds: 1 });
    const channels = result.data!.channels as Channel[];
    const input1 = channels[0]!;
    expect(input1.peakDb).toBe(-3);
    expect(input1.averageDb).toBeLessThan(-10);
    expect(input1.averageDb).toBeGreaterThan(-12.01);
    expect(input1.gate).toMatchObject({ inputPeakDb: -10, maxReductionDb: -4 });
    expect(input1.compressor).toMatchObject({ inputPeakDb: -9, maxReductionDb: -2 });
    expect('left' in input1).toBe(false);

    const main = channels[46]!;
    expect(main).toMatchObject({ label: 'Main 1', peakDb: -6, left: { peakDb: -6, averageDb: -6 }, right: { peakDb: -8, averageDb: -8 } });
    expect(main.averageDb).toBe(-7);
    // The Qu-24 sends a gate part for a channel that has no gate (-100, 0); it is left out.
    expect('gate' in main).toBe(false);
    expect(main.compressor).toMatchObject({ inputPeakDb: -7, maxReductionDb: -1.5 });

    expect(channels[27]).toMatchObject({ label: 'FX Return 1', left: { peakDb: -30 }, right: { peakDb: -32 } });
    expect('compressor' in channels[27]!).toBe(false);
  });

  it('samples one type of channel, or one channel by name', async () => {
    await start('qu24-prepared.json');
    const inputs = await mcp.call('sample_meters', { seconds: 1, type: 'Input' });
    expect((inputs.data!.channels as Channel[]).map((c) => c.label)).toEqual([...Array(24).keys()].map((i) => `Input ${i + 1}`));
    const kick = await mcp.call('sample_meters', { seconds: 1, name: 'Input 3' });
    expect((kick.data!.channels as Channel[]).map((c) => c.index)).toEqual([2]);
  });

  it('reads one channel alone, whose frame Mixing Station sends unwrapped', async () => {
    await start('qu24-prepared.json');
    fake.meterFrames = [{ '1:0': [-6, -20, -2, -8, -3] }];
    const input1 = (await mcp.call('sample_meters', { seconds: 1, name: 'Input 1' })).data!.channels as Channel[];
    expect(input1).toEqual([
      expect.objectContaining({ label: 'Input 1', peakDb: -6, gate: { inputPeakDb: -20, maxReductionDb: -2 }, compressor: { inputPeakDb: -8, maxReductionDb: -3 } }),
    ]);
    fake.meterFrames = [{ '1:40': -15 }];
    const fxSend = (await mcp.call('sample_meters', { seconds: 1, name: 'FX Send 1' })).data!.channels as Channel[];
    expect(fxSend).toEqual([{ index: 40, label: 'FX Send 1', peakDb: -15, averageDb: -15 }]);
  });

  it('leaves no metering subscription behind', async () => {
    await start('qu24-prepared.json');
    await mcp.call('sample_meters', { seconds: 1 });
    await vi.waitFor(() => expect(fake.meteringSubscriptions()).toBe(0), { timeout: 500 });
  });

  it('fails clearly when the connection drops during a sample', async () => {
    await start('qu24-prepared.json');
    const sample = mcp.call('sample_meters', { seconds: 2 });
    setTimeout(() => fake.dropConnections(), 400);
    const result = await sample;
    expect(result.isError).toBe(true);
    expect(result.text).toBe('The connection to Mixing Station was lost during the meter sample. Try again.');
  });

  it('splits a large console across subscriptions, since one answers at most 500 values', async () => {
    // At most 6 values per channel (L, R, and four for dynamics): 80 channels stay under 500.
    await start('sq-offline.json');
    await mcp.call('sample_meters', { seconds: 1 });
    expect(fake.meteringRequests.map((r) => r.params)).toEqual([80, 19]);
  });

  it.each(['x32-offline.json', 'tf-offline.json', 'sq-offline.json', 'ui24-offline.json'])(
    'covers every channel on %s',
    async (fixture) => {
      await start(fixture);
      const total = (load(fixture).consoleInformation as { totalChannels: number }).totalChannels;
      const result = await mcp.call('sample_meters', { seconds: 1 });
      expect(result.isError, result.text).toBe(false);
      const channels = result.data!.channels as Channel[];
      expect(channels.map((c) => c.index)).toEqual([...Array(total).keys()]);
      // Each channel's first meter as captured offline (-90 on most, -100 on some SQ and Ui24 channels).
      const meters = load(fixture).meters!;
      for (const channel of channels) {
        const captured = meters[`1:${channel.index}`]!;
        expect(channel.peakDb).toBe(typeof captured === 'number' ? captured : captured[0]);
      }
    },
  );
});

describe('sample_rta', () => {
  it('returns one value per band, labeled with the console frequencies (offline Qu-24)', async () => {
    await start('qu24-prepared.json');
    const result = await mcp.call('sample_rta', { seconds: 1 });
    expect(result.isError, result.text).toBe(false);
    const bands = result.data!.bands as { frequencyHz: number; peakDb: number; averageDb: number }[];
    expect(bands).toHaveLength(31);
    expect(bands[0]).toEqual({ frequencyHz: 20, peakDb: -100, averageDb: -100 });
    expect(bands[30]!.frequencyHz).toBe(20000);
    await vi.waitFor(() => expect(fake.meteringSubscriptions()).toBe(0), { timeout: 500 });
  });

  it('finds the loudest band in a realistic frame', async () => {
    await start('qu24-prepared.json');
    const frame = Array<number>(31).fill(-60);
    frame[17] = -12; // 1 kHz on the Qu-24's 31 bands.
    fake.meterFrames = [{ '10:0': frame }];
    const bands = (await mcp.call('sample_rta', { seconds: 1 })).data!.bands as { frequencyHz: number; peakDb: number }[];
    expect(bands[17]).toMatchObject({ frequencyHz: 1000, peakDb: -12 });
  });

  it('says so on a console without an RTA (TF1)', async () => {
    await start('tf-offline.json');
    const result = await mcp.call('sample_rta', { seconds: 1 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('This console reports no RTA bands.');
  });
});

describe('meter scale', () => {
  // On a Qu-24 the Mixing Station meter scale tops out at +18, where the console lights Pk: checked on a real
  // console with audio (#32). The console reports that headroom as dbfsOffset (Qu-24 and SQ 18; X32, TF, Ui24 0).
  it.each([
    ['qu24-prepared.json', 18],
    ['sq-offline.json', 18],
    ['x32-offline.json', 0],
  ])('states where %s clips, on meters and the RTA', async (fixture, clipDb) => {
    await start(fixture);
    expect((await mcp.call('sample_meters', { seconds: 1, index: 0 })).data).toMatchObject({ clipDb });
    expect((await mcp.call('sample_rta', { seconds: 1 })).data).toMatchObject({ clipDb });
  });

  it('explains the scale and what gain reduction means', async () => {
    await start('qu24-prepared.json');
    const descriptions = await mcp.toolDescriptions();
    for (const tool of ['sample_meters', 'sample_rta']) expect(descriptions[tool]).toMatch(/clipDb/);
    expect(descriptions['sample_meters']).toMatch(/-110 is silence/);
    expect(descriptions['sample_meters']).toMatch(/deepest reduction over the sample/);
    expect(descriptions['sample_meters']).toMatch(/a closed gate reads its range/);
  });
});
