import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { ConsoleReader } from '../console.js';
import type { ParameterExplorer } from '../parameters.js';
import { READ_ONLY, toolResult } from './result.js';

const PATHS_NOTE =
  'Paths are dot-separated, such as "ch.0.mix.lvl". Channel parameters live under "ch.<index>", where the index is ' +
  '0-based: "ch.0" is the first channel (Input 1), not channel 0. The tree differs from console to console.';

const ENUM_NOTE =
  'With format "val", an enum reads as its entry id, with the entry name next to it, the same ids ' +
  'describe_parameter lists and set_parameter takes. ';

const MUTE_NOTE =
  'Values are raw. A channel\'s "mix.on" is true when the channel is unmuted and false when it is muted, ' +
  'so "ch.0.mix.on": false means the first channel is muted; get_channel and get_mix_overview report "muted" directly. ' +
  'Other "on" parameters, such as "preamp.filter.0.on", are true when enabled. ';

const PATTERNS = z
  .array(z.string().min(1))
  .min(1)
  .max(20)
  .describe('Parameter paths. "*" stands for exactly one segment: "ch.*.mix.lvl" is the fader level of every channel.');

const FORMAT = z
  .enum(['val', 'norm'])
  .default('val')
  .describe('"val" (default) for values in real units such as dB; "norm" for values normalized from 0 to 1.');

export function registerParameterTools(server: McpServer, reader: ConsoleReader, explorer: ParameterExplorer): void {
  server.registerTool(
    'browse_parameters',
    {
      title: 'Browse console parameters',
      description:
        'List one level of the console parameter tree: the parameters and the branches directly under a path. ' +
        'Start without a path and go down one branch at a time; titles such as "Filter (HPF/LPF)" or "Dynamics" ' +
        'say what a branch holds, and browsing "ch" labels every channel. ' +
        PATHS_NOTE,
      inputSchema: z.object({
        path: z.string().optional().describe('Branch to list, such as "ch.0.preamp". Omit for the top of the tree.'),
      }),
      annotations: READ_ONLY,
    },
    ({ path }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { ...(await explorer.browse(path ?? '')) };
      }),
  );

  server.registerTool(
    'describe_parameter',
    {
      title: 'Describe a console parameter',
      description:
        'Describe one parameter from its console definition: title, type (float, boolean, enum, string), unit, ' +
        'min and max, enum values, or string constraints. A null unit means the definition gives none. ' +
        MUTE_NOTE +
        PATHS_NOTE,
      inputSchema: z.object({
        path: z.string().min(1).describe('Parameter path from browse_parameters, such as "ch.0.mix.lvl".'),
      }),
      annotations: READ_ONLY,
    },
    ({ path }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { ...(await explorer.describe(path)) };
      }),
  );

  server.registerTool(
    'read_parameters',
    {
      title: 'Read console parameters',
      description:
        'Read the current values of up to 20 paths or patterns in one call. Answers at most 500 values, in path ' +
        'order; when more match, it adds "total" and "truncated": narrow the patterns to see the rest. ' +
        '"unmatched" lists patterns that matched nothing. Values of ch.<index> paths carry the channel label. ' +
        MUTE_NOTE +
        ENUM_NOTE +
        PATHS_NOTE,
      inputSchema: z.object({ paths: PATTERNS, format: FORMAT }),
      annotations: READ_ONLY,
    },
    ({ paths, format }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { format, ...(await explorer.read(paths, format)) };
      }),
  );

  server.registerTool(
    'watch_parameters',
    {
      title: 'Watch console parameters',
      description:
        'Watch parameters for a bounded time and report what changed, for example while someone moves a fader at ' +
        'the console. Returns one entry per changed parameter with its first and last value and how many times it ' +
        'changed. Blocks other tools until it ends. ' +
        MUTE_NOTE +
        ENUM_NOTE.replace('the entry name', 'the entry names (fromName, toName)') +
        PATHS_NOTE,
      inputSchema: z.object({
        paths: PATTERNS,
        // MCP clients commonly give up on a request after 60 s; leave room for the starting values.
        seconds: z.number().int().min(1).max(45).default(10).describe('How long to watch, from 1 to 45 seconds.'),
        format: FORMAT,
      }),
      annotations: READ_ONLY,
    },
    ({ paths, seconds, format }) =>
      toolResult(async () => {
        await reader.requireConnected();
        return { format, seconds, ...(await explorer.watch(paths, format, seconds * 1000)) };
      }),
  );
}
