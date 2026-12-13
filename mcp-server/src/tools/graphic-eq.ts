import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import { bandAt, type GraphicEq } from '../graphic-eq.js';
import type { ConsoleWriter, PreparedWrite } from '../writes.js';
import { READ_ONLY, toolResult } from './result.js';
import { applyWithApproval, DESTRUCTIVE, prepared, SAFETY_NOTE } from './write.js';

const CHANNEL = {
  index: z.number().int().min(0).optional().describe('0-based data index from list_channels.'),
  name: z.string().min(1).optional().describe('Console name or label, such as "Mix 1" or "Main 1".'),
};

const BANDS_NOTE =
  'Graphic EQs sit on outputs such as mixes, matrices, and the main. Bands are labeled with ISO third-octave ' +
  'center frequencies in Hz (28 bands: 31.5 to 16000; 31 bands: 20 to 20000), since Mixing Station gives none. ';

export function registerGraphicEqTools(server: McpServer, reader: ConsoleReader, graphicEq: GraphicEq, writer?: ConsoleWriter): void {
  server.registerTool(
    'get_graphic_eq',
    {
      title: 'Get a graphic EQ',
      description: `Read one output channel's graphic EQ: whether it is on, and the gain of every band in dB. ${BANDS_NOTE}`,
      inputSchema: z.object(CHANNEL),
      annotations: READ_ONLY,
    },
    async (args) =>
      toolResult(async () => {
        await reader.requireConnected();
        return graphicEq.read(resolveChannel(await reader.channels(), args));
      }),
  );

  if (!writer) return;

  server.registerTool(
    'set_graphic_eq',
    {
      title: 'Set a graphic EQ',
      description:
        "Change bands of one output channel's graphic EQ by frequency, absolutely (gainDb) or relatively " +
        '(gainChangeDb, such as -3 to cut 3 dB), or switch it on or off. This is the graphic EQ, not the parametric ' +
        'EQ (set_channel_processing). Outputs have both: when a request does not say which EQ, ask which EQ the ' +
        "person means before changing either. The frequency must be one of the EQ's " +
        `bands; get_graphic_eq lists them. ${BANDS_NOTE}Band gain has the EQ boost ceiling ` +
        `(MIXING_STATION_MAX_EQ_BOOST_DB). ${SAFETY_NOTE}`,
      inputSchema: z.object({
        ...CHANNEL,
        on: z.boolean().optional(),
        bands: z
          .array(
            z.object({
              frequencyHz: z.number().positive().describe('Band center frequency in Hz, such as 2500.'),
              gainDb: z.number().optional().describe('New gain in dB.'),
              gainChangeDb: z.number().optional().describe('Change to the gain in dB, such as -3.'),
            }),
          )
          .optional(),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ index, name, on, bands }, ctx) => {
      const plans = await prepared(async () => {
        await reader.requireConnected();
        const channel = resolveChannel(await reader.channels(), { index, name });
        const layout = await graphicEq.layout(channel);
        const result: PreparedWrite[] = [];
        if (on !== undefined) {
          if (!layout.onPath) throw new MixingStationError(`${channel.label}'s graphic EQ has no on switch.`);
          result.push(await writer.prepare(layout.onPath, on));
        }
        for (const change of bands ?? []) {
          if ((change.gainDb === undefined) === (change.gainChangeDb === undefined)) {
            throw new MixingStationError(`Give "gainDb" or "gainChangeDb" for the ${change.frequencyHz} Hz band, not both or neither.`);
          }
          const band = bandAt(channel, layout, change.frequencyHz);
          const value = change.gainDb ?? ((await writer.current(band.path)) as number) + change.gainChangeDb!;
          result.push(await writer.prepare(band.path, value));
        }
        if (result.length === 0) throw new MixingStationError('Nothing to change: give "on" or "bands".');
        return result;
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );
}
