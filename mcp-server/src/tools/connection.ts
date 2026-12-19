import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type MixerConnection, type MixerModel } from '../connection.js';
import { type ConsoleReader, resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import { READ_ONLY, toolResult } from './result.js';
import { approval, type Context, DESTRUCTIVE, failure } from './write.js';

const CHANGES_APP = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const MODEL = {
  model: z.string().min(1).describe('Mixer model, as list_mixer_models names it, such as "Qu24", "X32/M32", or "TF1". Hyphens and spaces do not matter.'),
  series: z.string().min(1).optional().describe('Series, only when the model name exists in more than one series.'),
};

const APPROVAL_NOTE = 'A person at the client must approve it each time; it is refused when they decline or the client cannot ask.';

export function registerConnectionTools(server: McpServer, reader: ConsoleReader, connection: MixerConnection, writes: boolean): void {
  server.registerTool(
    'list_mixer_models',
    {
      title: 'List mixer models',
      description: 'List the mixer series and models Mixing Station supports, for start_offline, connect_mixer, and search_mixers.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      toolResult(async () => ({
        series: (await connection.series()).map((s) => ({
          series: s.name,
          manufacturer: s.manufacturer ?? null,
          canSearch: s.canSearch ?? false,
          models: s.modelEnums.map((m) => ({ model: m.name })),
        })),
      })),
  );

  server.registerTool(
    'list_network_interfaces',
    {
      title: 'List network interfaces',
      description: "List the computer's network interfaces as Mixing Station sees them, with their addresses and which one it uses to find and reach mixers.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () => toolResult(async () => ({ interfaces: (await connection.interfaces()).map(describeInterface) })),
  );

  server.registerTool(
    'get_mixer_search_results',
    {
      title: 'Get mixer search results',
      description: 'Read the mixers that the search started by search_mixers has found so far, as Mixing Station reports them.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () => toolResult(() => connection.searchResults()),
  );

  if (!writes) return;

  /** Asks a person before a connection change; then runs it and reports the status. */
  const confirmed = async (ctx: Context, plan: () => Promise<{ subject: unknown; message: string; reason: string; run: () => Promise<void> }>) => {
    let planned;
    try {
      planned = await plan();
    } catch (error) {
      if (error instanceof MixingStationError) return failure(error.message);
      throw error;
    }
    const asked = approval(server, ctx, planned.subject, planned.message, planned.reason);
    if (asked) return asked;
    return toolResult(async () => {
      await planned.run();
      return reader.status();
    });
  };

  const closing = (mixer: { currentModel?: string } | undefined) => (mixer ? ` This closes the offline ${mixer.currentModel}.` : '');

  server.registerTool(
    'start_offline',
    {
      title: 'Start offline mode',
      description:
        'Open a mixer model in Mixing Station offline mode, with no console attached: safe for trying changes. ' +
        'An open offline mixer is closed first. Refused while a real console is connected: disconnect it first. ' +
        APPROVAL_NOTE,
      inputSchema: z.object(MODEL),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      confirmed(ctx, async () => {
        const opened = await connection.notRealConsole();
        const target = await connection.findModel(args.model, args.series);
        return {
          subject: ['offline', target, opened.state, opened.mixer?.currentModel],
          message: `Start Mixing Station in offline mode as a ${label(target)}?${closing(opened.mixer)}`,
          reason: `start offline mode as a ${target.model}`,
          run: () => connection.startOffline(target, opened),
        };
      }),
  );

  server.registerTool(
    'connect_mixer',
    {
      title: 'Connect to a mixer',
      description:
        'Connect Mixing Station to a real console by its address, and follow the connection until it settles. ' +
        'An open offline mixer is closed first. Refused while a real console is connected. ' +
        APPROVAL_NOTE,
      inputSchema: z.object({ ...MODEL, address: z.string().min(1).describe('IP address or host name of the console.') }),
      annotations: { ...DESTRUCTIVE, openWorldHint: true },
    },
    async (args, ctx) =>
      confirmed(ctx, async () => {
        const opened = await connection.notRealConsole();
        const target = await connection.findModel(args.model, args.series);
        return {
          subject: ['connect', target, args.address, opened.state, opened.mixer?.currentModel],
          message: `Connect Mixing Station to the ${target.series} console at ${args.address}?${closing(opened.mixer)}`,
          reason: `connect to ${args.address}`,
          run: () => connection.connect(target, args.address, opened),
        };
      }),
  );

  server.registerTool(
    'disconnect_mixer',
    {
      title: 'Disconnect the mixer',
      description:
        'Disconnect Mixing Station from its mixer, real or offline, and wait for idle. Disconnecting a real console during a show ' +
        `leaves nothing in control of it from this app. ${APPROVAL_NOTE}`,
      inputSchema: z.object({}),
      annotations: DESTRUCTIVE,
    },
    async (_args, ctx) =>
      confirmed(ctx, async () => {
        const state = await reader.appState();
        const mixer = state.topState === 'connected' ? await reader.currentMixer() : undefined;
        const what = mixer?.ipAddress
          ? `the ${mixer.currentModel} at ${mixer.ipAddress}? Nothing will control the console until it reconnects.`
          : mixer
            ? `the offline ${mixer.currentModel}?`
            : `its current attempt (${state.topState}/${state.state})?`;
        return {
          subject: ['disconnect', state, mixer?.ipAddress, mixer?.currentModel],
          message: `Disconnect Mixing Station from ${what}`,
          reason: 'disconnect the mixer',
          run: () => connection.disconnect(),
        };
      }),
  );

  server.registerTool(
    'search_mixers',
    {
      title: 'Search for mixers',
      description:
        'Start searching the network for mixers of one series; read what it finds with get_mixer_search_results. ' +
        'Mixing Station searches only while idle, with no mixer open.',
      inputSchema: z.object({ series: z.string().min(1).describe('Series to search for, as list_mixer_models names it, such as "Qu (old)".') }),
      annotations: CHANGES_APP,
    },
    (args) =>
      toolResult(async () => {
        const series = await connection.findSeries(args.series);
        await connection.search(series);
        return { searching: series.name };
      }),
  );

  server.registerTool(
    'login_console',
    {
      title: 'Log in to the console',
      description:
        'Log in to a console that asks for a password, with the credentials set where the server starts ' +
        '(MIXING_STATION_CONSOLE_USER, MIXING_STATION_CONSOLE_PASSWORD). It takes no credentials and never shows them.',
      inputSchema: z.object({}).strict(),
      annotations: CHANGES_APP,
    },
    () =>
      toolResult(async () => {
        await connection.logIn();
        return { loggedIn: true };
      }),
  );

  server.registerTool(
    'select_channel',
    {
      title: 'Select a channel in Mixing Station',
      description: 'Select a channel in the Mixing Station UI, as tapping it would. It changes no console parameter.',
      inputSchema: z.object({
        index: z.number().int().min(0).optional().describe('0-based data index of the channel, from list_channels.'),
        name: z.string().min(1).optional().describe('Console name or label of the channel, such as "Input 3" or "Kick".'),
      }),
      annotations: CHANGES_APP,
    },
    (args) =>
      toolResult(async () => {
        await reader.requireConnected();
        const channel = resolveChannel(await reader.channels(), args);
        await connection.selectChannel(channel.index);
        return { selected: { index: channel.index, label: channel.label, name: channel.name } };
      }),
  );

  server.registerTool(
    'save_app_settings',
    {
      title: 'Save Mixing Station settings',
      description: "Save Mixing Station's current app settings, so they survive a restart.",
      inputSchema: z.object({}),
      annotations: CHANGES_APP,
    },
    () =>
      toolResult(async () => {
        await connection.save();
        return { saved: true };
      }),
  );

  server.registerTool(
    'set_primary_network_interface',
    {
      title: 'Set the primary network interface',
      description:
        'Choose the network interface Mixing Station uses to find and reach mixers, by name from list_network_interfaces. ' +
        'Only while idle, before a search or connection.',
      inputSchema: z.object({ name: z.string().min(1).describe('Interface name, as list_network_interfaces gives it.') }),
      annotations: CHANGES_APP,
    },
    (args) => toolResult(async () => ({ interfaces: (await connection.setPrimaryInterface(args.name)).map(describeInterface) })),
  );
}

function label(target: MixerModel): string {
  return `${target.model} (${target.series})`;
}

function describeInterface(i: Record<string, unknown>) {
  return {
    name: i.name,
    address: i.ipAddress ?? null,
    subnetMask: i.subnetMask ?? null,
    primary: i.isPrimary === true,
    primaryOverridden: i.overridePrimary === true,
  };
}
