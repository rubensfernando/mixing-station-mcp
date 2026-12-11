#!/usr/bin/env node
// Captures the parameter tree, the definitions of every Input 1 parameter, and a few values from a
// running Mixing Station, for mcp-server/test/fixtures/qu24-parameters.json. Read-only: only GET requests.
//
// Usage: node scripts/capture-qu24-parameters.mjs [baseUrl] > mcp-server/test/fixtures/qu24-parameters.json

const base = process.argv[2] ?? 'http://127.0.0.1:8080';

async function get(path) {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status}`);
  return response.json();
}

const encode = (path) => path.split('.').map(encodeURIComponent).join('.');

const paths = await get('/console/data/paths');

/** Every parameter path below a node of the tree. */
function leaves(node, prefix) {
  const result = (node.val ?? []).map((name) => `${prefix}.${name}`);
  for (const [segment, child] of Object.entries(node.child ?? {})) result.push(...leaves(child, `${prefix}.${segment}`));
  return result;
}

const definitions = {};
for (const path of leaves(paths.child.ch.child['0'], 'ch.0')) {
  definitions[path] = (await get(`/console/data/definitions2/${encode(path)}`)).value;
}

// The answer of /console/data/paths/{path} on a parameter, rather than on a branch.
const leafNames = {};
for (const path of ['ch.0.mix.lvl', 'ch.0.preamp.filter.0.freq']) leafNames[path] = (await get(`/console/data/paths/${path}`)).name;

const values = {};
for (const index of Object.keys(paths.child.ch.child)) {
  for (const name of ['on', 'freq']) {
    const path = `ch.${index}.preamp.filter.0.${name}`;
    const response = await fetch(`${base}/console/data/get/${path}/val`);
    if (response.ok) values[path] = (await response.json()).value;
  }
}

process.stdout.write(`${JSON.stringify({ paths, definitions, leafNames, values })}\n`);
