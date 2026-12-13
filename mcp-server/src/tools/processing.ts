import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, resolveChannel } from '../console.js';
import type { ChannelProcessing } from '../processing.js';
import type { ConsoleWriter, PreparedWrite } from '../writes.js';
import { READ_ONLY, toolResult } from './result.js';
import { applyWithApproval, DESTRUCTIVE, prepared, SAFETY_NOTE } from './write.js';

const CHANNEL = {
  index: z.number().int().min(0).optional().describe('0-based data index from list_channels.'),
  name: z.string().min(1).optional().describe('Console name or label, such as "Kick" or "Input 1".'),
};

const TERMS =
  'Units: frequency in Hz, gain, threshold, and range in dB, attack, hold, and release in ms. EQ bands are ' +
  'numbered from 1, like on the console. A ratio is a number, 4 meaning 4:1, or "inf". Filter types are names ' +
  'from the console, such as "PEQ" or "Lo-Shelf". ';

const DB = z.number();
const MS = z.number().min(0);

export function registerProcessingTools(
  server: McpServer,
  reader: ConsoleReader,
  processing: ChannelProcessing,
  writer?: ConsoleWriter,
): void {
  server.registerTool(
    'get_channel_processing',
    {
      title: 'Get channel processing',
      description:
        "Read one channel's high-pass filter (hpf), parametric EQ with every band, gate, and compressor. " +
        TERMS +
        'A section the channel does not have is null; a field it does not have is left out (the Ui24 high-pass ' +
        'filter has no on switch, for example).',
      inputSchema: z.object(CHANNEL),
      annotations: READ_ONLY,
    },
    async (args) =>
      toolResult(async () => {
        await reader.requireConnected();
        return processing.read(resolveChannel(await reader.channels(), args));
      }),
  );

  if (!writer) return;

  const section = (shape: Record<string, z.ZodType>) => z.object(shape).partial().optional();
  server.registerTool(
    'set_channel_processing',
    {
      title: 'Set channel processing',
      description:
        "Change one channel's high-pass filter, parametric EQ bands, gate, or compressor; give only what changes. " +
        'This is the parametric EQ, not the graphic EQ (set_graphic_eq). Outputs such as mixes have both: when a ' +
        'request on an output does not say which EQ, ask which EQ the person means before changing either. ' +
        TERMS +
        'Use get_channel_processing first to see what the channel has. EQ gain has its own ceiling ' +
        `(MIXING_STATION_MAX_EQ_BOOST_DB). ${SAFETY_NOTE}`,
      inputSchema: z.object({
        ...CHANNEL,
        hpf: section({ on: z.boolean(), freqHz: z.number(), type: z.string() }),
        eq: section({
          on: z.boolean(),
          bands: z.array(
            z.object({
              band: z.number().int().min(1).describe('Band number, from 1.'),
              type: z.string().optional(),
              freqHz: z.number().optional(),
              gainDb: DB.optional(),
              q: z.number().optional(),
            }),
          ),
        }),
        gate: section({ on: z.boolean(), thresholdDb: DB, rangeDb: DB, attackMs: MS, holdMs: MS, releaseMs: MS }),
        compressor: section({
          on: z.boolean(),
          thresholdDb: DB,
          ratio: z.union([z.number(), z.literal('inf')]),
          attackMs: MS,
          releaseMs: MS,
          makeupDb: DB,
        }),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ index, name, ...change }, ctx) => {
      const plans = await prepared(async () => {
        await reader.requireConnected();
        const channel = resolveChannel(await reader.channels(), { index, name });
        const result: PreparedWrite[] = [];
        for (const write of await processing.plan(channel, change)) result.push(await writer.prepare(write.path, write.value));
        return result;
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );
}
