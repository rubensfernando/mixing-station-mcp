import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';
import { qu24State } from './support/qu24.js';

/** Scopes, a scene, and Input 1's channel preset, captured from an offline Qu-24 at its defaults (#6). */
const PRESETS = JSON.parse(readFileSync(new URL('./fixtures/qu24-presets.json', import.meta.url), 'utf8')) as Pick<
  FakeState,
  'scopes' | 'scene' | 'channelPreset'
>;

function state(): FakeState {
  return { ...qu24State(), ...PRESETS };
}

let fake: FakeMixingStation;
let dir: string;
const open: Harness[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ms-presets-'));
});

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
});

async function client(options: HarnessOptions = {}): Promise<Harness> {
  const harness = await connectHarness(fake.port, { presetsDir: dir, ...options });
  open.push(harness);
  return harness;
}

const writer = (options: HarnessOptions = {}) => client({ elicitation: 'accept', ...options, write: { enabled: true, ...options.write } });

const applies = () => fake.appRequests.filter((r) => r.url.endsWith('/apply'));

describe('save_scene', () => {
  it('saves the current state to a file named after the scene, without returning the scene itself', async () => {
    fake = await startFakeMixingStation(state());
    const result = await (await client()).call('save_scene', { name: 'Before soundcheck' });
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toEqual({ saved: 'Before soundcheck', model: 'Qu24', kind: 'scene' });
    expect(result.text.length).toBeLessThan(500);
    const saved = JSON.parse(readFileSync(join(dir, 'scenes', 'Before soundcheck.json'), 'utf8'));
    expect(saved.model).toBe('Qu24');
    expect(saved.scene.data.ch).toHaveLength(51);
  });

  it('does not overwrite a saved scene unless asked', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await client();
    await mcp.call('save_scene', { name: 'Show' });
    expect((await mcp.call('save_scene', { name: 'Show' })).text).toBe('A scene named "Show" is already saved. Pick another name, or pass "overwrite": true.');
    expect((await mcp.call('save_scene', { name: 'Show', overwrite: true })).isError).toBe(false);
  });

  it.each([['../x'], ['a/b'], ['.hidden'], [''], ['x'.repeat(65)]])('rejects the name %j', async (name) => {
    fake = await startFakeMixingStation(state());
    const result = await (await client()).call('save_scene', { name });
    expect(result.isError).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('list_presets', () => {
  it('lists saved scenes and channel presets with their model', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await client();
    await mcp.call('save_scene', { name: 'Show' });
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    const result = await mcp.call('list_presets');
    expect(result.data).toEqual({
      scenes: [{ name: 'Show', model: 'Qu24', savedAt: expect.any(String) }],
      channelPresets: [{ name: 'Vocal', model: 'Qu24', channelType: 'Input', savedAt: expect.any(String) }],
    });
  });

  it('lists nothing before anything is saved', async () => {
    fake = await startFakeMixingStation(state());
    expect((await (await client()).call('list_presets')).data).toEqual({ scenes: [], channelPresets: [] });
  });
});

describe('apply_scene', () => {
  it('brings a fader back to where it was when the scene was saved', async () => {
    fake = await startFakeMixingStation(state());
    fake.setValue('ch.0.mix.lvl', -20);
    const mcp = await writer();
    await mcp.call('save_scene', { name: 'Show' });
    fake.setValue('ch.0.mix.lvl', -5);
    const result = await mcp.call('apply_scene', { name: 'Show' });
    expect(result.isError, result.text).toBe(false);
    expect(fake.state.values['ch.0.mix.lvl']).toBe(-20);
    expect(result.data).toEqual({ applied: 'Show', recall: 'idle' });
    expect(mcp.approvalRequests).toEqual([
      'Recall the scene "Show" on the Qu24? It replaces the current mix, and the server\'s limits do not apply to it: levels come back exactly as saved.',
    ]);
  });

  it('names the faders the scene would set above the level ceiling', async () => {
    fake = await startFakeMixingStation(state());
    fake.setValue('ch.0.mix.lvl', 8);
    fake.setValue('ch.31.mix.lvl', 3);
    const mcp = await writer();
    await mcp.call('save_scene', { name: 'Hot' });
    await mcp.call('apply_scene', { name: 'Hot' });
    expect(mcp.approvalRequests[0]).toContain('Above the 0 dB ceiling: Input 1 at 8 dB, Mix 1 at 3 dB.');
  });

  it('reports the error the app gives for the last recall', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_scene', { name: 'Show' });
    fake.state.lastRecallError = 'Some parameters could not be recalled';
    const result = await mcp.call('apply_scene', { name: 'Show' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe('Mixing Station recalled the scene "Show" with an error: Some parameters could not be recalled');
  });

  it('refuses a scene saved on another model, which the app would accept silently', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_scene', { name: 'Show' });
    const file = join(dir, 'scenes', 'Show.json');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    saved.model = 'X32/M32';
    writeFileSync(file, JSON.stringify(saved));
    expect((await mcp.call('apply_scene', { name: 'Show' })).text).toBe('The scene "Show" was saved on a X32/M32, but Mixing Station has a Qu24 open. Nothing was recalled.');
    expect(applies()).toEqual([]);
  });

  it('is refused without confirmation', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer({ elicitation: 'decline' });
    await mcp.call('save_scene', { name: 'Show' });
    expect((await mcp.call('apply_scene', { name: 'Show' })).text).toMatch(/^Not changed: the person did not approve/);
    expect(applies()).toEqual([]);
  });

  it('does not exist while writes are disabled', async () => {
    fake = await startFakeMixingStation(state());
    const names = await (await client()).listToolNames();
    expect(names).toEqual(expect.arrayContaining(['list_presets', 'save_channel_preset', 'save_scene']));
    expect(names).not.toContain('apply_scene');
    expect(names).not.toContain('apply_channel_preset');
  });

  it('refuses an unknown scene, listing the saved ones', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_scene', { name: 'Show' });
    expect((await mcp.call('apply_scene', { name: 'Other' })).text).toBe('No scene named "Other" is saved. Saved scenes: Show.');
  });
});

describe('apply_channel_preset', () => {
  it("copies a channel's settings to another channel of the same type", async () => {
    fake = await startFakeMixingStation(state());
    fake.setValue('ch.0.mix.lvl', -30);
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    const result = await mcp.call('apply_channel_preset', { name: 'Vocal', channel: 'Input 2' });
    expect(result.isError, result.text).toBe(false);
    expect(applies()[0]!.body).toMatchObject({ scope: -1, channel: { type: 0, offset: 1 } });
    expect(fake.state.values['ch.1.mix.lvl']).toBe(-30);
  });

  it('applies only the named sections', async () => {
    fake = await startFakeMixingStation(state());
    fake.setValue('ch.0.mix.lvl', -30);
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    const before = fake.state.values['ch.2.mix.lvl'];
    await mcp.call('apply_channel_preset', { name: 'Vocal', channel: 'Input 3', sections: ['EQ', 'Dyn'] });
    expect(applies()[0]!.body).toMatchObject({ scope: (1 << 4) | (1 << 3) });
    expect(fake.state.values['ch.2.mix.lvl']).toBe(before);
  });

  it('addresses a channel by its offset among channels of the same type number', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Mon', channel: 'Mix 1' });
    await mcp.call('apply_channel_preset', { name: 'Mon', channel: 'St Mix 1' });
    expect(fake.appRequests.find((r) => r.url.endsWith('/channel/create'))!.body).toMatchObject({ src: { type: 4, offset: 0 } });
    expect(applies()[0]!.body).toMatchObject({ channel: { type: 4, offset: 4 } });
  });

  it('refuses a channel of another type', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    expect((await mcp.call('apply_channel_preset', { name: 'Vocal', channel: 'FX Return 1' })).text).toBe(
      'The preset "Vocal" comes from an Input channel; FX Return 1 is a FX Return. Nothing was applied.',
    );
    expect(applies()).toEqual([]);
  });

  it('refuses an unknown section, listing the sections', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    expect((await mcp.call('apply_channel_preset', { name: 'Vocal', channel: 'Input 2', sections: ['Reverb'] })).text).toBe(
      'No preset section is called "Reverb". Sections: Routing, Insert (FX), Insert Routing, Headamp, Config, Delay, Name, Gate, EQ, Dyn, Sends, Main.',
    );
  });

  it('asks before applying, naming the channel and sections', async () => {
    fake = await startFakeMixingStation(state());
    const mcp = await writer();
    await mcp.call('save_channel_preset', { name: 'Vocal', index: 0 });
    await mcp.call('apply_channel_preset', { name: 'Vocal', channel: 'Input 2', sections: ['EQ'] });
    expect(mcp.approvalRequests).toEqual([
      'Apply the channel preset "Vocal" to Input 2 (EQ)? The server\'s limits do not apply to it.',
    ]);
  });
});
