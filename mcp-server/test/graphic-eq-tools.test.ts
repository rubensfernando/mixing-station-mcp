import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 in offline mode with scripts/capture-console.mjs --prepare, which
 * set the first graphic EQ's first band to -3 dB and its last band to +2 dB. Band frequencies follow
 * the ISO third-octave series (the API gives none); the Definition of done of #31 checks them against
 * the Mixing Station UI.
 */
const ISO_28 = [31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000];
const ISO_31 = [20, 25, ...ISO_28, 20000];

interface ConsoleCase {
  fixture: string;
  model: string;
  /** The output the capture prepared. */
  channel: { index: number; label: string };
  frequencies: number[];
  on: boolean;
}

const cases: ConsoleCase[] = [
  { fixture: 'qu24-prepared.json', model: 'Qu-24', channel: { index: 31, label: 'Mix 1' }, frequencies: ISO_28, on: true },
  { fixture: 'sq-offline.json', model: 'SQ-5', channel: { index: 56, label: 'Mix 1' }, frequencies: ISO_28, on: false },
  { fixture: 'tf-offline.json', model: 'TF1', channel: { index: 40, label: 'Mix 1' }, frequencies: ISO_31, on: true },
  { fixture: 'ui24-offline.json', model: 'Ui24', channel: { index: 32, label: 'Mix 1' }, frequencies: ISO_31, on: true },
];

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

describe.each(cases)('$model', (console) => {
  const path = (band: number) => `ch.${console.channel.index}.geq.levels.${band}`;

  it('reads every band labeled with its frequency, in read-only mode', async () => {
    fake = await startFakeMixingStation(load(console.fixture));
    const result = await (await client()).call('get_graphic_eq', { index: console.channel.index });
    expect(result.isError, result.text).toBe(false);
    const data = result.data as { channel: string; on: boolean; bands: { band: number; frequencyHz: number; gainDb: number }[] };
    expect(data.channel).toBe(console.channel.label);
    expect(data.on).toBe(console.on);
    expect(data.bands.map((b) => b.frequencyHz)).toEqual(console.frequencies);
    expect(data.bands[0]).toMatchObject({ band: 1, gainDb: expect.closeTo(-3, 1) });
    expect(data.bands.at(-1)).toMatchObject({ band: console.frequencies.length, gainDb: expect.closeTo(2, 1) });
  });

  it('cuts 3 dB at 2.5 kHz, moving only that band', async () => {
    fake = await startFakeMixingStation(load(console.fixture));
    const result = await (await writer()).call('set_graphic_eq', {
      index: console.channel.index,
      bands: [{ frequencyHz: 2500, gainChangeDb: -3 }],
    });
    expect(result.isError, result.text).toBe(false);
    expect(fake.writes).toEqual([
      expect.objectContaining({ path: path(console.frequencies.indexOf(2500)), value: -3 }),
    ]);
  });

  it('refuses a band gain above the EQ boost ceiling, stating the limit', async () => {
    fake = await startFakeMixingStation(load(console.fixture));
    const result = await (await writer()).call('set_graphic_eq', { index: console.channel.index, bands: [{ frequencyHz: 1000, gainDb: 9 }] });
    expect(result.text).toBe(
      `9 dB is above the 6 dB ceiling for EQ gain (MIXING_STATION_MAX_EQ_BOOST_DB), so "${path(console.frequencies.indexOf(1000))}" was not changed.`,
    );
    expect(fake.writes).toEqual([]);
  });
});

describe('Qu-24 graphic EQ', () => {
  it('refuses a frequency that is not a band, listing the bands', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await writer()).call('set_graphic_eq', { name: 'Mix 1', bands: [{ frequencyHz: 2400, gainDb: -3 }] });
    expect(result.text).toBe(`Mix 1's graphic EQ has no 2400 Hz band. Its bands: ${ISO_28.join(', ')} Hz.`);
  });

  it('applies a relative change from the band\'s current gain', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    // The capture left the 31.5 Hz band at -3 dB.
    await (await writer()).call('set_graphic_eq', { name: 'Mix 1', bands: [{ frequencyHz: 31.5, gainChangeDb: -1 }] });
    expect(fake.writes).toEqual([expect.objectContaining({ path: 'ch.31.geq.levels.0', value: -4 })]);
  });

  it('says so on a channel without a graphic EQ', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    expect((await (await client()).call('get_graphic_eq', { name: 'Input 1' })).text).toBe('Input 1 has no graphic EQ.');
  });

  it('refuses a band count whose frequencies it does not know, rather than guess', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const mix1 = (fake.state.paths as { child: Record<string, { child: Record<string, any> }> }).child['ch']!.child['31']!;
    mix1.child.geq.child.levels.val = mix1.child.geq.child.levels.val.slice(0, 27);
    expect((await (await client()).call('get_graphic_eq', { name: 'Mix 1' })).text).toBe(
      "Mix 1's graphic EQ has 27 bands, and this server knows the frequencies of 28-band and 31-band graphic EQs only.",
    );
  });

  it('asks before raising a band by more than the step limit, and switches the EQ', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const declining = await writer({ elicitation: 'decline' });
    const raise = await declining.call('set_graphic_eq', { name: 'Mix 1', bands: [{ frequencyHz: 31.5, gainDb: 5 }] });
    expect(raise.text).toMatch(/^Not changed: the person did not approve the change \(raises "ch\.31\.geq\.levels\.0" from -3 dB to 5 dB/);
    const off = await declining.call('set_graphic_eq', { name: 'Mix 1', on: false });
    expect(off.isError, off.text).toBe(false);
    expect(fake.writes).toEqual([expect.objectContaining({ path: 'ch.31.geq.on', value: false })]);
  });
});

describe('telling the graphic EQ from the parametric EQ', () => {
  // An agent asked to "cut 3 dB at 2.5 kHz on Mix 1" moved Mix 1's parametric EQ: outputs have both.
  it('names which EQ each tool changes, and asks the agent to clarify a request that names neither', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const descriptions = await (await writer()).toolDescriptions();
    expect(descriptions['set_channel_processing']).toMatch(/parametric EQ/);
    expect(descriptions['set_channel_processing']).toMatch(/not the graphic EQ/);
    expect(descriptions['set_graphic_eq']).toMatch(/not the parametric EQ/);
    for (const tool of ['set_channel_processing', 'set_graphic_eq']) {
      expect(descriptions[tool]).toMatch(/ask which EQ/);
    }
  });
});
