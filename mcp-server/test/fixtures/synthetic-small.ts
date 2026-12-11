import type { FakeState } from '../support/fake-mixing-station.js';

/**
 * Hand-built edge cases on top of the captured shapes in qu24-offline.json: a name shared by two
 * channels, a channel without a name, and channel types without pan.
 *
 * Layout: Input 1-4 (indices 0-3), Aux 1-2 stereo (4-5), Main 1 stereo (6).
 */
export const syntheticSmall: FakeState = {
  appState: { topState: 'connected', state: 'connected' },
  mixer: {
    consoleId: 1,
    manufacturer: 'Acme',
    name: 'Test Series',
    currentModel: 'TS-7',
    currentModelId: 0,
    firmwareVersion: '1.0',
    ipAddress: 'offline',
  },
  consoleInformation: {
    totalChannels: 7,
    channelTypes: [
      { name: 'Input', shortName: 'In', offset: 0, count: 4, stereo: false, type: 0 },
      { name: 'Aux', shortName: 'Aux', offset: 4, count: 2, stereo: true, type: 1 },
      { name: 'Main', shortName: 'M', offset: 6, count: 1, stereo: true, type: 2 },
    ],
    rtaFrequencies: [100, 1000, 10000],
    dbfsOffset: 0,
  },
  values: {
    'ch.0.cfg.name': 'Kick',
    'ch.1.cfg.name': 'Snare',
    'ch.2.cfg.name': '',
    'ch.3.cfg.name': 'Vox',
    'ch.4.cfg.name': 'Vox',
    'ch.5.cfg.name': 'Monitors',
    'ch.6.cfg.name': 'LR',
    'ch.0.mix.lvl': -5,
    'ch.1.mix.lvl': -12.5,
    'ch.2.mix.lvl': 0,
    'ch.3.mix.lvl': -3,
    'ch.4.mix.lvl': -10,
    'ch.5.mix.lvl': -20,
    'ch.6.mix.lvl': 0,
    'ch.0.mix.on': true,
    'ch.1.mix.on': false,
    'ch.2.mix.on': true,
    'ch.3.mix.on': true,
    'ch.4.mix.on': true,
    'ch.5.mix.on': true,
    'ch.6.mix.on': true,
    'ch.0.mix.pan': 0,
    'ch.1.mix.pan': -30,
    'ch.2.mix.pan': 30,
    'ch.3.mix.pan': 0,
  },
};
