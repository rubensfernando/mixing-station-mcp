import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, filterByType, resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import type { Meters } from '../meters.js';
import { READ_ONLY, toolResult } from './result.js';

const SECONDS = z
  .number()
  .int()
  .min(1)
  .max(10)
  .default(2)
  .describe('How long to sample, from 1 to 10 seconds. Default 2.');

const LEVELS_NOTE =
  'Values are in dB on the console meter scale, as Mixing Station shows them. clipDb is where that scale clips ' +
  '(0 dBFS): +18 on a Qu-24, whose meters read 0 at 18 dB below clip. Peak is the highest sample, average the ' +
  'mean of the sampled dB values, over frames every 100 ms. On a Qu-24, -110 is silence. Other tools wait until ' +
  'the sample ends.';
const DYNAMICS_NOTE =
  ' Gate and compressor maxReductionDb is the deepest reduction over the sample, as a negative dB value; 0 means ' +
  'no reduction, and a closed gate reads its range. A gate that opened and closed during the sample still reports ' +
  'its closed depth. DCAs carry no audio and read -90.';

export function registerMeterTools(server: McpServer, reader: ConsoleReader, meters: Meters): void {
  server.registerTool(
    'sample_meters',
    {
      title: 'Sample channel meters',
      description:
        'Sample channel meters for a few seconds and summarize them: peak and average level per channel, in ' +
        'channel order. Stereo channels add "left" and "right". Where the console meters them, "gate" and ' +
        '"compressor" give the input peak and the deepest gain reduction (negative dB). Sample every channel, ' +
        `one type ("type", such as "Input"), or one channel ("index" or "name"). ${LEVELS_NOTE}${DYNAMICS_NOTE}`,
      inputSchema: z.object({
        seconds: SECONDS,
        type: z.string().optional().describe('Only channels of this type, such as "Input". Case-insensitive.'),
        index: z.number().int().min(0).optional().describe('One channel: 0-based data index from list_channels.'),
        name: z.string().min(1).optional().describe('One channel: console name or label, such as "Kick" or "Input 1".'),
      }),
      annotations: READ_ONLY,
    },
    ({ seconds, type, index, name }) =>
      toolResult(async () => {
        await reader.requireConnected();
        const all = await reader.channels();
        if (type !== undefined && (index !== undefined || name !== undefined)) {
          throw new MixingStationError('Give "type", or one channel by "index" or "name", not both.');
        }
        const channels = index !== undefined || name !== undefined ? [resolveChannel(all, { index, name })] : filterByType(all, type);
        return meters.channels(channels, seconds);
      }),
  );

  server.registerTool(
    'sample_rta',
    {
      title: 'Sample the RTA',
      description:
        "Sample the console's real-time analyzer for a few seconds: peak and average per band, labeled with the " +
        `band frequencies the console reports. Useful to find where a resonance or feedback sits. ${LEVELS_NOTE}`,
      inputSchema: z.object({ seconds: SECONDS }),
      annotations: READ_ONLY,
    },
    ({ seconds }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return meters.rta(seconds);
      }),
  );
}
