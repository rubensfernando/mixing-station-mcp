import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, resolveChannel } from '../console.js';
import { errorMessage, MixingStationError } from '../errors.js';
import { READ_ONLY, toolResult } from './result.js';

const NUMBERING_NOTE =
  'Each channel has a 0-based "index" (Mixing Station data path ch.<index>) and a 1-based "number" within its type; ' +
  '"label" combines type and number, such as "Input 1". Refer to channels by label or name when talking to people.';

export function registerReadTools(server: McpServer, reader: ConsoleReader): void {
  server.registerTool(
    'get_status',
    {
      title: 'Get Mixing Station status',
      description:
        'Report whether Mixing Station is reachable, its connection state, and which mixer it is connected to. ' +
        'Call this first when other tools fail.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      toolResult(async () => {
        let state;
        try {
          state = await reader.appState();
        } catch (error) {
          if (!(error instanceof MixingStationError)) throw error;
          return { reachable: false, connected: false, message: errorMessage(error) };
        }
        const connected = state.topState === 'connected';
        const mixer = connected ? await reader.currentMixer() : null;
        return {
          reachable: true,
          connected,
          topState: state.topState,
          state: state.state,
          ...(state.msg ? { message: state.msg } : {}),
          ...(typeof state.progress === 'number' ? { progress: state.progress } : {}),
          mixer: mixer && {
            manufacturer: mixer.manufacturer ?? null,
            series: mixer.name ?? null,
            model: mixer.currentModel ?? null,
            firmwareVersion: mixer.firmwareVersion ?? null,
            address: mixer.ipAddress ?? null,
          },
        };
      }),
  );

  server.registerTool(
    'get_console_info',
    {
      title: 'Get console architecture',
      description:
        'Describe the connected console: channel types (inputs, buses, mains, and so on) with their counts, ' +
        'index ranges, and stereo/mono layout.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () =>
      toolResult(async () => {
        await reader.requireConnected();
        const info = await reader.consoleInfo();
        return {
          totalChannels: info.totalChannels,
          channelTypes: info.channelTypes.map((type) => ({
            name: type.name,
            shortName: type.shortName,
            count: type.count,
            stereo: type.stereo,
            firstIndex: type.offset,
            lastIndex: type.offset + type.count - 1,
          })),
          rtaBands: info.rtaFrequencies?.length ?? 0,
        };
      }),
  );

  server.registerTool(
    'list_channels',
    {
      title: 'List channels',
      description: `List every channel of the connected console with its name. ${NUMBERING_NOTE}`,
      inputSchema: z.object({
        type: z.string().optional().describe('Only list channels of this type, such as "Input". Case-insensitive.'),
      }),
      annotations: READ_ONLY,
    },
    ({ type }) =>
      toolResult(async () => {
        await reader.requireConnected();
        const channels = filterByType(await reader.channels(), type);
        return { channels };
      }),
  );

  server.registerTool(
    'get_channel',
    {
      title: 'Get one channel',
      description:
        'Read the mix state of one channel: fader level in dB, mute, and pan. ' +
        `Select it by "index" or by "name" (console name or label such as "Input 1"). ${NUMBERING_NOTE}`,
      inputSchema: z.object({
        index: z.number().int().min(0).optional().describe('0-based data index from list_channels.'),
        name: z.string().min(1).optional().describe('Console name or label, such as "Kick" or "Input 1".'),
      }),
      annotations: READ_ONLY,
    },
    ({ index, name }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { channel: resolveChannel(await reader.mix(), { index, name }) };
      }),
  );

  server.registerTool(
    'get_mix_overview',
    {
      title: 'Get mix overview',
      description:
        'Read fader level (dB), mute, and pan of every channel in one call. A null value means the channel ' +
        'has no such parameter. A level at the bottom of the fader range (-90 dB) means the fader is fully down. ' +
        "Pan uses the console's own scale (for example -37 to 37, or -100 to 100), with 0 at center and negative " +
        'values to the left; describe_parameter on "ch.<index>.mix.pan" gives the range. ' +
        NUMBERING_NOTE,
      inputSchema: z.object({
        type: z.string().optional().describe('Only include channels of this type, such as "Input". Case-insensitive.'),
      }),
      annotations: READ_ONLY,
    },
    ({ type }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { channels: filterByType(await reader.mix(), type) };
      }),
  );
}

function filterByType<T extends { type: string; shortType: string }>(channels: T[], type: string | undefined): T[] {
  if (!type) return channels;
  const wanted = type.trim().toLowerCase();
  const filtered = channels.filter((c) => c.type.toLowerCase() === wanted || c.shortType.toLowerCase() === wanted);
  if (filtered.length === 0) {
    const types = [...new Set(channels.map((c) => c.type))].join(', ');
    throw new MixingStationError(`There are no channels of type "${type}". Available types: ${types}.`);
  }
  return filtered;
}
