import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses the local Mixing Station defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({ host: '127.0.0.1', port: 8080, timeoutMs: 5000 });
  });

  it('reads host, port, and timeout from the environment', () => {
    expect(
      loadConfig({ MIXING_STATION_HOST: 'studio-pc', MIXING_STATION_PORT: '9090', MIXING_STATION_TIMEOUT_MS: '1500' }),
    ).toEqual({ host: 'studio-pc', port: 9090, timeoutMs: 1500 });
  });

  it('treats blank values as unset', () => {
    expect(loadConfig({ MIXING_STATION_HOST: '  ', MIXING_STATION_PORT: '' })).toEqual({
      host: '127.0.0.1',
      port: 8080,
      timeoutMs: 5000,
    });
  });

  it.each([['abc'], ['0'], ['70000'], ['80.5']])('rejects the port "%s" with a message naming the variable', (port) => {
    expect(() => loadConfig({ MIXING_STATION_PORT: port })).toThrow(/MIXING_STATION_PORT must be an integer between 1 and 65535/);
  });

  it('rejects a timeout below 100 ms', () => {
    expect(() => loadConfig({ MIXING_STATION_TIMEOUT_MS: '10' })).toThrow(/MIXING_STATION_TIMEOUT_MS/);
  });
});
