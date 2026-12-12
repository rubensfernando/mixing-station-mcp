import { readFileSync } from 'node:fs';
import type { FakeState } from './fake-mixing-station.js';

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as T;
}

/**
 * Mixing Station 3.2.4 with an offline Allen & Heath Qu-24. qu24-offline.json is described in
 * qu24.test.ts; qu24-parameters.json came from an earlier Qu-24-only capture script, with every
 * parameter at its offline default (high-pass filters off at 20).
 */
export function qu24State(): FakeState {
  const offline = fixture<FakeState>('qu24-offline.json');
  const parameters = fixture<Required<Pick<FakeState, 'paths' | 'definitions' | 'leafNames' | 'values'>>>('qu24-parameters.json');
  return { ...offline, ...parameters, values: { ...offline.values, ...parameters.values } };
}
