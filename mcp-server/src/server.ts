import { McpServer } from '@modelcontextprotocol/server';
import { MixingStationHttp } from './client/http.js';
import { MixingStationSocket } from './client/socket.js';
import type { Config } from './config.js';
import { ConsoleReader } from './console.js';
import { ParameterExplorer } from './parameters.js';
import { registerGraphicEqTools } from './tools/graphic-eq.js';
import { registerMeterTools } from './tools/meters.js';
import { registerSendTools } from './tools/sends.js';
import { registerConnectionTools } from './tools/connection.js';
import { MixerConnection } from './connection.js';
import { ChannelSends } from './sends.js';
import { GraphicEq } from './graphic-eq.js';
import { registerParameterTools } from './tools/parameters.js';
import { Meters } from './meters.js';
import { registerReadTools } from './tools/read.js';
import { registerProcessingTools } from './tools/processing.js';
import { registerWriteTools } from './tools/write.js';
import { ChannelProcessing } from './processing.js';
import { ConsoleWriter } from './writes.js';

export const SERVER_NAME = 'mixing-station';
export const SERVER_VERSION = '0.1.0';

export interface MixingStationServer {
  server: McpServer;
  close(): void;
}

export interface ServerOptions {
  /** How often to ping Mixing Station so it does not close the WebSocket as idle. */
  keepAliveMs?: number | undefined;
  /** How long connection tools follow the app state before reporting where it stands. */
  settleTimeoutMs?: number | undefined;
}

export function createMixingStationServer(config: Config, options: ServerOptions = {}): MixingStationServer {
  const http = new MixingStationHttp(config);
  const socket = new MixingStationSocket(config, options.keepAliveMs);
  const reader = new ConsoleReader(http, socket);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Controls a mixing console through Mixing Station Desktop. Start with get_status. ' +
        'Channel "index" values are 0-based data indices; "label" and "number" are what people see on the console. ' +
        'For parameters beyond the basic mix (EQ, dynamics, filters, routing), find paths with browse_parameters, ' +
        'check type and range with describe_parameter, then use read_parameters or watch_parameters.',
    },
  );
  registerReadTools(server, reader);
  const explorer = new ParameterExplorer(http, reader, socket);
  registerParameterTools(server, reader, explorer);
  registerMeterTools(server, reader, new Meters(http, reader, socket));
  // Write tools exist only when writes are enabled, so a read-only client never sees them.
  const writer = config.write.enabled ? new ConsoleWriter(http, reader, explorer, config.write) : undefined;
  if (writer) registerWriteTools(server, reader, writer);
  registerProcessingTools(server, reader, new ChannelProcessing(http, explorer), writer);
  registerGraphicEqTools(server, reader, new GraphicEq(http), writer);
  registerSendTools(server, reader, new ChannelSends(http, reader), writer);
  registerConnectionTools(
    server,
    reader,
    new MixerConnection(http, reader, options.settleTimeoutMs ?? 30_000, config.consoleLogin),
    config.write.enabled,
  );

  return { server, close: () => socket.close() };
}
