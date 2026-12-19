import { createHash } from 'node:crypto';
import { acceptedContent, type CallToolResult, type InputRequiredResult, inputRequired, type McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { ConsoleReader } from '../console.js';
import { resolveChannel } from '../console.js';
import { MixingStationError } from '../errors.js';
import type { ConsoleWriter, PreparedWrite } from '../writes.js';
import { toolResult } from './result.js';

export const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

// Starts ticked and is optional, so Accept alone approves; unticking it and accepting refuses.
const APPROVAL = z.object({ approve: z.boolean().default(true).describe('Untick to refuse the change.') });

export const SAFETY_NOTE =
  'Values are checked against the parameter definition, levels cannot exceed the configured ceiling, and level ' +
  'changes fade. Large increases and high-risk changes (phantom power, preamp gain, routing, muting or lowering the ' +
  'main output or a DCA) ask the person at the client to approve; they are refused when the person declines or the ' +
  'client cannot ask. The answer gives each previous value: set it again to undo.';

export type Context = { mcpReq: { inputResponses?: Record<string, unknown> } };

/**
 * Asks a person through MCP elicitation to approve an action. Returns null once they approved it, or the
 * tool result to send instead: the question, or a refusal. The key is a fingerprint of `subject`: if
 * anything in it changed between the question and the answer, the old answer does not match and the
 * person is asked again.
 */
export function approval(
  server: McpServer,
  ctx: Context,
  subject: unknown,
  message: string,
  reasons: string,
): CallToolResult | InputRequiredResult | null {
  const key = `approve-${createHash('sha256').update(JSON.stringify(subject)).digest('hex').slice(0, 16)}`;
  const answer = acceptedContent(ctx.mcpReq.inputResponses, key, APPROVAL);
  if (answer?.approve === true) return null;
  if (ctx.mcpReq.inputResponses?.[key] !== undefined) {
    return failure(`Not changed: the person did not approve the change (${reasons}).`);
  }
  if (!server.server.getClientCapabilities()?.elicitation) {
    return failure(
      `Not changed: this change needs a person's approval (${reasons}), and this MCP client cannot ask for it. ` +
        'Make the change in Mixing Station, or use a client that supports MCP elicitation.',
    );
  }
  return inputRequired({ inputRequests: { [key]: inputRequired.elicit({ message, requestedSchema: APPROVAL }) } });
}

/** Applies prepared writes, first asking a person when any of them needs approval. */
export async function applyWithApproval(
  server: McpServer,
  writer: ConsoleWriter,
  ctx: Context,
  plans: PreparedWrite[],
): Promise<CallToolResult | InputRequiredResult> {
  const needing = plans.filter((p) => p.approval);
  if (needing.length > 0) {
    const message =
      `Approve this change to the mixing console?\n` +
      needing.map((p) => `- ${p.channel ? `${p.channel}: ` : ''}${p.approval}`).join('\n');
    const asked = approval(
      server,
      ctx,
      // The reason names what the change reaches, such as an IDCA's members and their levels.
      needing.map((p) => [p.path, p.value, p.previous, p.approval]),
      message,
      needing.map((p) => p.approval).join('; '),
    );
    if (asked) return asked;
  }
  return toolResult(async () => {
    const changes = [];
    for (const plan of plans) changes.push(await writer.apply(plan));
    return { changes };
  });
}

export function failure(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

export async function prepared(body: () => Promise<PreparedWrite[]>): Promise<PreparedWrite[] | CallToolResult> {
  try {
    return await body();
  } catch (error) {
    if (error instanceof MixingStationError) return failure(error.message);
    throw error;
  }
}

export function registerWriteTools(server: McpServer, reader: ConsoleReader, writer: ConsoleWriter): void {
  server.registerTool(
    'set_parameter',
    {
      title: 'Set a console parameter',
      description:
        'Set one parameter by path, such as "ch.0.preamp.filter.0.freq". Use describe_parameter first for its type ' +
        'and range. Floats and integers take numbers in real units, booleans take true or false, enums take an id or ' +
        'a name, strings take text. "ch.<index>" is 0-based: "ch.0" is the first channel. A channel\'s "mix.on" is ' +
        `true when unmuted. Scene paths ("show.*") are refused. ${SAFETY_NOTE}`,
      inputSchema: z.object({
        path: z.string().min(1).describe('Parameter path from browse_parameters.'),
        value: z.union([z.number(), z.boolean(), z.string()]).describe('New value in real units.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async ({ path, value }, ctx) => {
      const plans = await prepared(async () => {
        await reader.requireConnected();
        return [await writer.prepare(path, value)];
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );

  server.registerTool(
    'set_channel_mix',
    {
      title: 'Set channel level, mute, or pan',
      description:
        'Change the fader level (dB), mute, or pan of one channel, absolutely or relative to the current value. ' +
        'Select the channel by "index" (0-based) or "name" (console name or label such as "Input 1"); an ambiguous ' +
        `name is refused. Pan uses the console's own scale; describe_parameter on "ch.<index>.mix.pan" gives it. ${SAFETY_NOTE}`,
      inputSchema: z.object({
        index: z.number().int().min(0).optional().describe('0-based data index from list_channels.'),
        name: z.string().min(1).optional().describe('Console name or label, such as "Kick" or "Input 1".'),
        levelDb: z.number().optional().describe('New fader level in dB.'),
        levelChangeDb: z.number().optional().describe('Change to the fader level in dB, such as -3 or 2.'),
        muted: z.boolean().optional().describe('true to mute, false to unmute.'),
        pan: z.number().optional().describe('New pan on the console scale, 0 at center.'),
        panChange: z.number().optional().describe('Change to the pan on the console scale.'),
      }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) => {
      const plans = await prepared(async () => {
        await reader.requireConnected();
        if (args.levelDb !== undefined && args.levelChangeDb !== undefined) throw new MixingStationError('Give "levelDb" or "levelChangeDb", not both.');
        if (args.pan !== undefined && args.panChange !== undefined) throw new MixingStationError('Give "pan" or "panChange", not both.');
        const channel = resolveChannel(await reader.channels(), args);
        const at = (parameter: string) => `ch.${channel.index}.${parameter}`;
        const wanted: [string, (current: unknown) => unknown][] = [];
        if (args.levelDb !== undefined) wanted.push([at('mix.lvl'), () => args.levelDb]);
        if (args.levelChangeDb !== undefined) wanted.push([at('mix.lvl'), (c) => (c as number) + args.levelChangeDb!]);
        if (args.muted !== undefined) wanted.push([at('mix.on'), () => !args.muted]);
        if (args.pan !== undefined) wanted.push([at('mix.pan'), () => args.pan]);
        if (args.panChange !== undefined) wanted.push([at('mix.pan'), (c) => (c as number) + args.panChange!]);
        if (wanted.length === 0) throw new MixingStationError('Nothing to change: give levelDb, levelChangeDb, muted, pan, or panChange.');
        const plans: PreparedWrite[] = [];
        for (const [path, compute] of wanted) {
          const value = compute(await writer.current(path).catch(noSuchParameter(channel.label, path)));
          plans.push(await writer.prepare(path, value));
        }
        return plans;
      });
      return Array.isArray(plans) ? applyWithApproval(server, writer, ctx, plans) : plans;
    },
  );
}

function noSuchParameter(label: string, path: string) {
  return (error: unknown): never => {
    if (error instanceof MixingStationError && /There is no parameter/.test(error.message)) {
      throw new MixingStationError(`${label} has no ${path.endsWith('pan') ? 'pan' : path.split('.').slice(2).join('.')}.`);
    }
    throw error;
  };
}
