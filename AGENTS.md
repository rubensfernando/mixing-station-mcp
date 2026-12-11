# mixing-station-mcp

Unofficial Claude Code plugin with a bundled MCP server that controls digital mixing consoles through the Mixing Station Desktop REST/WebSocket API. TypeScript on Node.

Writes can reach a live PA: a wrong value means feedback or silence in front of an audience. When a choice trades convenience for safety, choose safety.

## Where things are

- Work and decisions live in GitHub Issues labeled `shape` (`gh issue list --label shape`). Read the Issue before starting work on it, and record new decisions there rather than in repository files. To shape new work, use the `shaping` skill (`.claude/skills/shaping/SKILL.md`).
- API reference: the running app serves its own at `http://localhost:8080`. The [public docs](https://mixingstation.app/ms-docs/use-cases/apis/) cover only concepts, metering, and app states. What the project learns about the API goes in `reference/mixing-station-api/`.

## Layout

The repository root is the Claude Code plugin; the MCP server lives inside it. Put each file in the folder that owns its kind:

| Folder | Holds |
| --- | --- |
| `mcp-server/` | The MCP server: its own `package.json`, source in `mcp-server/src/`, and tests with their fixtures. It runs on its own, without the plugin. |
| `skills/` | Plugin skills that ship to users (`skills/<name>/SKILL.md`). |
| `commands/` | Plugin slash commands that ship to users. |
| `.mcp.json` | How the plugin starts the server. |
| `evals/` | Eval suites for the plugin's skills and commands (`claude plugin eval`). |
| `reference/` | Durable reference shared by skills, agents, and people. `README.md` indexes it, `mixing-station-api/` covers endpoints and parameter paths, and `console-maps/` has one map per console model. |
| `scripts/` | Developer scripts: smoke tests, bundling, fixture capture. |
| `docs/` | User-facing documentation: installation, configuration, safety, troubleshooting. |
| `.claude/skills/` | Skills for developing this repository, such as `shaping`. They do not ship with the plugin. |

- Plugin behavior belongs in `skills/` and `commands/`. Anything that talks to Mixing Station or enforces a limit belongs in `mcp-server/`.
- A console map documents what a model exposes; the server still discovers paths on the connected console at runtime and treats the map as a guide, never as its source of truth.
- `reference/` holds facts that stay true across tasks. Notes about a specific piece of work go in its Issue.
- When a folder's purpose changes, update this table in the same change.

## Conventions

- Write code, comments, tool descriptions, error messages, and docs in American English, whatever language the conversation uses.
- Commit, publish, or push only when the user asks.
- stdout carries the MCP protocol. Send every log to stderr.
- Read credentials from environment variables only, and keep them out of tool arguments, logs, and fixtures.

## Write safety

- Route every parameter write through `mcp-server/src/safety.ts`, including the generic `set_parameter`. It is the single place where limits are enforced.
- Register write tools only when `MIXING_STATION_ENABLE_WRITE` is true. Read-only is the default.
- Test writes against Mixing Station in offline mode, and confirm that mode first. Writing to a connected console needs the user's explicit go-ahead each time.

## API gotchas

- Mute is inverted: `mix.on = true` means unmuted. There is no `mix.mute`.
- Data paths are 0-based: `ch.0` is channel 1. Make the numbering explicit in tool output.
- `GET /app/ui/selectedChannel/{nameOrIndex}` changes the selection, so treat it as a write.
- `GET /development/crashTest` crashes the app. Keep it out of the client.
- The parameter tree differs by console model. Discover paths and ranges through `/console/data/paths` and `/console/data/definitions2/{path}` instead of hardcoding them.
- Subscription updates arrive on `/console/data/get/{path}/{format}`, not on the subscribe path.
- WebSocket replies carry no request ID; match them by method and path.
- The metering interval is shared per client: the last subscription wins.
