export interface Config {
  host: string;
  port: number;
  timeoutMs: number;
}

export const DEFAULT_CONFIG: Config = {
  host: '127.0.0.1',
  port: 8080,
  timeoutMs: 5000,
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

/** Reads the server configuration from environment variables. Throws on invalid values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.MIXING_STATION_HOST?.trim() || DEFAULT_CONFIG.host,
    port: readInteger(env, 'MIXING_STATION_PORT', DEFAULT_CONFIG.port, 1, 65535),
    timeoutMs: readInteger(env, 'MIXING_STATION_TIMEOUT_MS', DEFAULT_CONFIG.timeoutMs, 100, 60000),
  };
}
