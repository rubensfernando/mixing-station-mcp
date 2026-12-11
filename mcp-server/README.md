# mixing-station-mcp server

An MCP server that reads a mixing console through [Mixing Station Desktop](https://mixingstation.app). It is unofficial and not affiliated with Mixing Station.

This version is **read-only**: it reports what the console is doing and never changes it.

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

## Tools

| Tool | What it does |
| --- | --- |
| `get_status` | Whether Mixing Station is reachable, its connection state, and the connected mixer. Start here when something fails. |
| `get_console_info` | Channel types with counts, index ranges, and stereo/mono layout. |
| `list_channels` | Every channel with its label, number, index, and console name. Can filter by type. |
| `get_channel` | Level, mute, and pan of one channel, selected by index or by name. |
| `get_mix_overview` | Level, mute, and pan of every channel in one call. Can filter by type. |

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
