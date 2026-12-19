import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('uses the local Mixing Station defaults when nothing is set', () => {
    expect(loadConfig({})).toEqual({
      host: '127.0.0.1',
      port: 8080,
      timeoutMs: 5000,
      write: { enabled: false, maxLevelDb: 0, maxStepDb: 6, bringUpDb: -20, fadeMs: 200, maxEqBoostDb: 6 },
    });
  });

  it('reads host, port, and timeout from the environment', () => {
    expect(
      loadConfig({ MIXING_STATION_HOST: 'studio-pc', MIXING_STATION_PORT: '9090', MIXING_STATION_TIMEOUT_MS: '1500' }),
    ).toMatchObject({ host: 'studio-pc', port: 9090, timeoutMs: 1500 });
  });

  it('treats blank values as unset', () => {
    expect(loadConfig({ MIXING_STATION_HOST: '  ', MIXING_STATION_PORT: '', MIXING_STATION_ENABLE_WRITE: ' ' })).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      timeoutMs: 5000,
      write: { enabled: false },
    });
  });

  it.each([['abc'], ['0'], ['70000'], ['80.5']])('rejects the port "%s" with a message naming the variable', (port) => {
    expect(() => loadConfig({ MIXING_STATION_PORT: port })).toThrow(/MIXING_STATION_PORT must be an integer between 1 and 65535/);
  });

  it('rejects a timeout below 100 ms', () => {
    expect(() => loadConfig({ MIXING_STATION_TIMEOUT_MS: '10' })).toThrow(/MIXING_STATION_TIMEOUT_MS/);
  });

  it('enables writes and reads the write limits from the environment', () => {
    expect(
      loadConfig({
        MIXING_STATION_ENABLE_WRITE: 'TRUE',
        MIXING_STATION_MAX_LEVEL_DB: '-3',
        MIXING_STATION_MAX_STEP_DB: '3.5',
        MIXING_STATION_BRING_UP_DB: '-30',
        MIXING_STATION_FADE_MS: '0',
        MIXING_STATION_MAX_EQ_BOOST_DB: '3',
      }).write,
    ).toEqual({ enabled: true, maxLevelDb: -3, maxStepDb: 3.5, bringUpDb: -30, fadeMs: 0, maxEqBoostDb: 3 });
  });

  it.each([['yes'], ['1'], ['on']])('rejects MIXING_STATION_ENABLE_WRITE="%s" instead of guessing', (value) => {
    expect(() => loadConfig({ MIXING_STATION_ENABLE_WRITE: value })).toThrow(
      /MIXING_STATION_ENABLE_WRITE must be "true" or "false"/,
    );
  });

  it.each([
    ['MIXING_STATION_MAX_LEVEL_DB', '11', /between -90 and 10/],
    ['MIXING_STATION_MAX_STEP_DB', '-1', /between 0 and 40/],
    ['MIXING_STATION_BRING_UP_DB', 'loud', /between -90 and 0/],
    ['MIXING_STATION_FADE_MS', '20000', /between 0 and 10000/],
    ['MIXING_STATION_MAX_EQ_BOOST_DB', '21', /between 0 and 20/],
  ])('rejects %s="%s"', (name, value, message) => {
    expect(() => loadConfig({ [name]: value })).toThrow(new RegExp(`${name} must be a number ${message.source}`));
  });

  it('reads the console login from the environment, keeping the password as given', () => {
    expect(loadConfig({ MIXING_STATION_CONSOLE_USER: ' admin ', MIXING_STATION_CONSOLE_PASSWORD: ' s3cret ' }).consoleLogin).toEqual({
      user: 'admin',
      password: ' s3cret ',
    });
  });

  it('allows a console password without a user', () => {
    expect(loadConfig({ MIXING_STATION_CONSOLE_PASSWORD: 'pin' }).consoleLogin).toEqual({ user: '', password: 'pin' });
  });

  it('has no console login when no password is set', () => {
    expect(loadConfig({ MIXING_STATION_CONSOLE_USER: 'admin' }).consoleLogin).toBeUndefined();
  });
});
