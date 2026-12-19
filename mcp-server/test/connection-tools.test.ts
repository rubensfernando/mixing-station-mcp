import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, type FakeOptions, type FakeState, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';
import { qu24State } from './support/qu24.js';

/**
 * App answers captured from Mixing Station 3.2.4 in offline mode (#7): the model list, the network
 * interfaces (with placeholder addresses), and the current mixer of an offline Qu-24.
 */
const APP = JSON.parse(readFileSync(new URL('./fixtures/app-connection.json', import.meta.url), 'utf8')) as {
  available: FakeState['available'];
  networkInterfaces: FakeState['networkInterfaces'];
  offlineQu24Mixer: Record<string, unknown>;
};

const IDLE = { topState: 'idle', state: 'idle', msg: '', progress: 0 };

function appState(overrides: Partial<FakeState> = {}): FakeState {
  return { ...qu24State(), available: APP.available, networkInterfaces: APP.networkInterfaces, mixer: APP.offlineQu24Mixer, ...overrides };
}

/** The current mixer when the app is connected to a real console: it has an address. */
const REAL_QU24 = { ...APP.offlineQu24Mixer, ipAddress: '192.168.1.50', firmwareVersion: '1.95' };

let fake: FakeMixingStation;
const open: Harness[] = [];

async function start(state: FakeState, options: FakeOptions = {}): Promise<void> {
  fake = await startFakeMixingStation(state, { connectTimeoutMs: 50, ...options });
}

async function client(options: HarnessOptions = {}): Promise<Harness> {
  const harness = await connectHarness(fake.port, { settleTimeoutMs: 2000, ...options });
  open.push(harness);
  return harness;
}

const writer = (options: HarnessOptions = {}) => client({ elicitation: 'accept', ...options, write: { enabled: true, ...options.write } });

/** The app requests that change state, as "METHOD path". */
const changes = () => fake.appRequests.filter((r) => r.method === 'POST' || r.url.startsWith('/app/ui/selectedChannel/')).map((r) => `${r.method} ${r.url}`);

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close();
  await fake.close();
});

const CHANGING = [
  'connect_mixer', 'disconnect_mixer', 'login_console', 'save_app_settings', 'search_mixers', 'select_channel',
  'set_primary_network_interface', 'start_offline',
];

it('registers the tools that change the app only when writes are enabled', async () => {
  await start(appState());
  const readOnly = await (await client()).listToolNames();
  for (const tool of CHANGING) expect(readOnly).not.toContain(tool);
  expect(readOnly).toEqual(expect.arrayContaining(['get_mixer_search_results', 'list_mixer_models', 'list_network_interfaces']));
  const writable = await (await writer()).listToolNames();
  expect(writable).toEqual(expect.arrayContaining(CHANGING));
});

it('marks connect, disconnect, and offline mode as destructive', async () => {
  await start(appState());
  const annotations = await (await writer()).toolAnnotations();
  for (const tool of ['connect_mixer', 'disconnect_mixer', 'start_offline']) expect(annotations[tool]).toMatchObject({ destructiveHint: true });
});

describe('list_mixer_models', () => {
  it('lists each series with its models and ids, from the app', async () => {
    await start(appState());
    const result = await (await client()).call('list_mixer_models');
    expect(result.isError, result.text).toBe(false);
    const series = result.data!.series as { series: string; manufacturer: string; models: { model: string }[] }[];
    expect(series).toHaveLength(31);
    expect(series.find((s) => s.series === 'Qu (old)')).toEqual({
      series: 'Qu (old)',
      manufacturer: 'Allen&Heath',
      canSearch: true,
      models: ['Qu16', 'Qu24', 'Qu32', 'QuPac', 'QuSB'].map((model) => ({ model })),
    });
  });

  it('works while no mixer is open', async () => {
    await start(appState({ appState: IDLE }));
    expect((await (await client()).call('list_mixer_models')).isError).toBe(false);
  });
});

describe('list_network_interfaces', () => {
  it('lists each interface with its address and which one is primary', async () => {
    await start(appState());
    const result = await (await client()).call('list_network_interfaces');
    expect(result.data).toEqual({
      interfaces: [{ name: 'eth0', address: '192.168.1.20', subnetMask: '255.255.255.0', primary: true, primaryOverridden: false }],
    });
  });
});

describe('start_offline', () => {
  it('starts an offline Qu-24 from idle, and the channel tools work right after', async () => {
    await start(appState({ appState: IDLE }));
    const mcp = await writer();
    const result = await mcp.call('start_offline', { model: 'Qu-24' });
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toMatchObject({ topState: 'connected', mixer: { series: 'Qu (old)', model: 'Qu24', address: null } });
    expect(changes()).toEqual(['POST /app/mixers/offline']);
    expect(fake.appRequests.find((r) => r.url === '/app/mixers/offline')!.body).toEqual({ consoleId: 1, modelId: 1 });
    expect(mcp.approvalRequests).toEqual(['Start Mixing Station in offline mode as a Qu24 (Qu (old))?']);
    const channels = await mcp.call('list_channels');
    expect(channels.isError, channels.text).toBe(false);
  });

  it('closes an open offline mixer first, and ends on the new model', async () => {
    await start(appState());
    const mcp = await writer();
    const result = await mcp.call('start_offline', { model: 'X32' });
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toMatchObject({ mixer: { series: 'X32/M32', model: 'X32/M32' } });
    expect(changes()).toEqual(['POST /app/mixers/disconnect', 'POST /app/mixers/offline']);
    expect(mcp.approvalRequests).toEqual(['Start Mixing Station in offline mode as a X32/M32 (X32/M32)? This closes the offline Qu24.']);
  });

  it('reports when the app accepts offline mode but stays idle, as it did after some quick model switches', async () => {
    await start(appState({ appState: IDLE }), { ignoresOfflineStart: true });
    const result = await (await writer({ settleTimeoutMs: 300 })).call('start_offline', { model: 'Qu-24' });
    expect(result.text).toBe('Mixing Station did not open the offline Qu24 (state: idle/idle). Call get_status, then try again.');
  });

  it('refuses while a real console is connected, asking for an explicit disconnect', async () => {
    await start(appState({ mixer: REAL_QU24 }));
    const mcp = await writer();
    const result = await mcp.call('start_offline', { model: 'TF1' });
    expect(result.text).toBe(
      'Mixing Station is connected to the Qu24 at 192.168.1.50, a real console. Disconnect it first with disconnect_mixer; nothing was changed.',
    );
    expect(changes()).toEqual([]);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it.each([['decline' as const], ['accept-unchecked' as const]])('changes nothing when the person answers %s', async (answer) => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer({ elicitation: answer })).call('start_offline', { model: 'Qu-24' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Not changed: the person did not approve/);
    expect(changes()).toEqual([]);
  });

  it('is refused when the client cannot ask a person', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer({ elicitation: 'unsupported' })).call('start_offline', { model: 'Qu-24' });
    expect(result.text).toMatch(/needs a person's approval/);
    expect(changes()).toEqual([]);
  });

  it('refuses an unknown model', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer()).call('start_offline', { model: 'X' });
    expect(result.text).toBe('No mixer model is called "X". Call list_mixer_models for the supported models.');
    expect(changes()).toEqual([]);
  });

  it('tells "SQ-5" apart from "SQ5+"', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer()).call('start_offline', { model: 'SQ-5' });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.url === '/app/mixers/offline')!.body).toEqual({ consoleId: 5, modelId: 0 });
  });

  it('refuses a model name two series share, naming the series to pick', async () => {
    await start(appState({ appState: IDLE }));
    fake.state.available!.consoles.push({ ...fake.state.available!.consoles.find((c) => c.name === 'TF')!, consoleId: 99, name: 'TF (copy)' });
    const result = await (await writer()).call('start_offline', { model: 'TF1' });
    expect(result.text).toBe('"TF1" is a model of more than one series: TF, TF (copy). Give "series" too.');
    expect((await (await writer()).call('start_offline', { model: 'TF1', series: 'TF (copy)' })).isError).toBe(false);
  });
});

describe('disconnect_mixer', () => {
  it('returns the app to idle after a confirmation that names the console', async () => {
    await start(appState({ mixer: REAL_QU24 }));
    const mcp = await writer();
    const result = await mcp.call('disconnect_mixer');
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toMatchObject({ topState: 'idle', state: 'idle' });
    expect(changes()).toEqual(['POST /app/mixers/disconnect']);
    expect(mcp.approvalRequests).toEqual([
      'Disconnect Mixing Station from the Qu24 at 192.168.1.50? Nothing will control the console until it reconnects.',
    ]);
  });

  it('is refused without confirmation', async () => {
    await start(appState({ mixer: REAL_QU24 }));
    const result = await (await writer({ elicitation: 'decline' })).call('disconnect_mixer');
    expect(result.text).toMatch(/^Not changed/);
    expect(changes()).toEqual([]);
  });
});

describe('connect_mixer', () => {
  it('connects to a console by address and reports it', async () => {
    await start(appState({ appState: IDLE }), { reachable: { '192.168.1.50': REAL_QU24 } });
    const mcp = await writer();
    const result = await mcp.call('connect_mixer', { model: 'Qu-24', address: '192.168.1.50' });
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toMatchObject({ topState: 'connected', mixer: { model: 'Qu24', address: '192.168.1.50' } });
    expect(fake.appRequests.find((r) => r.url === '/app/mixers/connect')!.body).toEqual({ consoleId: 1, ip: '192.168.1.50' });
    expect(mcp.approvalRequests).toEqual(['Connect Mixing Station to the Qu (old) console at 192.168.1.50?']);
  });

  it('reports how a failed connection ended, with the app message', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer()).call('connect_mixer', { model: 'Qu-24', address: '192.0.2.1' });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Mixing Station could not connect to 192.0.2.1 (connecting/connectionLost: Could not connect: Connect timed out). ' +
        'Check the address and the network, then call disconnect_mixer before trying again.',
    );
  });

  it('reports a failed connection as soon as the app gives up, without waiting out the settle time', async () => {
    await start(appState({ appState: IDLE }));
    const started = Date.now();
    const result = await (await writer({ settleTimeoutMs: 10_000 })).call('connect_mixer', { model: 'Qu-24', address: '192.0.2.1' });
    expect(result.text).toMatch(/^Mixing Station could not connect/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reports the last state when the connection does not settle in time', async () => {
    await start(appState({ appState: IDLE }), { connectTimeoutMs: 60_000 });
    const result = await (await writer({ settleTimeoutMs: 300 })).call('connect_mixer', { model: 'Qu-24', address: '192.0.2.1' });
    expect(result.text).toBe(
      'Mixing Station had not finished connecting to 192.0.2.1 after 0.3 s (connecting/connecting: 192.0.2.1). Call get_status to follow it.',
    );
  });

  it('refuses while a real console is connected', async () => {
    await start(appState({ mixer: REAL_QU24 }));
    const mcp = await writer();
    expect((await mcp.call('connect_mixer', { model: 'TF1', address: '192.168.1.60' })).text).toMatch(/^Mixing Station is connected to the Qu24 at 192\.168\.1\.50, a real console/);
    expect(changes()).toEqual([]);
  });

  it('is refused without confirmation', async () => {
    await start(appState({ appState: IDLE }));
    expect((await (await writer({ elicitation: 'decline' })).call('connect_mixer', { model: 'Qu-24', address: '192.0.2.1' })).text).toMatch(/^Not changed/);
    expect(changes()).toEqual([]);
  });
});

describe('search_mixers', () => {
  it('starts a search from idle, and the results read back', async () => {
    await start(appState({ appState: IDLE }));
    const mcp = await writer();
    const result = await mcp.call('search_mixers', { series: 'Qu (old)' });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.url === '/app/mixers/search')!.body).toEqual({ consoleId: 1 });
    expect((await mcp.call('get_mixer_search_results')).data).toEqual({ state: 'connecting/searching', results: [] });
  });

  it('passes on the app refusal while a mixer is open', async () => {
    await start(appState());
    const result = await (await writer()).call('search_mixers', { series: 'Qu (old)' });
    expect(result.text).toMatch(/App state is not idle, please disconnect first/);
  });
});

describe('login_console', () => {
  it('logs in with the credentials from the environment and never shows them', async () => {
    await start(appState({ consoleUsers: [{ user: 'admin', password: 's3cret-pw' }] }));
    const result = await (await writer({ consoleLogin: { user: 'admin', password: 's3cret-pw' } })).call('login_console');
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toEqual({ loggedIn: true });
    expect(fake.appRequests.find((r) => r.url === '/console/auth/login')!.body).toEqual({ user: 'admin', password: 's3cret-pw' });
    expect(result.text).not.toContain('s3cret-pw');
  });

  it('reports a refused login without the credentials', async () => {
    await start(appState());
    const result = await (await writer({ consoleLogin: { user: 'admin', password: 's3cret-pw' } })).call('login_console');
    expect(result.text).toBe('The console refused the login of user "admin". Check MIXING_STATION_CONSOLE_USER and MIXING_STATION_CONSOLE_PASSWORD.');
    expect(result.text).not.toContain('s3cret-pw');
  });

  it('asks for the environment variables when none are set', async () => {
    await start(appState());
    const result = await (await writer()).call('login_console');
    expect(result.text).toBe('No console login is configured: set MIXING_STATION_CONSOLE_PASSWORD (and MIXING_STATION_CONSOLE_USER if the console has users) where the server starts.');
    expect(changes()).toEqual([]);
  });

  it('takes no credentials as arguments', async () => {
    await start(appState());
    const result = await (await writer()).call('login_console', { password: 'x' });
    expect(result.isError).toBe(true);
    expect(changes()).toEqual([]);
  });
});

describe('select_channel', () => {
  it('selects a channel in the Mixing Station UI by label', async () => {
    await start(appState());
    const result = await (await writer()).call('select_channel', { name: 'Input 3' });
    expect(result.isError, result.text).toBe(false);
    expect(changes()).toEqual(['GET /app/ui/selectedChannel/2']);
    expect(result.data).toEqual({ selected: { index: 2, label: 'Input 3', name: 'Vox' } });
  });
});

describe('save_app_settings', () => {
  it('asks the app to save its settings', async () => {
    await start(appState());
    const result = await (await writer()).call('save_app_settings');
    expect(result.isError, result.text).toBe(false);
    expect(changes()).toEqual(['POST /app/save']);
  });
});

describe('set_primary_network_interface', () => {
  it('refuses unless the app is idle', async () => {
    await start(appState());
    const result = await (await writer()).call('set_primary_network_interface', { name: 'eth0' });
    expect(result.text).toBe('The primary network interface can change only while Mixing Station is idle (now connected/connected). Disconnect first.');
    expect(changes()).toEqual([]);
  });

  it('refuses an interface the app does not list, since the app would ignore it silently', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer()).call('set_primary_network_interface', { name: 'wlan9' });
    expect(result.text).toBe('Mixing Station has no network interface "wlan9". Its interfaces: eth0.');
    expect(changes()).toEqual([]);
  });

  it('sets a listed interface while idle', async () => {
    await start(appState({ appState: IDLE }));
    const result = await (await writer()).call('set_primary_network_interface', { name: 'eth0' });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.url === '/app/network/interfaces/primary')!.body).toEqual({ name: 'eth0' });
  });
});
