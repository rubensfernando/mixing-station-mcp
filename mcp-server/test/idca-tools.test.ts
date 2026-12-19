import { afterEach, describe, expect, it } from 'vitest';
import { type FakeMixingStation, startFakeMixingStation } from './support/fake-mixing-station.js';
import { connectHarness, type Harness, type HarnessOptions } from './support/harness.js';
import { qu24State } from './support/qu24.js';

/**
 * IDCAs as Mixing Station 3.2.4 handled them with an offline Qu-24 (#8). The fake moves every member by
 * the IDCA's change, as the app did. In the Qu-24 fixture, Inputs 1 to 4 sit at -0.08, -10, -0.08, and
 * -90 dB unless a test sets them.
 */
let fake: FakeMixingStation;
const open: Harness[] = [];

async function client(options: HarnessOptions = {}): Promise<Harness> {
  const harness = await connectHarness(fake.port, options);
  open.push(harness);
  return harness;
}

const writer = (options: HarnessOptions = {}) => client({ elicitation: 'accept', ...options, write: { enabled: true, ...options.write } });

afterEach(async () => {
  for (const harness of open.splice(0)) await harness.close();
  await fake.close();
});

/** Inputs 1 to 4 at known levels, unmuted. */
async function startWithInputs(levels = [-20, -10, -30, -25]): Promise<void> {
  fake = await startFakeMixingStation(qu24State());
  levels.forEach((level, i) => {
    fake.setValue(`ch.${i}.mix.lvl`, level);
    fake.setValue(`ch.${i}.mix.on`, true);
  });
}

const level = (index: number) => fake.state.values[`ch.${index}.mix.lvl`];

describe('create_idca', () => {
  it('creates an IDCA with Inputs 1 to 4 and reports it by its real index', async () => {
    await startWithInputs();
    const result = await (await writer()).call('create_idca', { members: ['Input 1', 'Input 2', 2, 'Input 4'] });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.method === 'POST' && r.url === '/app/idcas')!.body).toEqual({
      members: [0, 1, 2, 3].map((offset) => ({ type: 0, offset })),
    });
    // The app answers index 1 for the first IDCA; the list says 0.
    expect(result.data).toMatchObject({ created: { index: 0, number: 1 }, idcas: [{ index: 0, number: 1, name: 'IDCA' }] });
  });

  it('names members by label and name, with their data index', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 3', 'Mix 1', 'St Mix 1'] });
    const list = await mcp.call('list_idcas');
    expect((list.data!.idcas as { members: unknown[] }[])[0]!.members).toEqual([
      { index: 2, label: 'Input 3', name: 'Vox' },
      { index: 31, label: 'Mix 1', name: null },
      { index: 35, label: 'St Mix 1', name: null },
    ]);
    expect(fake.appRequests.find((r) => r.method === 'POST' && r.url === '/app/idcas')!.body).toEqual({
      members: [{ type: 0, offset: 2 }, { type: 4, offset: 0 }, { type: 4, offset: 4 }],
    });
  });

  it('gives the IDCA a name when asked', async () => {
    await startWithInputs();
    const result = await (await writer()).call('create_idca', { members: ['Input 1'], name: 'Drums' });
    expect(result.data).toMatchObject({ idcas: [{ index: 0, name: 'Drums' }] });
  });

  it('refuses a member that does not exist before asking the app, which would leave an empty IDCA', async () => {
    await startWithInputs();
    const result = await (await writer()).call('create_idca', { members: ['Input 1', 'Input 99'] });
    expect(result.isError).toBe(true);
    expect(fake.appRequests.filter((r) => r.method === 'POST')).toEqual([]);
  });
});

describe('list_idcas', () => {
  it('lists nothing when there are no IDCAs', async () => {
    await startWithInputs();
    expect((await (await client()).call('list_idcas')).data).toEqual({ idcas: [] });
  });

  it('reports level and mute', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    expect((await mcp.call('list_idcas')).data).toMatchObject({ idcas: [{ levelDb: -21.25, muted: false }] });
  });
});

describe('set_idca_mix', () => {
  it('moves every member by the change, checked against the members', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    const result = await mcp.call('set_idca_mix', { idca: 0, levelChangeDb: 5 });
    expect(result.isError, result.text).toBe(false);
    expect([0, 1, 2, 3].map(level)).toEqual([-15, -5, -25, -20]);
    expect(mcp.approvalRequests).toEqual([]);
  });

  it('refuses a change that would take a member above the ceiling, approved or not', async () => {
    await startWithInputs([-20, -3, -30, -25]);
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    const result = await mcp.call('set_idca_mix', { idca: 0, levelChangeDb: 5 });
    expect(result.text).toBe(
      'Moving "idca.0.mix.lvl" by 5 dB would take Input 2 to 2 dB, above the 0 dB ceiling for levels (MIXING_STATION_MAX_LEVEL_DB), so it was not changed.',
    );
    expect([0, 1, 2, 3].map(level)).toEqual([-20, -3, -30, -25]);
  });

  it('keeps the ceiling for set_parameter on the IDCA level too', async () => {
    await startWithInputs([-20, -3, -30, -25]);
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    const result = await mcp.call('set_parameter', { path: 'idca.0.mix.lvl', value: -15 });
    expect(result.text).toMatch(/would take Input 2 to 1\.5 dB, above the 0 dB ceiling/);
  });

  it('asks before a member comes up more than the step allows', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    await mcp.call('set_idca_mix', { idca: 0, levelChangeDb: 8 });
    expect(mcp.approvalRequests).toEqual([
      'Approve this change to the mixing console?\n- raises Input 1 from -20 to -12 dB through "idca.0.mix.lvl", more than 6 dB above the current level',
    ]);
  });

  it('asks before lowering an IDCA, which lowers every member', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    await mcp.call('set_idca_mix', { idca: 0, levelChangeDb: -3 });
    expect(mcp.approvalRequests).toEqual([
      'Approve this change to the mixing console?\n- lowers every member of "idca.0.mix.lvl" by 3 dB: Input 1, Input 2, Input 3, Input 4',
    ]);
    expect([0, 1, 2, 3].map(level)).toEqual([-23, -13, -33, -28]);
  });

  it('asks before muting an IDCA, which mutes every member', async () => {
    await startWithInputs();
    const mcp = await writer({ elicitation: 'decline' });
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2'] });
    const result = await mcp.call('set_idca_mix', { idca: 0, muted: true });
    expect(result.text).toMatch(/^Not changed: the person did not approve the change \(mutes every member of "idca\.0\.mix\.on": Input 1, Input 2\)/);
    expect([0, 1].map((i) => fake.state.values[`ch.${i}.mix.on`])).toEqual([true, true]);
  });

  it('asks again when a member changes while the question is open', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2', 'Input 3', 'Input 4'] });
    mcp.beforeNextAnswer(() => fake.setValue('ch.0.mix.lvl', -21));
    await mcp.call('set_idca_mix', { idca: 0, levelChangeDb: 8 });
    expect(mcp.approvalRequests).toHaveLength(2);
    expect(mcp.approvalRequests[1]).toContain('raises Input 1 from -21 to -13 dB');
  });

  it('refuses set_parameter on the member list, which would skip resolving the members', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1'] });
    expect((await mcp.call('set_parameter', { path: 'idca.0.idca.members', value: '0,46' })).text).toBe(
      '"idca.0.idca.members" lists an IDCA\'s members; change them with set_idca_members.',
    );
  });

  it('addresses an IDCA by name, refusing an ambiguous one', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1'] });
    await mcp.call('create_idca', { members: ['Input 2'] });
    expect((await mcp.call('set_idca_mix', { idca: 'IDCA', levelChangeDb: 1 })).text).toBe(
      'More than one IDCA is called "IDCA": IDCA 1, IDCA 2. Give its index instead.',
    );
    expect((await mcp.call('set_idca_mix', { idca: 1, levelChangeDb: 1 })).isError).toBe(false);
    expect(level(1)).toBe(-9);
  });
});

describe('set_idca_members', () => {
  it('replaces the members', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2'] });
    const result = await mcp.call('set_idca_members', { idca: 0, members: ['Input 5', 'Input 6'] });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.url === '/app/idcas/0')!.body).toEqual({ members: [{ type: 0, offset: 4 }, { type: 0, offset: 5 }] });
    expect((result.data!.idcas as { members: { label: string }[] }[])[0]!.members.map((m) => m.label)).toEqual(['Input 5', 'Input 6']);
  });
});

describe('set_idca_members (muted IDCA)', () => {
  it('adds a channel to a muted IDCA without asking, since the app leaves the new member unmuted', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1'] });
    await mcp.call('set_idca_mix', { idca: 0, muted: true });
    const asked = mcp.approvalRequests.length;
    const result = await mcp.call('set_idca_members', { idca: 0, members: ['Input 1', 'Input 2'] });
    expect(result.isError, result.text).toBe(false);
    expect(mcp.approvalRequests).toHaveLength(asked);
    expect(fake.state.values['ch.1.mix.on']).toBe(true);
  });
});

describe('delete_idca', () => {
  it('deletes after confirmation and reports the shifted indices', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1'], name: 'Drums' });
    await mcp.call('create_idca', { members: ['Input 2'], name: 'Vocals' });
    const result = await mcp.call('delete_idca', { idca: 'Drums' });
    expect(result.isError, result.text).toBe(false);
    expect(result.data).toMatchObject({ deleted: 'Drums', idcas: [{ index: 0, number: 1, name: 'Vocals' }] });
    expect(mcp.approvalRequests).toEqual(['Delete the IDCA "Drums" (IDCA 1, members: Input 1)? The IDCAs after it move up one place.']);
  });

  it('warns that the members of a muted IDCA stay muted after it is deleted', async () => {
    await startWithInputs();
    const mcp = await writer();
    await mcp.call('create_idca', { members: ['Input 1', 'Input 2'], name: 'Band' });
    await mcp.call('set_idca_mix', { idca: 0, muted: true });
    await mcp.call('delete_idca', { idca: 0 });
    expect(mcp.approvalRequests.at(-1)).toBe(
      'Delete the IDCA "Band" (IDCA 1, members: Input 1, Input 2)? The IDCAs after it move up one place. It is muted: its members stay muted.',
    );
    expect([0, 1].map((i) => fake.state.values[`ch.${i}.mix.on`])).toEqual([false, false]);
  });

  it('is refused without confirmation', async () => {
    await startWithInputs();
    const mcp = await writer({ elicitation: 'decline' });
    await mcp.call('create_idca', { members: ['Input 1'] });
    expect((await mcp.call('delete_idca', { idca: 0 })).text).toMatch(/^Not changed/);
    expect(fake.appRequests.filter((r) => r.url.endsWith('/delete'))).toEqual([]);
  });
});

describe('reorder_idcas', () => {
  it('puts the IDCAs in the given order and reports the new indices', async () => {
    await startWithInputs();
    const mcp = await writer();
    for (const name of ['A', 'B', 'C']) await mcp.call('create_idca', { members: ['Input 1'], name });
    const result = await mcp.call('reorder_idcas', { order: ['C', 'A', 'B'] });
    expect(result.isError, result.text).toBe(false);
    expect(fake.appRequests.find((r) => r.url === '/app/idcas/rearrange')!.body).toEqual({ newIndices: [2, 0, 1] });
    expect((result.data!.idcas as { name: string }[]).map((i) => i.name)).toEqual(['C', 'A', 'B']);
  });

  it('refuses an order that leaves an IDCA out', async () => {
    await startWithInputs();
    const mcp = await writer();
    for (const name of ['A', 'B']) await mcp.call('create_idca', { members: ['Input 1'], name });
    expect((await mcp.call('reorder_idcas', { order: ['B'] })).text).toBe('Give every IDCA once, in the new order: there are 2.');
  });
});

it('registers only list_idcas while writes are disabled', async () => {
  await startWithInputs();
  const names = await (await client()).listToolNames();
  expect(names).toContain('list_idcas');
  for (const tool of ['create_idca', 'delete_idca', 'reorder_idcas', 'set_idca_members', 'set_idca_mix']) expect(names).not.toContain(tool);
});
