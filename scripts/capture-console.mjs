#!/usr/bin/env node
// Captures a test fixture from the console Mixing Station has open: app state, current mixer, console
// information, the parameter tree, the definitions of every channel 1 parameter, and the values the
// tests read. Writes JSON to stdout.
//
// Usage: node scripts/capture-console.mjs [--prepare] [baseUrl] > mcp-server/test/fixtures/<model>-offline.json
//
// --prepare first sets distinct values on channels 1 to 3, so the tests can tell channels apart. It
// writes to the console, so it refuses unless Mixing Station is in offline mode.

const args = process.argv.slice(2);
const prepare = args.includes('--prepare');
const base = args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:8080';
const encode = (path) => path.split('.').map(encodeURIComponent).join('.');

async function get(path) {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status}`);
  return response.json();
}

async function value(path) {
  const response = await fetch(`${base}/console/data/get/${encode(path)}/val`);
  return response.ok ? (await response.json()).value : undefined;
}

/** Every parameter path below a node of the tree. */
function leaves(node, prefix) {
  const result = (node.val ?? []).map((name) => `${prefix}.${name}`);
  for (const [segment, child] of Object.entries(node.child ?? {})) result.push(...leaves(child, `${prefix}.${segment}`));
  return result;
}

const mixer = await get('/app/mixers/current');
const paths = await get('/console/data/paths');
const channels = paths.child.ch.child;
const filterPaths = (index) => leaves(channels[index]?.child?.preamp?.child?.filter ?? {}, `ch.${index}.preamp.filter`);

if (prepare) {
  if ('ipAddress' in mixer) throw new Error('A real mixer is connected. --prepare writes only in offline mode.');
  const set = async (path, v) => {
    const response = await fetch(`${base}/console/data/set/${encode(path)}/val`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: v }),
    });
    if (!response.ok) throw new Error(`set ${path}: HTTP ${response.status}`);
  };
  const plan = [
    ['Kick', -5, true, -20],
    ['Snare', -12.5, false, 0],
    ['Vox', 0, true, 20],
  ];
  for (const [index, [name, level, on, pan]] of plan.entries()) {
    await set(`ch.${index}.cfg.name`, name);
    await set(`ch.${index}.mix.lvl`, level);
    await set(`ch.${index}.mix.on`, on);
    await set(`ch.${index}.mix.pan`, pan);
  }
  // Input 1's first filter: switched on where the console has a switch, at 100 Hz.
  for (const path of filterPaths(0)) {
    if (path === 'ch.0.preamp.filter.0.on') await set(path, true);
    if (path === 'ch.0.preamp.filter.0.freq') await set(path, 100);
  }
}

const definitions = {};
for (const path of leaves(channels['0'], 'ch.0')) {
  definitions[path] = (await get(`/console/data/definitions2/${encode(path)}`)).value;
}

// The answer of /console/data/paths/{path} on a parameter, rather than on a branch.
const leafNames = { 'ch.0.mix.lvl': (await get('/console/data/paths/ch.0.mix.lvl')).name };

const values = {};
for (const index of Object.keys(channels)) {
  for (const path of [
    ...['cfg.name', 'mix.lvl', 'mix.on', 'mix.pan'].map((p) => `ch.${index}.${p}`),
    ...filterPaths(index),
  ]) {
    const v = await value(path);
    if (v !== undefined) values[path] = v;
  }
}

const fixture = {
  appState: await get('/app/state'),
  mixer,
  consoleInformation: await get('/console/information'),
  values,
  paths,
  definitions,
  leafNames,
};
process.stdout.write(`${JSON.stringify(fixture)}\n`);
