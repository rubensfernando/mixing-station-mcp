import { createServer } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syntheticSmall } from './fixtures/synthetic-small.js';
import { type FakeMixingStation, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness } from './support/harness.js';

let fake: FakeMixingStation;
let mcp: Harness;

beforeEach(async () => {
  fake = await startFakeMixingStation(syntheticSmall);
  mcp = await connectHarness(fake.port);
});

afterEach(async () => {
  await mcp.close();
  await fake.close();
});

/** A port where nothing listens, to stand in for a closed Mixing Station. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('read-only tools', () => {
  it('exposes only read tools', async () => {
    expect(await mcp.listToolNames()).toEqual([
      'browse_parameters',
      'describe_parameter',
      'get_channel',
      'get_channel_processing',
      'get_channel_sends',
      'get_console_info',
      'get_graphic_eq',
      'get_mix_overview',
      'get_mixer_search_results',
      'get_status',
      'list_channels',
      'list_mixer_models',
      'list_network_interfaces',
      'read_parameters',
      'sample_meters',
      'sample_rta',
      'watch_parameters',
    ]);
  });

  it('describes the mix without tying it to one console brand', async () => {
    const description = (await mcp.toolDescriptions())['get_mix_overview']!;
    expect(description).not.toMatch(/Allen & Heath|Qu\b/);
    expect(description).toContain("Pan uses the console's own scale");
  });

  describe('get_status', () => {
    it('reports the connected mixer', async () => {
      const result = await mcp.call('get_status');
      expect(result.isError).toBe(false);
      expect(result.data).toMatchObject({
        reachable: true,
        connected: true,
        topState: 'connected',
        mixer: { manufacturer: 'Acme', series: 'Test Series', model: 'TS-7', firmwareVersion: '1.0' },
      });
    });

    it('reports an idle app as reachable but not connected', async () => {
      fake.state.appState = { topState: 'idle', state: 'idle' };
      const result = await mcp.call('get_status');
      expect(result.data).toMatchObject({ reachable: true, connected: false, topState: 'idle', mixer: null });
    });

    it('tells the user how to enable the API when Mixing Station is closed', async () => {
      const offline = await connectHarness(await closedPort());
      const result = await offline.call('get_status');
      await offline.close();
      expect(result.isError).toBe(false);
      expect(result.data).toMatchObject({ reachable: false, connected: false });
      expect(result.text).toMatch(/Open Mixing Station Desktop, enable the REST API in Global settings/);
    });
  });

  describe('get_console_info', () => {
    it('describes channel types with their index ranges', async () => {
      const result = await mcp.call('get_console_info');
      expect(result.data).toEqual({
        totalChannels: 7,
        channelTypes: [
          { name: 'Input', shortName: 'In', count: 4, stereo: false, firstIndex: 0, lastIndex: 3 },
          { name: 'Aux', shortName: 'Aux', count: 2, stereo: true, firstIndex: 4, lastIndex: 5 },
          { name: 'Main', shortName: 'M', count: 1, stereo: true, firstIndex: 6, lastIndex: 6 },
        ],
        rtaBands: 3,
      });
    });
  });

  describe('list_channels', () => {
    it('lists every channel with label, 1-based number, 0-based index, and console name', async () => {
      const result = await mcp.call('list_channels');
      expect(result.data).toEqual({
        channels: [
          { index: 0, label: 'Input 1', name: 'Kick', type: 'Input', shortType: 'In', number: 1, stereo: false },
          { index: 1, label: 'Input 2', name: 'Snare', type: 'Input', shortType: 'In', number: 2, stereo: false },
          { index: 2, label: 'Input 3', name: null, type: 'Input', shortType: 'In', number: 3, stereo: false },
          { index: 3, label: 'Input 4', name: 'Vox', type: 'Input', shortType: 'In', number: 4, stereo: false },
          { index: 4, label: 'Aux 1', name: 'Vox', type: 'Aux', shortType: 'Aux', number: 1, stereo: true },
          { index: 5, label: 'Aux 2', name: 'Monitors', type: 'Aux', shortType: 'Aux', number: 2, stereo: true },
          { index: 6, label: 'Main 1', name: 'LR', type: 'Main', shortType: 'M', number: 1, stereo: true },
        ],
      });
    });

    it('filters by channel type', async () => {
      const result = await mcp.call('list_channels', { type: 'aux' });
      expect((result.data!.channels as { label: string }[]).map((c) => c.label)).toEqual(['Aux 1', 'Aux 2']);
    });

    it('names the available types when the filter matches none', async () => {
      const result = await mcp.call('list_channels', { type: 'Matrix' });
      expect(result.isError).toBe(true);
      expect(result.text).toBe('There are no channels of type "Matrix". Available types: Input, Aux, Main.');
    });
  });

  describe('get_mix_overview', () => {
    it('reads level, mute, and pan of every channel, reporting missing parameters as null', async () => {
      const result = await mcp.call('get_mix_overview', { type: 'Input' });
      const mix = (result.data!.channels as Record<string, unknown>[]).map(({ label, levelDb, muted, pan }) => ({
        label,
        levelDb,
        muted,
        pan,
      }));
      expect(mix).toEqual([
        { label: 'Input 1', levelDb: -5, muted: false, pan: 0 },
        { label: 'Input 2', levelDb: -12.5, muted: true, pan: -30 },
        { label: 'Input 3', levelDb: 0, muted: false, pan: 30 },
        { label: 'Input 4', levelDb: -3, muted: false, pan: 0 },
      ]);
    });

    it('reports a channel without pan as null', async () => {
      const result = await mcp.call('get_mix_overview', { type: 'Main' });
      expect(result.data!.channels).toMatchObject([{ label: 'Main 1', pan: null }]);
    });

    it('shows changes made in Mixing Station on the next call', async () => {
      fake.state.values['ch.0.mix.on'] = false;
      fake.state.values['ch.0.mix.lvl'] = -20;
      const result = await mcp.call('get_mix_overview', { type: 'Input' });
      expect(result.data!.channels).toMatchObject([{ label: 'Input 1', levelDb: -20, muted: true }, {}, {}, {}]);
    });

    it('leaves no subscription open in Mixing Station', async () => {
      await mcp.call('get_mix_overview');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fake.activeSubscriptions()).toEqual([]);
    });
  });

  describe('get_channel', () => {
    it('finds a channel by console name, ignoring case', async () => {
      const result = await mcp.call('get_channel', { name: 'snare' });
      expect(result.data).toEqual({
        channel: {
          index: 1,
          label: 'Input 2',
          name: 'Snare',
          type: 'Input',
          shortType: 'In',
          number: 2,
          stereo: false,
          levelDb: -12.5,
          muted: true,
          pan: -30,
        },
      });
    });

    it('finds a channel by label', async () => {
      const result = await mcp.call('get_channel', { name: 'Aux 2' });
      expect(result.data).toMatchObject({ channel: { index: 5, name: 'Monitors' } });
    });

    it('finds a channel by index', async () => {
      const result = await mcp.call('get_channel', { index: 6 });
      expect(result.data).toMatchObject({ channel: { label: 'Main 1' } });
    });

    it('refuses an ambiguous name and lists the candidates', async () => {
      const result = await mcp.call('get_channel', { name: 'Vox' });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        '"Vox" matches several channels: Input 4 (index 3, "Vox"), Aux 1 (index 4, "Vox"). Select one by index.',
      );
    });

    it('rejects an index outside the console', async () => {
      const result = await mcp.call('get_channel', { index: 7 });
      expect(result.isError).toBe(true);
      expect(result.text).toBe('There is no channel with index 7. Valid indices are 0 to 6.');
    });

    it('requires exactly one of index or name', async () => {
      const result = await mcp.call('get_channel', {});
      expect(result.isError).toBe(true);
      expect(result.text).toBe('Give exactly one of "index" or "name" to select a channel.');
    });
  });

  describe('when Mixing Station cannot serve the console', () => {
    it.each(['get_console_info', 'list_channels', 'get_mix_overview'])(
      '%s explains that no mixer is connected',
      async (tool) => {
        fake.state.appState = { topState: 'idle', state: 'idle' };
        const result = await mcp.call(tool);
        expect(result.isError).toBe(true);
        expect(result.text).toBe(
          'Mixing Station is not connected to a mixer (state: idle/idle). ' +
            'Connect to a console or start offline mode in Mixing Station, then try again.',
        );
      },
    );

    it.each(['get_console_info', 'list_channels', 'get_mix_overview', 'get_channel'])(
      '%s explains how to enable the API when Mixing Station is closed',
      async (tool) => {
        const offline = await connectHarness(await closedPort());
        const result = await offline.call(tool, tool === 'get_channel' ? { index: 0 } : {});
        await offline.close();
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/^Mixing Station is not reachable at http:\/\/127\.0\.0\.1:\d+ \(ECONNREFUSED\)\. Open Mixing Station Desktop/);
      },
    );
  });
});
