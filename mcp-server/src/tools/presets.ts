import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type ConsoleReader, resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import type { Presets } from '../presets.js';
import { READ_ONLY, toolResult } from './result.js';
import { approval, type Context, DESTRUCTIVE, failure } from './write.js';

const SAVES_FILE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const NAME = z.string().describe('Name of the saved scene or preset: up to 64 letters, digits, spaces, "-", or "_".');
const OVERWRITE = z.boolean().optional().describe('Replace a saved one with the same name. Off by default.');
const CHANNEL = {
  index: z.number().int().min(0).optional().describe('0-based data index of the channel, from list_channels.'),
  channel: z.string().min(1).optional().describe('Console name or label of the channel, such as "Input 1" or "Kick".'),
};

const BYPASS_NOTE =
  "A recall does not go through the server's limits: levels come back exactly as saved, even above the level ceiling. " +
  'A person at the client must approve it each time; it is refused when they decline or the client cannot ask.';

export function registerPresetTools(server: McpServer, reader: ConsoleReader, presets: Presets, writes: { maxLevelDb: number } | undefined): void {
  const channelOf = async (args: { index?: number | undefined; channel?: string | undefined }) => {
    await reader.requireConnected();
    return resolveChannel(await reader.channels(), { index: args.index, name: args.channel });
  };

  server.registerTool(
    'save_scene',
    {
      title: 'Save a scene',
      description:
        "Save the whole mix as a Mixing Station scene, to a file on this computer under a name, as a snapshot to fall back on. " +
        'The scene itself is not returned. It reads the console without changing it.',
      inputSchema: z.object({ name: NAME, overwrite: OVERWRITE }),
      annotations: SAVES_FILE,
    },
    (args) => toolResult(() => presets.saveScene(args.name, args.overwrite ?? false)),
  );

  server.registerTool(
    'save_channel_preset',
    {
      title: 'Save a channel preset',
      description: "Save one channel's settings as a Mixing Station channel preset, to a file on this computer under a name.",
      inputSchema: z.object({ name: NAME, ...CHANNEL, overwrite: OVERWRITE }),
      annotations: SAVES_FILE,
    },
    (args) => toolResult(async () => presets.saveChannelPreset(args.name, await channelOf(args), args.overwrite ?? false)),
  );

  server.registerTool(
    'list_presets',
    {
      title: 'List saved scenes and presets',
      description: 'List the saved scenes and channel presets, with the mixer model each was saved on.',
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () => toolResult(() => presets.list()),
  );

  if (!writes) return;

  /** Asks a person before a recall; then runs it. */
  const confirmed = async (ctx: Context, plan: () => Promise<{ subject: unknown; message: string; reason: string; run: () => Promise<Record<string, unknown>> }>) => {
    let planned;
    try {
      planned = await plan();
    } catch (error) {
      if (error instanceof MixingStationError) return failure(error.message);
      throw error;
    }
    const asked = approval(server, ctx, planned.subject, planned.message, planned.reason);
    return asked ?? toolResult(planned.run);
  };

  server.registerTool(
    'apply_scene',
    {
      title: 'Recall a scene',
      description: `Recall a saved scene: the whole mix goes back to how it was saved. Only a scene saved on the same mixer model. ${BYPASS_NOTE}`,
      inputSchema: z.object({ name: NAME }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      confirmed(ctx, async () => {
        const { file, model, hot } = await presets.scene(args.name, writes.maxLevelDb);
        const above = hot.length ? ` Above the ${writes.maxLevelDb} dB ceiling: ${hot.join(', ')}.` : '';
        return {
          subject: ['scene', args.name, file.savedAt, model],
          message:
            `Recall the scene "${args.name}" on the ${model}? It replaces the current mix, and the server's limits do not apply to it: ` +
            `levels come back exactly as saved.${above}`,
          reason: `recall the scene "${args.name}"`,
          run: () => presets.applyScene(args.name, file),
        };
      }),
  );

  server.registerTool(
    'apply_channel_preset',
    {
      title: 'Apply a channel preset',
      description:
        'Apply a saved channel preset to a channel of the same type, wholly or only the named sections ' +
        `(such as "EQ", "Dyn", "Gate", "Main"). ${BYPASS_NOTE}`,
      inputSchema: z.object({
        name: NAME,
        ...CHANNEL,
        sections: z.array(z.string().min(1)).optional().describe('Sections to apply, as Mixing Station names them. All when left out.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      confirmed(ctx, async () => {
        const channel = await channelOf(args);
        const { file, dest } = await presets.channelPreset(args.name, channel);
        const scope = await presets.scope(args.sections);
        const sections = args.sections?.length ? args.sections.join(', ') : 'all sections';
        return {
          subject: ['preset', args.name, file.savedAt, dest, scope],
          message: `Apply the channel preset "${args.name}" to ${channel.label} (${sections})? The server's limits do not apply to it.`,
          reason: `apply the preset "${args.name}" to ${channel.label}`,
          run: async () => ({ applied: args.name, channel: channel.label, sections, recall: await presets.applyChannelPreset(args.name, file, dest, scope) }),
        };
      }),
  );
}
