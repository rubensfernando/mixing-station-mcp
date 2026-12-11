import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

/**
 * Captured from Mixing Station 3.2.4 running an offline Allen & Heath Qu-24, after setting:
 * names Kick/Snare/Vox on Input 1-3, Vox on Aux 1, PA on Main; Input 1, Input 3, Aux 1, and Main
 * unmuted; levels -5, -12.5, 0, and -2 dB on Input 1-3 and Main; pan -10 and 20.5 on Input 1 and 3.
 * Every other channel kept the offline defaults: no name, muted, -90 dB, pan 0.
 */
const qu24 = JSON.parse(readFileSync(new URL('./fixtures/qu24-offline.json', import.meta.url), 'utf8')) as FakeState;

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

describe('Allen & Heath Qu-24 in offline mode', () => {
  it('reports the offline mixer without an address or firmware', async () => {
    const result = await mcp.call('get_status');
    expect(result.data).toMatchObject({
      reachable: true,
      connected: true,
      mixer: { manufacturer: 'Allen&Heath', series: 'Qu (old)', model: 'Qu24', firmwareVersion: null, address: null },
    });
  });

  it('numbers all 51 channels by type, as the Qu-24 surface does', async () => {
    const result = await mcp.call('list_channels');
    const channels = result.data!.channels as { index: number; label: string }[];
    expect(channels).toHaveLength(51);
    const labelAt = (index: number) => channels.find((c) => c.index === index)?.label;
    expect([0, 23, 24, 27, 31, 35, 38, 40, 44, 46, 47, 50].map(labelAt)).toEqual([
      'Input 1',
      'Input 24',
      'Aux 1',
      'FX Return 1',
      'Mix 1',
      'St Mix 1',
      'St Group 1',
      'FX Send 1',
      'St Matrix 1',
      'Main 1',
      'DCA 1',
      'DCA 4',
    ]);
  });

  it('reports levels and pans rounded to 0.1, mutes inverted from mix.on, and missing pans as null', async () => {
    const result = await mcp.call('get_mix_overview');
    const byLabel = Object.fromEntries(
      (result.data!.channels as { label: string; name: string | null; levelDb: number; muted: boolean; pan: number | null }[]).map(
        (c) => [c.label, { name: c.name, levelDb: c.levelDb, muted: c.muted, pan: c.pan }],
      ),
    );
    expect(byLabel['Input 1']).toEqual({ name: 'Kick', levelDb: -5, muted: false, pan: -10 });
    expect(byLabel['Input 2']).toEqual({ name: 'Snare', levelDb: -12.6, muted: true, pan: 0 });
    expect(byLabel['Input 3']).toEqual({ name: 'Vox', levelDb: -0.1, muted: false, pan: 20 });
    expect(byLabel['Input 4']).toEqual({ name: null, levelDb: -90, muted: true, pan: 0 });
    expect(byLabel['Main 1']).toEqual({ name: 'PA', levelDb: -2, muted: false, pan: 0 });
    expect(byLabel['Mix 1']).toMatchObject({ pan: null });
    expect(byLabel['FX Send 1']).toMatchObject({ pan: null });
    expect(byLabel['DCA 1']).toMatchObject({ pan: null });
  });

  it('refuses "Vox", which names both Input 3 and Aux 1', async () => {
    const result = await mcp.call('get_channel', { name: 'vox' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      '"vox" matches several channels: Input 3 (index 2, "Vox"), Aux 1 (index 24, "Vox"). Select one by index.',
    );
  });
});
