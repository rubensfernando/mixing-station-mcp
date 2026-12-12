# mixing-station-mcp

Lets an AI agent such as Claude read a digital mixing console through [Mixing Station Desktop](https://mixingstation.app), and adjust it carefully.

This is an **unofficial** project. It is not affiliated with, endorsed by, or supported by Mixing Station or any console manufacturer. Read the [disclaimer](#disclaimer) before you connect it to a real console.

## What it does

The repository is a Claude Code plugin with a bundled [MCP](https://modelcontextprotocol.io) server. The server talks to Mixing Station Desktop's REST and WebSocket API, so in principle it works with any console Mixing Station supports. The read tools have been verified in Mixing Station's offline mode on the Allen & Heath Qu-24 and SQ-5, the Behringer X32, the Yamaha TF1, and the Soundcraft Ui24. The write tools have been verified on an offline Qu-24.

Today the server can:

- **Read** the console: connection status, channel layout and names, level, mute, and pan of every channel, and any parameter in the console's tree, with its type, range, and unit. It can also watch parameters for a few seconds and report what changed.
- **Write**, only once you enable writes: level, mute, and pan of a channel, and any parameter by path. Every write goes through the same safety checks (see [Safety model](#safety-model)).

Planned work lives in the [GitHub Issues labeled `shape`](https://github.com/rubensfernando/mixing-station-mcp/issues?q=label%3Ashape): channel processing (EQ, gate, compressor), meters and RTA, scenes, and the plugin's mixing skills. The plugin does not start the server yet. Until it does, register the server by hand as shown below.

## Quick start

You need Node.js 20 or newer and Mixing Station Desktop 3.2 or newer. The API exists only in the desktop version.

1. In Mixing Station Desktop, open **Global settings**, enable **REST** under **API**, and note the port (default `8080`).
2. Connect to your console, or start **offline mode** for the model you want to try. Offline mode is the safe place to start.
3. Build the server:

   ```sh
   cd mcp-server
   npm install
   npm run build
   ```

4. Register it with Claude Code:

   ```sh
   claude mcp add mixing-station -- node /absolute/path/to/mcp-server/dist/index.js
   ```

5. Ask something like "Which channels are muted?" or "Show me the mix overview."

The server starts **read-only**. [`mcp-server/README.md`](mcp-server/README.md) covers Claude Desktop, every environment variable, the full tool list, how to enable writes, and troubleshooting.

> **Network security:** Mixing Station listens on every network interface, and its API has no password by default. Anyone on the same network can read and change your console. Keep it on a trusted network.

## Safety model

A wrong value on a live console means feedback or silence in front of an audience, so the server leans toward refusing:

- **Read-only by default.** The write tools exist only when `MIXING_STATION_ENABLE_WRITE=true`.
- **One gate for every write.** Each value is checked against the parameter's definition on the connected console, and each path must name exactly one parameter.
- **Level ceiling.** A fader or send level above the configured maximum (0 dB by default) is refused, even with approval.
- **Small steps.** Level changes fade in, and a large jump needs approval.
- **A person approves risky changes.** Before anything is sent, the server asks the person at the client about large level increases, phantom power and preamp gain, routing and patching, muting a Main or DCA, and mute groups. If the client cannot ask, the change is refused.
- **Undo information.** Every write reports the previous value of what it changed.

These checks lower the risk; they do not remove it. See the [details and their limits](mcp-server/README.md#writing-safely).

## Repository layout

| Folder | Holds |
| --- | --- |
| [`mcp-server/`](mcp-server/README.md) | The MCP server. It runs on its own, without the plugin. |
| [`skills/`](skills/), [`commands/`](commands/) | Plugin skills and slash commands (in progress). |
| [`reference/`](reference/README.md) | What the project has learned about the Mixing Station API, and one map per console model. |
| [`scripts/`](scripts/README.md) | Developer scripts: fixture capture and smoke tests. |
| [`docs/`](docs/) | User documentation. |

## Development

```sh
cd mcp-server
npm test          # runs against a fake Mixing Station; the app is not needed
npm run typecheck
npm run build
```

Code is written test-first, and every change starts from a Shape Issue. [`CLAUDE.md`](CLAUDE.md) describes the conventions.

## Disclaimer

**Read this before you use the project with real equipment.**

- **AI can be wrong.** This project lets an AI agent operate a mixing console. Language models misread requests, confuse channels, make up values, and state wrong things with confidence. Treat every proposed change as a suggestion, and check it before you approve it.
- **Live sound is dangerous.** A change written to a console can reach the PA, the monitors, the in-ear mixes, and the recording at the same moment. A wrong level, an unmute, a gain change, or a routing change can cause feedback, loud transients, or sudden silence in front of an audience.
- **Protect your hearing and other people's.** Excessive sound pressure can cause permanent hearing damage to performers, crew, and audience. Do not let the agent make changes while someone is wearing in-ear monitors or headphones fed by the console.
- **Protect your equipment.** Wrong levels, feedback, and phantom power sent to the wrong input can damage speakers, microphones, and other gear.
- **You stay in charge.** The person operating the console is responsible for every change, whether a person or the agent made it. Keep a hand on the console, know how to mute the system at once, and never leave the agent unattended during a show.
- **Test offline first.** Try new workflows with Mixing Station in offline mode, then on a console that is not feeding a live system, before you use them at a show.
- **No affiliation.** This is an independent, unofficial project. It is not affiliated with, endorsed by, or supported by Mixing Station, Anthropic, Allen & Heath, Behringer, Yamaha, Soundcraft, or any other company. Product names and trademarks belong to their owners and appear here only to describe compatibility.
- **No warranty.** The software is provided "as is", without warranty of any kind. The authors are not liable for any damage, injury, hearing loss, or lost performance that results from its use.

## License

[MIT](LICENSE).
