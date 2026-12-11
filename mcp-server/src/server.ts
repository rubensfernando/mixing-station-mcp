import { McpServer } from '@modelcontextprotocol/server';
import { MixingStationHttp } from './client/http.js';
import { MixingStationSocket } from './client/socket.js';
import type { Config } from './config.js';
import { ConsoleReader } from './console.js';
import { registerReadTools } from './tools/read.js';

export const SERVER_NAME = 'mixing-station';
export const SERVER_VERSION = '0.1.0';

export interface MixingStationServer {
  server: McpServer;
  close(): void;
}

export function createMixingStationServer(config: Config): MixingStationServer {
  const http = new MixingStationHttp(config);
  const socket = new MixingStationSocket(config);
  const reader = new ConsoleReader(http, socket);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Controls a mixing console through Mixing Station Desktop. Start with get_status. ' +
        'Channel "index" values are 0-based data indices; "label" and "number" are what people see on the console.',
    },
  );
  registerReadTools(server, reader);

  return { server, close: () => socket.close() };
}
