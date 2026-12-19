import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import { type ChannelSends, sendTo } from '../sends.js';
import type { ConsoleWriter, PreparedWrite } from '../writes.js';
import { READ_ONLY, toolResult } from './result.js';
import { applyWithApproval, DESTRUCTIVE, prepared, SAFETY_NOTE } from './write.js';

const CHANNEL = {
  index: z.number().int().min(0).optional().describe('0-based data index of the sending channel, from list_channels.'),
  name: z.string().min(1).optional().describe('Console name or label of the sending channel, such as "Input 1" or "Kick".'),
};

const BUSES_NOTE =
  'A bus is named as Mixing Station names it ("Mix 2", "FxSnd 1", "StMix 5-6"), or by the label or name of its ' +
  'channel ("St Mix 1", "Monitors"). Some sends only assign the channel to a bus, such as a group: they have no level. ' +
  'Levels are in dB; -90 and below mean -∞. ';

export function registerSendTools(server: McpServer, reader: ConsoleReader, sends: ChannelSends, writer?: ConsoleWriter): void {
  server.registerTool(
    'get_channel_sends',
    {
      title: 'Get channel sends',
      description: `List one channel's sends: the bus each feeds, its level, and whether it is on. ${BUSES_NOTE}`,
      inputSchema: z.object(CHANNEL),
      annotations: READ_ONLY,
    },
    async (args) =>
      toolResult(async () => {
        await reader.requireConnected();
        return sends.read(resolveChannel(await reader.channels(), args));
      }),
  );

  if (!writer) return;

  server.registerTool(
    'set_channel_send',
    {
      title: 'Set a channel send',
      description:
        "Change one channel's send to a bus: its level, absolutely (levelDb) or relatively (levelChangeDb, which " +
        `starts from -90 when the send is at -∞), or whether it is on. ${BUSES_NOTE}${SAFETY_NOTE}`,
      inputSchema: z.object({
        ...CHANNEL,
        bus: z.string().min(1).describe('The bus, such as "Mix 2" or "Monitors".'),
        levelDb: z.number().optional().describe('New send level in dB.'),
        levelChangeDb: z.number().optional().describe('Change to the send level in dB, such as -3 or 6.'),
        on: z.boolean().optional().describe('Switch the send, or the assignment, on or off.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) => {
      const plans = await prepared(async () => {
        await reader.requireConnected();
        if (args.levelDb !== undefined && args.levelChangeDb !== undefined) throw new MixingStationError('Give "levelDb" or "levelChangeDb", not both.');
        const channel = resolveChannel(await reader.channels(), args);
        const send = sendTo(channel, await sends.layout(channel), args.bus);
        const level = args.levelDb ?? (args.levelChangeDb !== undefined ? (await sends.level(send)) + args.levelChangeDb : undefined);
        if (level !== undefined && send.assignment) {
          throw new MixingStationError(`${channel.label} is assigned to ${send.bus} without a send level; it can only be switched on or off.`);
        }
        const result: PreparedWrite[] = [];
        if (level !== undefined) result.push(await writer.prepare(`${send.path}.lvl`, level));
        if (args.on !== undefined) result.push(await writer.prepare(`${send.path}.on`, args.on));
        if (result.length === 0) throw new MixingStationError('Nothing to change: give levelDb, levelChangeDb, or on.');
        return result;
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );
}
