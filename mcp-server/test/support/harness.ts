import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { type ConsoleLogin, DEFAULT_CONFIG, type WriteConfig } from '../../src/config.js';
import { createMixingStationServer } from '../../src/server.js';

/** How the test client answers an approval request. `unsupported`: the client declares no elicitation. */
export type ElicitationAnswer = 'accept' | 'accept-unchecked' | 'decline' | 'cancel' | 'unsupported';

export interface HarnessOptions {
  timeoutMs?: number;
  keepAliveMs?: number;
  /** Overrides of the write settings. Writes stay disabled unless `enabled` is set. */
  write?: Partial<WriteConfig>;
  elicitation?: ElicitationAnswer;
  /** How long connection tools wait for the app state to settle. */
  settleTimeoutMs?: number;
  consoleLogin?: ConsoleLogin;
}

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
  /** Messages of the approval requests the server sent, in order. */
  approvalRequests: string[];
  /** Changes how the client answers the next approval requests. */
  answerApprovals(answer: Exclude<ElicitationAnswer, 'unsupported'>): void;
  /** Runs before the client answers the next approval request, as if someone acted meanwhile. */
  beforeNextAnswer(action: () => void): void;
  /** Annotations of each tool, by name. */
  toolAnnotations(): Promise<Record<string, Record<string, unknown>>>;
  close(): Promise<void>;
}

/** Connects an in-memory MCP client to a server that talks to Mixing Station on the given port. */
export async function connectHarness(port: number, options: HarnessOptions = {}): Promise<Harness> {
  const { timeoutMs = 2000, keepAliveMs, write = {}, elicitation = 'unsupported', settleTimeoutMs, consoleLogin } = options;
  const { server, close } = createMixingStationServer(
    { host: '127.0.0.1', port, timeoutMs, write: { ...DEFAULT_CONFIG.write, ...write }, ...(consoleLogin ? { consoleLogin } : {}) },
    { keepAliveMs, settleTimeoutMs },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: 'test-client', version: '0.0.0' },
    { capabilities: elicitation === 'unsupported' ? {} : { elicitation: { form: {} } } },
  );
  const approvalRequests: string[] = [];
  let answer = elicitation;
  let pending: (() => void) | undefined;
  if (elicitation !== 'unsupported') {
    client.setRequestHandler('elicitation/create', async (request: { params: { message: string; requestedSchema?: { properties?: Record<string, unknown>; required?: string[] } } }) => {
      approvalRequests.push(request.params.message);
      const action = pending;
      pending = undefined;
      action?.();
      if (answer === 'decline' || answer === 'cancel') return { action: answer };
      // Like Claude Code's form: fields start at their default, and Accept is blocked while a
      // required field has none. 'accept-unchecked' unticks every boolean before accepting.
      const schema = request.params.requestedSchema ?? {};
      const properties = (schema.properties ?? {}) as Record<string, { default?: boolean | string | number }>;
      const unset = (schema.required ?? []).filter((field) => properties[field]?.default === undefined);
      if (unset.length > 0) throw new Error(`The form cannot be accepted: ${unset.join(', ')} is required and not set.`);
      const content = Object.fromEntries(
        Object.entries(properties).map(([field, property]) => [field, answer === 'accept-unchecked' ? false : property.default!]),
      );
      return { action: 'accept', content };
    });
  }
  await client.connect(clientTransport);

  return {
    approvalRequests,
    answerApprovals(next) {
      answer = next;
    },
    beforeNextAnswer(action) {
      pending = action;
    },
    async toolAnnotations() {
      return Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, (t.annotations ?? {}) as Record<string, unknown>]));
    },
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
