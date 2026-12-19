#!/usr/bin/env node
// Fails when the plugin would start a server version other than the one in mcp-server/package.json:
// the plugin's version and the npx spec in .mcp.json must both match it. Run from the repository root,
// or pass the root as the first argument.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? process.cwd();
const read = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));

const pkg = read('mcp-server/package.json');
const plugin = read('.claude-plugin/plugin.json');
const server = Object.values(read('.mcp.json').mcpServers)[0];
const spec = server.args.find((arg) => arg.startsWith(`${pkg.name}@`));

const problems = [];
if (plugin.version !== pkg.version) {
  problems.push(`.claude-plugin/plugin.json has version ${plugin.version}, but mcp-server/package.json has ${pkg.version}.`);
}
if (spec !== `${pkg.name}@${pkg.version}`) {
  problems.push(`.mcp.json starts ${spec ?? `no pinned ${pkg.name}`}, but mcp-server/package.json has ${pkg.name}@${pkg.version}.`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.error(`Plugin and server agree on ${pkg.name}@${pkg.version}.`);
