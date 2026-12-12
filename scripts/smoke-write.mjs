#!/usr/bin/env node
// Smoke test of the write tools against a running Mixing Station in offline mode with an
// Allen & Heath Qu-24. It starts the built server over stdio with writes enabled, then reads, writes,
// reads back, and restores Input 1's level (to -20 dB, the bring-up level), Input 2's mute, and Input 1's pan, and checks that the
// ceiling and the approval rule refuse. It refuses to run unless the app is in offline mode.
//
// Usage: npm --prefix mcp-server run build && node scripts/smoke-write.mjs
import { fileURLToPath } from 'node:url';
import { Client } from '../mcp-server/node_modules/@modelcontextprotocol/client/dist/index.mjs';
import { StdioClientTransport } from '../mcp-server/node_modules/@modelcontextprotocol/client/dist/stdio.mjs';

const host = process.env.MIXING_STATION_HOST ?? '127.0.0.1';
const port = process.env.MIXING_STATION_PORT ?? '8080';
const base = `http://${host}:${port}`;

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

// Offline mode has no ipAddress: a real console is never written by this script.
const mixer = await fetch(`${base}/app/mixers/current`)
  .then((r) => r.json())
  .catch(() => fail(`Mixing Station is not reachable at ${base}.`));
if ('ipAddress' in mixer) fail('Mixing Station is connected to a real console. Start offline mode with a Qu-24 first.');
if (!/qu.?24/i.test(mixer.currentModel ?? '')) fail(`The offline console is "${mixer.currentModel}", not a Qu-24.`);
console.error(`Offline ${mixer.manufacturer} ${mixer.currentModel}: OK`);

const server = fileURLToPath(new URL('../mcp-server/dist/index.js', import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [server],
  env: { ...process.env, MIXING_STATION_ENABLE_WRITE: 'true' },
  stderr: 'inherit',
});
const approvals = [];
const client = new Client({ name: 'smoke-write', version: '0.0.0' }, { capabilities: { elicitation: { form: {} } } });
// Declines every approval: this script never applies a change that needs one.
client.setRequestHandler('elicitation/create', async (request) => {
  approvals.push(request.params.message);
  return { action: 'decline' };
});
await client.connect(transport);

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.map((c) => c.text ?? '').join('\n');
  return { isError: result.isError === true, text, data: result.structuredContent };
}

async function read(path) {
  const { data, text } = await call('read_parameters', { paths: [path] });
  if (!data) fail(`read_parameters on ${path}: ${text}`);
  return data.values[0].value;
}

function check(label, ok, detail) {
  console.error(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
}

const restores = [];
try {
  for (const [label, args, path, expected] of [
    ['Input 1 up to the bring-up level, -20 dB', { index: 0, levelDb: -20 }, 'ch.0.mix.lvl', (v) => Math.abs(v + 20) < 0.05],
    // Offline defaults leave Input 2 muted, so it is unmuted first.
    ['unmute Input 2', { index: 1, muted: false }, 'ch.1.mix.on', (v) => v === true],
    ['mute Input 2', { index: 1, muted: true }, 'ch.1.mix.on', (v) => v === false],
    ['pan Input 1 to 10', { index: 0, pan: 10 }, 'ch.0.mix.pan', (v) => Math.abs(v - 10) < 0.5],
  ]) {
    const before = await read(path);
    const write = await call('set_channel_mix', args);
    if (write.isError) {
      check(label, false, write.text);
      continue;
    }
    const change = write.data.changes[0];
    restores.push(change);
    await new Promise((resolve) => setTimeout(resolve, (change.fadeMs ?? 0) + 300));
    const after = await read(path);
    check(label, change.previous === before && expected(after), `${before} -> ${after}`);
  }

  const ceiling = await call('set_parameter', { path: 'ch.0.mix.lvl', value: 5 });
  check('level above the ceiling refused', ceiling.isError && /ceiling/.test(ceiling.text), ceiling.text);

  const large = await call('set_channel_mix', { index: 2, levelDb: 0 });
  check('large increase asks, and a decline refuses', large.isError && approvals.length === 1, large.text);
} finally {
  for (const change of restores.reverse()) {
    const undo = await call('set_parameter', { path: change.path, value: change.previous });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const now = await read(change.path);
    check(`restore ${change.path}`, !undo.isError && (typeof now === 'number' ? Math.abs(now - change.previous) < 0.05 : now === change.previous), `${now}`);
  }
  await client.close();
}
