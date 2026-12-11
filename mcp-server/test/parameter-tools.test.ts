import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as T;
}

/**
 * Mixing Station 3.2.4 with an offline Allen & Heath Qu-24. qu24-offline.json is described in
 * qu24.test.ts; qu24-parameters.json came from an earlier Qu-24-only capture script, with every
 * parameter at its offline default (high-pass filters off at 20).
 */
const offline = fixture<FakeState>('qu24-offline.json');
const parameters = fixture<Required<Pick<FakeState, 'paths' | 'definitions' | 'leafNames' | 'values'>>>('qu24-parameters.json');
const qu24: FakeState = { ...offline, ...parameters, values: { ...offline.values, ...parameters.values } };

let fake: FakeMixingStation;
let mcp: Harness;

beforeEach(async () => {
  fake = await startFakeMixingStation(qu24);
  mcp = await connectHarness(fake.port);
});

afterEach(async () => {
  await mcp.close();
  await fake.close();
});

describe('browse_parameters', () => {
  it('lists the top of the parameter tree', async () => {
    const result = await mcp.call('browse_parameters');
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({
      path: '',
      title: null,
      parameters: [],
      branches: [
        { path: 'ch', title: null },
        { path: 'fx', title: null },
        { path: 'headamp', title: null },
        { path: 'mutegrp', title: 'MuteGroups' },
        { path: 'routing', title: null },
        { path: 'rta', title: null },
        { path: 'show', title: null },
        { path: 'tb', title: 'Talkback' },
      ],
    });
  });

  it('lists the parameters and branches under a path', async () => {
    const result = await mcp.call('browse_parameters', { path: 'ch.0.preamp' });
    expect(result.data).toEqual({
      path: 'ch.0.preamp',
      title: 'Preamp',
      parameters: ['ch.0.preamp.inv', 'ch.0.preamp.retTrim'],
      branches: [{ path: 'ch.0.preamp.filter', title: 'Filter (HPF/LPF)' }],
    });
  });

  it('labels each channel branch the way the console numbers it, in numeric order', async () => {
    const result = await mcp.call('browse_parameters', { path: 'ch' });
    const branches = result.data!.branches as { path: string; label: string }[];
    expect(branches).toHaveLength(51);
    expect(branches.slice(0, 3)).toEqual([
      { path: 'ch.0', title: null, label: 'Input 1' },
      { path: 'ch.1', title: null, label: 'Input 2' },
      { path: 'ch.2', title: null, label: 'Input 3' },
    ]);
    expect(branches.find((b) => b.path === 'ch.24')?.label).toBe('Aux 1');
    expect(branches.at(-1)).toEqual({ path: 'ch.50', title: null, label: 'DCA 4' });
  });

  it('explains that a path is unknown', async () => {
    const result = await mcp.call('browse_parameters', { path: 'ch.999' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'There is no parameter or branch at "ch.999". Use browse_parameters on its parent, or without a path, to see what exists.',
    );
  });

  it('points to describe_parameter when the path is a parameter', async () => {
    const result = await mcp.call('browse_parameters', { path: 'ch.0.mix.lvl' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      '"ch.0.mix.lvl" is a parameter ("Fader"), not a branch. Use describe_parameter or read_parameters on it.',
    );
  });
});

describe('describe_parameter', () => {
  it('gives type, unit, and range of a number from its definition', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.mix.lvl' });
    expect(result.isError).toBe(false);
    expect(result.data).toEqual({ path: 'ch.0.mix.lvl', title: 'Level', type: 'float', unit: 'dB', min: -90, max: 10 });
  });

  it('lists the values of an enum', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.dyn.mode' });
    expect(result.data).toEqual({
      path: 'ch.0.dyn.mode',
      title: 'Mode',
      type: 'enum',
      values: [
        { id: 0, name: 'Manual Peak' },
        { id: 1, name: 'Manual RMS' },
        { id: 2, name: 'Auto Opto' },
        { id: 3, name: 'Auto Punch' },
      ],
    });
  });

  it('gives the constraints of a string', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.cfg.name' });
    expect(result.data).toEqual({
      path: 'ch.0.cfg.name',
      title: null,
      type: 'string',
      constraints: ['ASCII text', 'Max length 6'],
    });
  });

  it('reports a missing unit as null and describes a switch', async () => {
    const hpf = await mcp.call('describe_parameter', { path: 'ch.0.preamp.filter.0.freq' });
    expect(hpf.data).toEqual({
      path: 'ch.0.preamp.filter.0.freq',
      title: 'Lowcut',
      type: 'float',
      unit: null,
      min: 20,
      max: 2000,
    });
    const phantom = await mcp.call('describe_parameter', { path: 'ch.0.headamp.+48v' });
    expect(phantom.data).toEqual({ path: 'ch.0.headamp.+48v', title: null, type: 'boolean' });
  });

  it('points to browse_parameters when the path is a branch', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.preamp' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('"ch.0.preamp" is a branch, not a parameter. Use browse_parameters to list what it holds.');
  });

  it('explains that a path is unknown', async () => {
    const result = await mcp.call('describe_parameter', { path: 'ch.0.mix.mute' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'There is no parameter or branch at "ch.0.mix.mute". Use browse_parameters on its parent, or without a path, to see what exists.',
    );
  });
});

describe('read_parameters', () => {
  it('reads every channel level with one wildcard, in channel order, labeled by channel', async () => {
    const result = await mcp.call('read_parameters', { paths: ['ch.*.mix.lvl'] });
    expect(result.isError).toBe(false);
    const values = result.data!.values as { path: string; channel?: string; value: unknown }[];
    expect(result.data!.format).toBe('val');
    expect(values).toHaveLength(51);
    expect(values.map((v) => v.path)).toEqual(Array.from({ length: 51 }, (_, i) => `ch.${i}.mix.lvl`));
    expect(values[0]).toEqual({ path: 'ch.0.mix.lvl', channel: 'Input 1', value: -5.0390625 });
    expect(values[46]).toEqual({ path: 'ch.46.mix.lvl', channel: 'Main 1', value: -2.0000005 });
  });

  it('reads several paths in one call and names the ones that matched nothing', async () => {
    const result = await mcp.call('read_parameters', {
      paths: ['ch.0.preamp.filter.0.on', 'ch.0.preamp.filter.0.freq', 'ch.0.preamp.filter.0.slope'],
    });
    expect(result.data).toEqual({
      format: 'val',
      values: [
        { path: 'ch.0.preamp.filter.0.freq', channel: 'Input 1', value: 20 },
        { path: 'ch.0.preamp.filter.0.on', channel: 'Input 1', value: false },
      ],
      unmatched: ['ch.0.preamp.filter.0.slope'],
    });
  });

  it('fails when nothing matches, reminding that a wildcard spans one segment', async () => {
    const result = await mcp.call('read_parameters', { paths: ['ch.*.lvl', 'ch.0.mix.mute'] });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Nothing matched "ch.*.lvl", "ch.0.mix.mute". Check the paths with browse_parameters: "*" stands for exactly one path segment.',
    );
  });

  it('returns at most 500 values and says how many matched', async () => {
    // Synthetic: more send levels than the fixture holds, to cross the limit.
    for (let ch = 0; ch < 51; ch++) for (let send = 0; send < 12; send++) fake.state.values[`ch.${ch}.mix.sends.${send}.lvl`] = -90;
    const result = await mcp.call('read_parameters', { paths: ['ch.*.mix.sends.*.lvl'] });
    expect(result.isError).toBe(false);
    expect(result.data!.values).toHaveLength(500);
    expect(result.data).toMatchObject({ total: 612, truncated: true });
    expect((result.data!.values as { path: string }[]).at(-1)?.path).toBe('ch.41.mix.sends.7.lvl');
  });

  it('refuses more than 20 paths in one call', async () => {
    const result = await mcp.call('read_parameters', { paths: Array.from({ length: 21 }, (_, i) => `ch.${i}.mix.lvl`) });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/paths/);
  });
});

describe('watch_parameters', () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('reports what changed at the console during the watch and leaves no subscription behind', async () => {
    const pending = mcp.call('watch_parameters', { paths: ['ch.*.mix.lvl', 'ch.0.mix.on'], seconds: 1 });
    await sleep(400);
    fake.setValue('ch.1.mix.lvl', -20);
    fake.setValue('ch.1.mix.lvl', -30);
    fake.setValue('ch.0.mix.on', false);
    fake.setValue('ch.5.mix.on', false); // Not watched.
    const result = await pending;

    expect(result.isError).toBe(false);
    expect(result.data).toEqual({
      format: 'val',
      seconds: 1,
      watched: 52,
      unmatched: [],
      changes: [
        { path: 'ch.0.mix.on', channel: 'Input 1', from: true, to: false, updates: 1 },
        { path: 'ch.1.mix.lvl', channel: 'Input 2', from: -12.558594, to: -30, updates: 2 },
      ],
    });
    await sleep(50);
    expect(fake.activeSubscriptions()).toEqual([]);
  });

  it('ignores a value sent again unchanged', async () => {
    const pending = mcp.call('watch_parameters', { paths: ['ch.0.preamp.filter.0.freq'], seconds: 1 });
    await sleep(400);
    fake.setValue('ch.0.preamp.filter.0.freq', 20);
    const result = await pending;
    expect(result.data).toMatchObject({ watched: 1, changes: [] });
  });

  it('fails when nothing matches, and leaves no subscription behind', async () => {
    const result = await mcp.call('watch_parameters', { paths: ['ch.0.mix.mute'], seconds: 1 });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Nothing matched "ch.0.mix.mute". Check the paths with browse_parameters: "*" stands for exactly one path segment.',
    );
    await sleep(50);
    expect(fake.activeSubscriptions()).toEqual([]);
  });

  it('refuses a watch longer than 45 seconds, which would outlast the usual 60-second MCP request timeout', async () => {
    const result = await mcp.call('watch_parameters', { paths: ['ch.0.mix.lvl'], seconds: 46 });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/seconds/);
  });

  it('keeps the connection open through a quiet watch, which Mixing Station would otherwise close as idle', async () => {
    const strict = await startFakeMixingStation(qu24, { idleTimeoutMs: 600 });
    const client = await connectHarness(strict.port, 2000, 200);
    try {
      const pending = client.call('watch_parameters', { paths: ['ch.0.mix.lvl'], seconds: 2 });
      await sleep(1500);
      strict.setValue('ch.0.mix.lvl', -10);
      const result = await pending;
      expect(result.text).not.toMatch(/lost/);
      expect(result.data).toMatchObject({ changes: [{ path: 'ch.0.mix.lvl', from: -5.0390625, to: -10, updates: 1 }] });
    } finally {
      await client.close();
      await strict.close();
    }
  });
});

describe('mute state in the generic parameter tools', () => {
  it.each(['read_parameters', 'watch_parameters', 'describe_parameter'])(
    '%s explains that mix.on false means muted, without inverting every "on"',
    async (tool) => {
      const description = (await mcp.toolDescriptions())[tool]!;
      expect(description).toContain('"mix.on" is true when the channel is unmuted and false when it is muted');
      expect(description).toContain('get_channel and get_mix_overview report "muted" directly');
      expect(description).toContain('Other "on" parameters, such as "preamp.filter.0.on", are true when enabled');
    },
  );
});
