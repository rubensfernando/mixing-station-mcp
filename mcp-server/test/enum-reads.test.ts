import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 in offline mode with scripts/capture-console.mjs --prepare, which set
 * Input 1's compressor ratio to 4:1. Ids and names come from each console's captured definition of
 * ch.0.dyn.ratio; the TF1 and Ui24 ratio is a number, not an enum.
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

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close();
  await fake.close();
});

type Reading = { path: string; value: unknown; name?: string };
const valueOf = async (mcp: Harness, path: string): Promise<Reading> =>
  ((await mcp.call('read_parameters', { paths: [path] })).data!.values as Reading[])[0]!;

describe('read_parameters on an enum', () => {
  it.each([
    ['qu24-prepared.json', 12, '4:1'],
    ['x32-offline.json', 6, '4.0'],
    ['sq-offline.json', 24, '4:1'],
  ])('reports an enum compressor ratio on %s by id and name, as describe_parameter lists it', async (fixture, id, name) => {
    fake = await startFakeMixingStation(load(fixture));
    const mcp = await client();
    expect(await valueOf(mcp, 'ch.0.dyn.ratio')).toEqual({ path: 'ch.0.dyn.ratio', channel: 'Input 1', value: id, name });
    const described = (await mcp.call('describe_parameter', { path: 'ch.0.dyn.ratio' })).data!.values as { id: number; name: string }[];
    expect(described).toContainEqual({ id, name });
  });

  it.each(['tf-offline.json', 'ui24-offline.json'])('leaves a numeric compressor ratio on %s as it is', async (fixture) => {
    fake = await startFakeMixingStation(load(fixture));
    expect(await valueOf(await client(), 'ch.0.dyn.ratio')).toEqual({ path: 'ch.0.dyn.ratio', channel: 'Input 1', value: 4 });
  });

  it('names every other enum and leaves other values alone (Qu-24)', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await client()).call('read_parameters', { paths: ['ch.0.dyn.mode', 'ch.0.cfg.color', 'ch.0.dyn.thr'] });
    expect(result.data!.values).toEqual([
      { path: 'ch.0.cfg.color', channel: 'Input 1', value: 7, name: 'White' },
      { path: 'ch.0.dyn.mode', channel: 'Input 1', value: 0, name: 'Manual Peak' },
      { path: 'ch.0.dyn.thr', channel: 'Input 1', value: -20 },
    ]);
  });

  it('keeps format "norm" as positions', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const result = await (await client()).call('read_parameters', { paths: ['ch.0.dyn.ratio'], format: 'norm' });
    // 4:1 is entry 12 of 17 on the Qu-24.
    expect(result.data!.values).toEqual([{ path: 'ch.0.dyn.ratio', channel: 'Input 1', value: expect.closeTo(12 / 16, 5) }]);
  });

  it('writes back what it read without changing the console', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const mcp = await client({ write: { enabled: true }, elicitation: 'accept' });
    const read = await valueOf(mcp, 'ch.0.dyn.ratio');
    const write = await mcp.call('set_parameter', { path: 'ch.0.dyn.ratio', value: read.value });
    expect(write.isError, write.text).toBe(false);
    expect(fake.state.values['ch.0.dyn.ratio']).toBe(4);
  });
});

describe('watch_parameters on an enum', () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('reports an enum compressor ratio that changed by id and name, and leaves no subscription behind (Qu-24)', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const mcp = await client();
    const pending = mcp.call('watch_parameters', { paths: ['ch.0.dyn.*'], seconds: 1 });
    await sleep(500);
    fake.setValue('ch.0.dyn.ratio', 2); // 2.0:1, which the app reports as its val.
    fake.setValue('ch.0.dyn.thr', -25);
    const result = await pending;
    expect(result.isError, result.text).toBe(false);
    expect(result.data!.changes).toEqual([
      { path: 'ch.0.dyn.ratio', channel: 'Input 1', from: 12, fromName: '4:1', to: 8, toName: '2.0:1', updates: 1 },
      { path: 'ch.0.dyn.thr', channel: 'Input 1', from: -20, to: -25, updates: 1 },
    ]);
    await sleep(50);
    expect(fake.activeSubscriptions()).toEqual([]);
  });

  it('leaves a numeric compressor ratio as it is (TF1)', async () => {
    fake = await startFakeMixingStation(load('tf-offline.json'));
    const mcp = await client();
    const pending = mcp.call('watch_parameters', { paths: ['ch.0.dyn.ratio'], seconds: 1 });
    await sleep(500);
    fake.setValue('ch.0.dyn.ratio', 2);
    expect((await pending).data!.changes).toEqual([{ path: 'ch.0.dyn.ratio', channel: 'Input 1', from: 4, to: 2, updates: 1 }]);
  });
});

describe('describing enum values', () => {
  it('tells agents that enums come by id with their name, matching describe_parameter and set_parameter', async () => {
    fake = await startFakeMixingStation(load('qu24-prepared.json'));
    const descriptions = await (await client()).toolDescriptions();
    for (const tool of ['read_parameters', 'watch_parameters']) {
      expect(descriptions[tool]).toMatch(/enum.*entry id.*name/i);
    }
  });
});
