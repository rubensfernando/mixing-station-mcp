import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Write switch and limits. The defaults are reasonable starting points, not researched values. */
export interface WriteConfig {
  /** Write tools are registered only when true. */
  enabled: boolean;
  /** Hard ceiling for fader and send levels, in dB. */
  maxLevelDb: number;
  /** Largest level increase applied without a person's approval, in dB. */
  maxStepDb: number;
  /** Raising a level up to this, in dB, never needs approval. */
  bringUpDb: number;
  /** Fade applied to level changes, in milliseconds. */
  fadeMs: number;
  /** Hard ceiling for parametric EQ band gain, in dB. */
  maxEqBoostDb: number;
}

export interface Config {
  host: string;
  port: number;
  timeoutMs: number;
  write: WriteConfig;
  /** Folder for saved scenes and channel presets. */
  presetsDir: string;
}

export const DEFAULT_CONFIG: Config = {
  host: '127.0.0.1',
  port: 8080,
  timeoutMs: 5000,
  write: { enabled: false, maxLevelDb: 0, maxStepDb: 6, bringUpDb: -20, fadeMs: 200, maxEqBoostDb: 6 },
  presetsDir: join(homedir(), '.mixing-station-mcp', 'presets'),
};

function readInteger(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

function readNumber(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}, got "${raw}".`);
  }
  return value;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} must be "true" or "false", got "${env[name]}".`);
}

function readFolder(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!isAbsolute(raw)) throw new Error(`${name} must be an absolute path, got "${raw}".`);
  return raw;
}

/** Reads the server configuration from environment variables. Throws on invalid values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.MIXING_STATION_HOST?.trim() || DEFAULT_CONFIG.host,
    port: readInteger(env, 'MIXING_STATION_PORT', DEFAULT_CONFIG.port, 1, 65535),
    timeoutMs: readInteger(env, 'MIXING_STATION_TIMEOUT_MS', DEFAULT_CONFIG.timeoutMs, 100, 60000),
    write: {
      enabled: readBoolean(env, 'MIXING_STATION_ENABLE_WRITE', DEFAULT_CONFIG.write.enabled),
      maxLevelDb: readNumber(env, 'MIXING_STATION_MAX_LEVEL_DB', DEFAULT_CONFIG.write.maxLevelDb, -90, 10),
      maxStepDb: readNumber(env, 'MIXING_STATION_MAX_STEP_DB', DEFAULT_CONFIG.write.maxStepDb, 0, 40),
      bringUpDb: readNumber(env, 'MIXING_STATION_BRING_UP_DB', DEFAULT_CONFIG.write.bringUpDb, -90, 0),
      fadeMs: readNumber(env, 'MIXING_STATION_FADE_MS', DEFAULT_CONFIG.write.fadeMs, 0, 10000),
      maxEqBoostDb: readNumber(env, 'MIXING_STATION_MAX_EQ_BOOST_DB', DEFAULT_CONFIG.write.maxEqBoostDb, 0, 20),
    },
    presetsDir: readFolder(env, 'MIXING_STATION_PRESETS_DIR', DEFAULT_CONFIG.presetsDir),
  };
}
