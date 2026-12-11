import type { CallToolResult } from '@modelcontextprotocol/server';
import { errorMessage } from '../errors.js';

export const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

/** Runs a tool body and turns its result or error into an MCP tool result. */
export async function toolResult(body: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const data = await body();
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
  } catch (error) {
    return { content: [{ type: 'text', text: errorMessage(error) }], isError: true };
  }
}
