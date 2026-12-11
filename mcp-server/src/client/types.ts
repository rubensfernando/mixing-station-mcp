/** Shapes of the Mixing Station REST API, limited to the fields this server uses. */

export type TopState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | (string & {});

export interface AppState {
  topState: TopState;
  state: string;
  msg?: string | null;
  progress?: number | null;
}

export interface CurrentMixer {
  consoleId?: number;
  manufacturer?: string;
  name?: string;
  currentModel?: string;
  currentModelId?: number;
  firmwareVersion?: string;
  ipAddress?: string;
}

export interface ChannelType {
  name: string;
  shortName: string;
  offset: number;
  count: number;
  stereo: boolean;
  type: number;
}

export interface ConsoleInformation {
  totalChannels: number;
  channelTypes: ChannelType[];
  rtaFrequencies?: number[];
  dbfsOffset?: number;
}

export type ParameterValue = number | boolean | string | null;

export interface ValueResponse {
  format: string;
  value: ParameterValue;
}

/** Envelope used for every request and reply on the Mixing Station WebSocket. */
export interface SocketMessage {
  path: string;
  method: string;
  body: unknown;
  error?: string | null;
}
