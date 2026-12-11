#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { loadConfig } from './config.js';
import { errorMessage } from './errors.js';
import { createMixingStationServer } from './server.js';

// stdout carries the MCP protocol: every log line goes to stderr.
const log = (message: string) => process.stderr.write(`[mixing-station-mcp] ${message}\n`);

async function main(): Promise<void> {
  const config = loadConfig();
  const { server, close } = createMixingStationServer(config);
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    close();
    process.exit(0);
  };
  await server.connect(transport);
  log(`ready; Mixing Station at http://${config.host}:${config.port}`);
}

main().catch((error: unknown) => {
  log(`failed to start: ${errorMessage(error)}`);
  process.exit(1);
});
