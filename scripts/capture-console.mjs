#!/usr/bin/env node
// Captures a test fixture from the console Mixing Station has open: app state, current mixer, console
// information, the parameter tree, the definitions and values of every channel 1 parameter, and the
// values the tests read on other channels, the graphic EQ of the first channel that has one, and one metering frame of every channel (type 1) and of
// the RTA (type 10). Writes JSON to stdout.
//
// Usage: node scripts/capture-console.mjs [--prepare] [baseUrl] > mcp-server/test/fixtures/<model>-offline.json
//
// --prepare first sets distinct values on channels 1 to 3, so the tests can tell channels apart, and
// on Input 1's EQ, gate, and compressor. It writes to the console, so it refuses unless Mixing
// Station is in offline mode.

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

// The first channel with a graphic EQ, if any.
const geqIndex = Object.keys(channels)
  .sort((a, b) => Number(a) - Number(b))
  .find((index) => channels[index]?.child?.geq);
const geqPaths = geqIndex === undefined ? [] : leaves(channels[geqIndex].child.geq, `ch.${geqIndex}.geq`);

if (prepare) {
  if ('ipAddress' in mixer) throw new Error('A real mixer is connected. --prepare writes only in offline mode.');
  const set = async (path, v, format = 'val') => {
    const response = await fetch(`${base}/console/data/set/${encode(path)}/${format}`, {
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
  // Input 1's processing, where the console has it: EQ band 2 at +3 dB, 2500 Hz, Q 2; gate on at
  // -40 dB; compressor on at -20 dB with a 4:1 ratio.
  const input1 = new Set(leaves(channels['0'], 'ch.0'));
  const processing = [
    ['ch.0.peq.on', true],
    ['ch.0.peq.bands.1.freq', 2500],
    ['ch.0.peq.bands.1.gain', 3],
    ['ch.0.peq.bands.1.q', 2],
    ['ch.0.gate.on', true],
    ['ch.0.gate.thr', -40],
    ['ch.0.dyn.on', true],
    ['ch.0.dyn.thr', -20],
  ];
  for (const [path, v] of processing) if (input1.has(path)) await set(path, v);
  // That graphic EQ's first band at -3 dB and its last at +2 dB, to check band labels in the UI.
  const levels = geqPaths.filter((path) => /\.levels\.\d+$/.test(path));
  if (levels.length > 0) {
    await set(levels.find((path) => path.endsWith('.levels.0')), -3);
    await set(levels.find((path) => path.endsWith(`.levels.${levels.length - 1}`)), 2);
  }
  if (input1.has('ch.0.dyn.ratio')) {
    const ratio = (await get('/console/data/definitions2/ch.0.dyn.ratio')).value;
    // An enum ratio's "val" is the ratio itself, not the enum id, so it is set by its position.
    const position = ratio.enums?.findIndex((e) => /^4(\.0)?(:1)?$/.test(e.name));
    if (ratio.enums) await set('ch.0.dyn.ratio', position / (ratio.enums.length - 1), 'norm');
    else await set('ch.0.dyn.ratio', 4);
  }
}

const definitions = {};
for (const path of [...leaves(channels['0'], 'ch.0'), ...geqPaths]) {
  definitions[path] = (await get(`/console/data/definitions2/${encode(path)}`)).value;
}

// The answer of /console/data/paths/{path} on a parameter, rather than on a branch.
const leafNames = { 'ch.0.mix.lvl': (await get('/console/data/paths/ch.0.mix.lvl')).name };

const values = {};
for (const path of [...leaves(channels['0'], 'ch.0'), ...geqPaths]) {
  const v = await value(path);
  if (v !== undefined) values[path] = v;
}
for (const index of Object.keys(channels)) {
  for (const path of [
    ...['cfg.name', 'mix.lvl', 'mix.on', 'mix.pan'].map((p) => `ch.${index}.${p}`),
    ...filterPaths(index),
  ]) {
    const v = await value(path);
    if (v !== undefined) values[path] = v;
  }
}

// One metering2 frame in JSON: type 1 for every channel, then the RTA. Keyed "<type>:<index>".
const meters = await new Promise((resolve, reject) => {
  const params = [...Object.keys(channels).map((index) => ({ type: 1, index: Number(index) })), { type: 10, index: 0 }];
  const socket = new WebSocket(base.replace(/^http/, 'ws'));
  const timeout = setTimeout(() => reject(new Error('No metering frame within 5 s.')), 5000);
  socket.onopen = () =>
    socket.send(JSON.stringify({ path: '/console/metering2/subscribe', method: 'POST', body: { id: 1, interval: 200, binary: false, params } }));
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.path !== '/console/metering2/1') return;
    clearTimeout(timeout);
    socket.send(JSON.stringify({ path: '/console/metering/unsubscribe', method: 'POST', body: { id: 1 } }));
    setTimeout(() => socket.close(), 200);
    resolve(Object.fromEntries(params.map((p, i) => [`${p.type}:${p.index}`, message.body.v[i]])));
  };
  socket.onerror = () => reject(new Error('WebSocket error while capturing meters.'));
});

const fixture = {
  appState: await get('/app/state'),
  mixer,
  consoleInformation: await get('/console/information'),
  mixTargets: await get('/console/mixTargets'),
  values,
  paths,
  definitions,
  leafNames,
  meters,
};
process.stdout.write(`${JSON.stringify(fixture)}\n`);
