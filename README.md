# mixing-station-mcp

Lets an AI agent such as Claude read a digital mixing console through [Mixing Station Desktop](https://mixingstation.app), and adjust it carefully.

This is an **unofficial** project. It is not affiliated with, endorsed by, or supported by Mixing Station or any console manufacturer. Read the [disclaimer](#disclaimer) before you connect it to a real console.

## What it does

The repository is a Claude Code plugin built around an [MCP](https://modelcontextprotocol.io) server. The server talks to Mixing Station Desktop's REST and WebSocket API, so in principle it works with any console Mixing Station supports. The read tools have been verified in Mixing Station's offline mode on the Allen & Heath Qu-24 and SQ-5, the Behringer X32, the Yamaha TF1, and the Soundcraft Ui24. The write tools have been verified on an offline Qu-24.

Today the server can:

- **Read** the console: connection status, channels with level, mute, pan, sends, high-pass filter, EQ, gate, and compressor, graphic EQs, IDCAs, meters and the RTA, and any parameter in the console's tree.
- **Write**, only once you enable writes: the same settings, and any parameter by path. Every write goes through the same safety checks (see [Safety model](#safety-model)).

The plugin adds three skills:

| Skill | What it does |
| --- | --- |
| `/mixing-station-mcp:mix-review` | Reviews the mix without changing anything: muted channels with the fader up, unnamed channels in use, channels close to clipping. |
| `/mixing-station-mcp:soundcheck` | Walks through channels one by one (name, signal, gain, filter, gate, compressor), proposing settings. |
| `/mixing-station-mcp:feedback-check` | Finds a ringing frequency with the RTA and proposes a narrow EQ cut. |

Skills that can change the console always show the exact changes first and wait for you to confirm them, even when you asked them to "just fix it". With writes off, they only diagnose and propose.

Planned work lives in the [GitHub Issues labeled `shape`](https://github.com/rubensfernando/mixing-station-mcp/issues?q=label%3Ashape).

## Quick start

You need Node.js 20 or newer and Mixing Station Desktop 3.2 or newer. The API exists only in the desktop version.

1. In Mixing Station Desktop, open **Global settings**, enable **REST** under **API**, and note the port (default `8080`).
2. Connect to your console, or start **offline mode** for the model you want to try. Offline mode is the safe place to start.
3. Install the plugin in Claude Code:

   ```
   /plugin marketplace add rubensfernando/mixing-station-mcp
   /plugin install mixing-station-mcp@mixing-station-mcp
   ```

   The plugin starts the server from npm with `npx`, so there is nothing to build. From a local clone, add the marketplace with the clone's path instead.
4. Ask something like "Which channels are muted?", or run `/mixing-station-mcp:mix-review`.

The plugin starts **read-only**. To let it change the console, run `/plugin configure mixing-station-mcp`, turn on **Allow changes to the console**, and restart Claude Code. The same place sets the Mixing Station host and port. Read the [Safety model](#safety-model) first.

To use the server without the plugin, in Claude Desktop or another MCP client, see [`mcp-server/README.md`](mcp-server/README.md). It also covers every environment variable, the full tool list, and troubleshooting.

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
| [`.claude-plugin/`](.claude-plugin/), [`.mcp.json`](.mcp.json) | The plugin manifest, its marketplace, and how it starts the server. |
| [`skills/`](skills/) | The plugin's skills. |
| [`evals/`](evals/README.md) | Eval cases that check the skills, run with `claude plugin eval`. |
| [`reference/`](reference/README.md) | What the project has learned about the Mixing Station API, and one map per console model. |
| [`scripts/`](scripts/README.md) | Developer scripts: fixture capture, smoke tests, and the plugin version check. |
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
