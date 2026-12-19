import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { ConsoleReader } from '../console.js';
import { MixingStationError } from '../errors.js';
import type { Idcas } from '../idcas.js';
import type { ConsoleWriter, PreparedWrite } from '../writes.js';
import { READ_ONLY, toolResult } from './result.js';
import { applyWithApproval, approval, DESTRUCTIVE, failure, prepared, SAFETY_NOTE } from './write.js';

const CHANGES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const IDCA = z.union([z.number().int().min(0), z.string().min(1)]).describe('The IDCA: its 0-based index from list_idcas, or its name.');
const MEMBERS = z
  .array(z.union([z.number().int().min(0), z.string().min(1)]))
  .min(1)
  .describe('Channels: 0-based data indices from list_channels, or labels or names such as "Input 1" or "Kick".');

const IDCA_NOTE =
  "IDCAs are Mixing Station's own DCA groups. Moving an IDCA moves every member by the same amount, and muting it " +
  'mutes every member. ';

export function registerIdcaTools(server: McpServer, reader: ConsoleReader, idcas: Idcas, writer?: ConsoleWriter): void {
  const listed = async () => ({ idcas: await idcas.list() });

  server.registerTool(
    'list_idcas',
    {
      title: 'List IDCAs',
      description: `${IDCA_NOTE}List them with their index, name, members, level, and mute.`,
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    () => toolResult(listed),
  );

  if (!writer) return;

  server.registerTool(
    'create_idca',
    {
      title: 'Create an IDCA',
      description: `${IDCA_NOTE}Create one with the given members, optionally named. Answers every IDCA with its index.`,
      inputSchema: z.object({ members: MEMBERS, name: z.string().min(1).optional().describe('Name shown in Mixing Station.') }),
      annotations: CHANGES,
    },
    (args) =>
      toolResult(async () => {
        const created = await idcas.create(args.members);
        if (args.name !== undefined) await writer.apply(await writer.prepare(`idca.${created.index}.cfg.name`, args.name));
        return { created: { index: created.index, number: created.number }, ...(await listed()) };
      }),
  );

  server.registerTool(
    'set_idca_members',
    {
      title: 'Set IDCA members',
      description: `${IDCA_NOTE}Replace an IDCA's members. For a muted IDCA, a person must approve it.`,
      inputSchema: z.object({ idca: IDCA, members: MEMBERS }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) => {
      let idca;
      let labels;
      try {
        idca = await idcas.find(args.idca);
        labels = await idcas.labels(args.members);
      } catch (error) {
        if (error instanceof MixingStationError) return failure(error.message);
        throw error;
      }
      // What a muted IDCA does to channels added to it is not known yet (#8), so a person decides.
      if (idca.muted) {
        const asked = approval(
          server,
          ctx,
          ['idca-members', idca.index, idca.members, labels],
          `Change the members of the muted IDCA "${idca.name}" (IDCA ${idca.number}) to ${labels.join(', ')}? New members may be muted with it.`,
          `change the members of the muted IDCA "${idca.name}"`,
        );
        if (asked) return asked;
      }
      const target = idca;
      return toolResult(async () => {
        await idcas.setMembers(target, args.members);
        return listed();
      });
    },
  );

  server.registerTool(
    'set_idca_mix',
    {
      title: 'Set IDCA level or mute',
      description:
        `${IDCA_NOTE}Change an IDCA's level, absolutely or relatively, or mute it. The level ceiling and the step rules apply ` +
        `to every member's resulting level; muting or lowering an IDCA asks for approval. ${SAFETY_NOTE}`,
      inputSchema: z.object({
        idca: IDCA,
        levelDb: z.number().optional().describe('New IDCA level in dB.'),
        levelChangeDb: z.number().optional().describe('Change to the IDCA level in dB, such as -3 or 2.'),
        muted: z.boolean().optional().describe('true mutes every member through the IDCA.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) => {
      const plans = await prepared(async () => {
        if (args.levelDb !== undefined && args.levelChangeDb !== undefined) throw new MixingStationError('Give "levelDb" or "levelChangeDb", not both.');
        const idca = await idcas.find(args.idca);
        const at = (leaf: string) => `idca.${idca.index}.mix.${leaf}`;
        const result: PreparedWrite[] = [];
        if (args.levelDb !== undefined) result.push(await writer.prepare(at('lvl'), args.levelDb));
        if (args.levelChangeDb !== undefined) result.push(await writer.prepare(at('lvl'), Number(await writer.current(at('lvl'))) + args.levelChangeDb));
        if (args.muted !== undefined) result.push(await writer.prepare(at('on'), !args.muted));
        if (result.length === 0) throw new MixingStationError('Nothing to change: give levelDb, levelChangeDb, or muted.');
        return result;
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );

  server.registerTool(
    'delete_idca',
    {
      title: 'Delete an IDCA',
      description: `${IDCA_NOTE}Delete an IDCA; the IDCAs after it move up one place. A person must approve it each time.`,
      inputSchema: z.object({ idca: IDCA }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) => {
      let idca;
      try {
        idca = await idcas.find(args.idca);
      } catch (error) {
        if (error instanceof MixingStationError) return failure(error.message);
        throw error;
      }
      const members = idca.members.map((m) => m.label).join(', ') || 'none';
      const asked = approval(
        server,
        ctx,
        ['delete-idca', idca.index, idca.name, idca.members],
        `Delete the IDCA "${idca.name}" (IDCA ${idca.number}, members: ${members})? The IDCAs after it move up one place.`,
        `delete the IDCA "${idca.name}"`,
      );
      if (asked) return asked;
      return toolResult(async () => {
        await idcas.delete(idca);
        return { deleted: idca.name, ...(await listed()) };
      });
    },
  );

  server.registerTool(
    'reorder_idcas',
    {
      title: 'Reorder IDCAs',
      description: `${IDCA_NOTE}Put every IDCA in a new order, given by index or name. Answers the new indices.`,
      inputSchema: z.object({ order: z.array(IDCA).min(1).describe('Every IDCA once, in the new order.') }),
      annotations: CHANGES,
    },
    (args) =>
      toolResult(async () => {
        await idcas.reorder(args.order);
        return listed();
      }),
  );
}
