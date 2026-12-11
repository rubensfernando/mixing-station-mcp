import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createMixingStationServer } from '../../src/server.js';

export interface ToolCall {
  isError: boolean;
  text: string;
  data: Record<string, unknown> | undefined;
}

export interface Harness {
  call(name: string, args?: Record<string, unknown>): Promise<ToolCall>;
  listToolNames(): Promise<string[]>;
  /** Description of each tool, by name. */
  toolDescriptions(): Promise<Record<string, string>>;
  close(): Promise<void>;
}

/** Connects an in-memory MCP client to a server that talks to Mixing Station on the given port. */
export async function connectHarness(port: number, timeoutMs = 2000, keepAliveMs?: number): Promise<Harness> {
  const { server, close } = createMixingStationServer({ host: '127.0.0.1', port, timeoutMs }, { keepAliveMs });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientTransport);

  return {
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as { type: string; text?: string }[];
      return {
        isError: result.isError === true,
        text: content.map((c) => c.text ?? '').join('\n'),
        data: result.structuredContent as Record<string, unknown> | undefined,
      };
    },
    async listToolNames() {
      return (await client.listTools()).tools.map((t) => t.name).sort();
    },
    async toolDescriptions() {
      return Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.description ?? '']));
    },
    async close() {
      await client.close();
      close();
    },
  };
}
