# scripts

| Script | What it does |
| --- | --- |
| `capture-console.mjs` | Captures a test fixture from the console Mixing Station has open: app state, mixer, console information, parameter tree, channel 1 definitions, and the values the tests read. `--prepare` first sets distinct values on channels 1 to 3, in offline mode only. |
| `smoke-write.mjs` | Runs the built server over stdio with writes enabled against an offline Qu-24: reads, writes, reads back, and restores a level, a mute, and a pan, and checks that the ceiling and a declined approval refuse. Refuses to run unless Mixing Station is in offline mode with a Qu-24. Build first: `npm --prefix mcp-server run build`. |
| `check-plugin-version.mjs` | Fails unless `.claude-plugin/plugin.json` and the server pinned in `.mcp.json` have the version in `mcp-server/package.json`. CI runs it; bump all three together. |
