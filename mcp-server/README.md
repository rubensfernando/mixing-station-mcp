# mixing-station-mcp server

An MCP server that reads and, when you allow it, changes a mixing console through [Mixing Station Desktop](https://mixingstation.app). It is unofficial and not affiliated with Mixing Station.

The server is **read-only by default**. In that mode it reports what the console is doing and never changes it. Write tools exist only when `MIXING_STATION_ENABLE_WRITE=true`; read [Writing safely](#writing-safely) before you enable them.

## Requirements

- Node.js 20 or newer.
- Mixing Station Desktop 3.2 or newer, connected to a console or running in offline mode. The API exists only in the desktop version.

## Enable the Mixing Station API

1. Open Mixing Station Desktop.
2. From the start screen, open the menu and select the gear icon to open **Global settings**.
3. Under **API**, enable **REST**. Note the port; the default is `8080`.
4. Connect to your console, or start offline mode for the console you want to try.

> **Security:** Mixing Station listens on every network interface, not only on this computer, and the API has no password by default. Anyone on the same network can read and change the console. Keep Mixing Station on a trusted network, or set a password in the permission settings under Global settings. This server does not support API passwords yet.

## Install

```sh
cd mcp-server
npm install
npm run build
```

## Register the server

### Claude Code

```sh
claude mcp add mixing-station -- node /absolute/path/to/mcp-server/dist/index.js
```

To use a non-default address, add `-e MIXING_STATION_HOST=... -e MIXING_STATION_PORT=...` before `--`.

### Claude Desktop

Add the server to `claude_desktop_config.json`, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "mixing-station": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"],
      "env": { "MIXING_STATION_PORT": "8080" }
    }
  }
}
```

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `MIXING_STATION_HOST` | `127.0.0.1` | Host running Mixing Station Desktop. |
| `MIXING_STATION_PORT` | `8080` | Port of the REST API, as set in Global settings. |
| `MIXING_STATION_TIMEOUT_MS` | `5000` | How long to wait for Mixing Station before giving up (100 to 60000). |
| `MIXING_STATION_ENABLE_WRITE` | `false` | `true` registers the write tools. Anything other than `true` or `false` stops the server. |
| `MIXING_STATION_MAX_LEVEL_DB` | `0` | Ceiling for fader and send levels, in dB (-90 to 10). Higher levels are refused. |
| `MIXING_STATION_MAX_STEP_DB` | `6` | Largest level increase applied without a person's approval, in dB (0 to 40). |
| `MIXING_STATION_BRING_UP_DB` | `-20` | Raising a level up to this, in dB, never needs approval, so a channel can come up from the bottom (-90 to 0). |
| `MIXING_STATION_FADE_MS` | `200` | Fade for level changes, in milliseconds (0 to 10000). Mixing Station performs it. |
| `MIXING_STATION_CONSOLE_USER` | unset | User for `login_console`, on a console that has users. |
| `MIXING_STATION_CONSOLE_PASSWORD` | unset | Password for `login_console`, kept exactly as given. Set it only where the server starts: tools never take or show it. |
| `MIXING_STATION_MAX_EQ_BOOST_DB` | `6` | Ceiling for parametric and graphic EQ band gain, in dB (0 to 20). Higher gains are refused. |

## Tools

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Mixing Station is reachable, its connection state, and the connected mixer. Start here when something fails. |
| `get_console_info` | Channel types with counts, index ranges, and stereo/mono layout. |
| `list_channels` | Every channel with its label, number, index, and console name. Can filter by type. |
| `get_channel` | Level, mute, and pan of one channel, selected by index or by name. |
| `get_mix_overview` | Level, mute, and pan of every channel in one call. Can filter by type. |
| `browse_parameters` | One level of the console's parameter tree: the parameters and branches under a path. Browsing `ch` labels every channel. |
| `describe_parameter` | Type, unit, range, enum values, or string constraints of one parameter, from its definition. |
| `read_parameters` | Current values of up to 20 paths in one call. `*` stands for one path segment, so `ch.*.mix.lvl` reads every fader. At most 500 values per answer. |
| `get_channel_sends` | A channel's sends: the bus each feeds, by name, with its level and whether it is on. |
| `get_graphic_eq` | An output's graphic EQ: on switch and every band's gain, labeled with its frequency. |
| `sample_meters` | Samples channel meters for 1 to 10 seconds: peak and average per channel in dB, stereo sides, and gate and compressor gain reduction where the console meters them. All channels, one type, or one channel. Values are on the console meter scale, which clips at `clipDb`. |
| `sample_rta` | Samples the RTA for 1 to 10 seconds: peak and average per band, labeled with the console's band frequencies. On a Qu-24 it measures the PFL source. |
| `watch_parameters` | Watches parameters for 1 to 45 seconds and reports what changed, from what to what. Other tools wait until it ends. |
| `get_channel_processing` | High-pass filter, EQ bands, gate, and compressor of one channel, in Hz, dB, ms, and ratios. A section the channel lacks is `null`. |
| `list_mixer_models` | The mixer series and models Mixing Station supports, for offline mode, connecting, and searching. |
| `list_network_interfaces` | The computer's network interfaces with their addresses, and which one Mixing Station uses. |
| `get_mixer_search_results` | The mixers a search has found so far. |

With `MIXING_STATION_ENABLE_WRITE=true`, these too:

| Tool | What it does |
| --- | --- |
| `set_channel_mix` | Level (dB), mute, or pan of one channel, absolute or relative, selected by index or by name. |
| `set_parameter` | Any parameter by path, checked against its definition. Scene paths (`show.*`) are refused. |
| `set_channel_processing` | High-pass filter, EQ bands, gate, or compressor of one channel, in the same terms. Bands are numbered from 1; a ratio is a number (`4` for 4:1) or `"inf"`, and must be one the console offers. |
| `set_channel_send` | One send of a channel, addressed by bus ("Mix 2", "Monitors"): level, absolute or relative, and on or off. |
| `set_graphic_eq` | Graphic EQ bands of one output by frequency, absolute or relative, and its on switch. A frequency must be one of its bands. |
| `start_offline` | Opens a mixer model in offline mode, with no console attached. An open offline mixer is closed first. |
| `connect_mixer` | Connects to a real console by address and model, and follows the connection until it settles. |
| `disconnect_mixer` | Disconnects the mixer, real or offline, and waits for idle. |
| `search_mixers` | Starts a network search for mixers of one series. Mixing Station searches only while idle. |
| `login_console` | Logs in to a console that asks for a password, with `MIXING_STATION_CONSOLE_USER` and `MIXING_STATION_CONSOLE_PASSWORD`. |
| `select_channel` | Selects a channel in the Mixing Station UI. It changes no console parameter. |
| `save_app_settings` | Saves Mixing Station's app settings. |
| `set_primary_network_interface` | Chooses the network interface used to find and reach mixers. Only while idle. |

### Writing safely

Writes can reach a live PA, so they are off by default, and every write goes through the same checks:

- **Path.** Only paths written as `browse_parameters` lists them are written. Mixing Station also reads `ch.046`, `ch.+46`, `ch..46`, and `ch.46.` as `ch.46`, which would hide which channel a write reaches.
- **Definition.** A value must match the parameter's type, range, enum values, and string constraints. Mixing Station itself accepts some values outside them, such as a pan of 99 on a ±37 scale.
- **Ceilings.** A fader or send level above `MIXING_STATION_MAX_LEVEL_DB`, and a parametric or graphic EQ band gain above `MIXING_STATION_MAX_EQ_BOOST_DB`, are refused, approved or not.
- **Fade.** Level changes fade over `MIXING_STATION_FADE_MS`.
- **Approval.** These changes ask the person at the client, through MCP elicitation, before anything is sent:
  - a fader or send level raised more than `MIXING_STATION_MAX_STEP_DB` above the current level, or above `MIXING_STATION_BRING_UP_DB` when it starts lower;
  - any other parameter in dB, such as compressor gain, raised more than `MIXING_STATION_MAX_STEP_DB`;
  - phantom power, preamp gain, or pad (`headamp`);
  - routing and patching (`routing`, `outRouting`, `fxRouting`, `dirOut`, `cfg.srcSel`);
  - muting or lowering a `Main` or `DCA` channel;
  - mute groups (`mutegrp`).

  The change is refused when the person declines or cancels, and when the client does not support elicitation. If the console changes while the question is open, the person is asked again with the new values.
- **Undo.** Each answer gives the `previous` value of every parameter it changed; setting it again undoes the change. When the console applied something other than what was asked beyond its own rounding, the change carries `"adjusted": true`: the Qu-24, for example, turns enum values it does not support into 0.

Connection changes have their own checks:

- **Approval.** `start_offline`, `connect_mixer`, and `disconnect_mixer` ask the person at the client every time, and are refused when the person declines or the client cannot ask.
- **A real console stays connected.** `start_offline` and `connect_mixer` are refused while Mixing Station is connected to a real console. Disconnecting it takes an explicit `disconnect_mixer`, which names the console in its question.
- **Checked results.** The tools follow the app state until it settles, and `start_offline` checks the model that opened rather than trusting the app's answer.

Not checked: stereo links (changing one side of a linked pair may move the other), and changes made in the Mixing Station UI at the same moment.

### Exploring parameters

The parameter tree differs from console to console, so explore it instead of guessing paths: `browse_parameters` without a path, then down one branch at a time; `describe_parameter` on a parameter before reading it. On an Allen & Heath Qu-24, for example, Input 1's high-pass filter frequency is `ch.0.preamp.filter.0.freq`.

Values come in real units by default (`"format": "val"`); `"format": "norm"` gives them normalized from 0 to 1. Some definitions carry no unit (frequencies and pan on the Qu-24), and `describe_parameter` then reports `"unit": null`.

### Channel numbering

Each channel has three identifiers:

- `label`, such as `Input 1`: what people see on the console.
- `number`: the 1-based position within its type (`Input 1` has number 1).
- `index`: Mixing Station's 0-based data index across all channel types (`ch.<index>` in the API).

`get_channel` accepts an `index`, or a `name` that matches either the label or the name set on the console. A name that matches several channels is refused, and the candidates are listed.

## Troubleshooting

| Message | What to do |
| --- | --- |
| `Mixing Station is not reachable at ...` | Open Mixing Station Desktop and enable REST in Global settings. Check that the port matches `MIXING_STATION_PORT`. |
| `Mixing Station is not connected to a mixer` | Connect Mixing Station to your console, or start offline mode. |
| `Mixing Station did not answer ... within ... ms` | The app is busy or frozen. Wait for it, or raise `MIXING_STATION_TIMEOUT_MS`. |

## Development

```sh
npm test          # tests run against a fake Mixing Station; the app is not needed
npm run typecheck
npm run build
```

The server writes the MCP protocol to stdout and its logs to stderr.
