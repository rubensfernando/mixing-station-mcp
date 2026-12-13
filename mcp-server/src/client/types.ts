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
  /** Kinds of bus this channel type can send to, in send order, with the most the console can have. */
  signalTargets?: { count: number; channelType: { type: number; stereo: boolean } }[];
}

/** One entry of `/console/mixTargets`: a bus of the current configuration. */
export interface MixTarget {
  id: number;
  name: string;
  isChannel?: boolean;
  /** Data index of the bus channel; negative for a bus that is not a channel, such as some FX sends. */
  channelIndex?: number;
  channelType?: { type: number; stereo: boolean };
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

/** A node of the parameter tree, as `/console/data/paths` returns it. */
export interface PathNode {
  /** Display name; often empty. */
  name: string;
  /** Names of the parameters directly under this node. */
  val?: string[];
  child?: Record<string, PathNode>;
}

/** A parameter definition, as `/console/data/definitions2/{path}` returns it inside `value`. */
export interface ParameterDefinition {
  type: string;
  title?: string;
  /** Unit with a leading space, such as " dB". Missing or empty on unitless parameters. */
  unit?: string;
  min?: number;
  max?: number;
  enums?: { id: number; name: string }[];
  constraints?: string[];
}

/** `definitions2` answers `{"value": ...}` for a parameter and `{"node": {}}` for a branch. */
export interface DefinitionResponse {
  value?: ParameterDefinition;
  node?: unknown;
}
