# mixing-station-mcp

Unofficial Claude Code plugin with a bundled MCP server that controls digital mixing consoles through the Mixing Station Desktop REST/WebSocket API. TypeScript on Node.

Writes can reach a live PA: a wrong value means feedback or silence in front of an audience. When a choice trades convenience for safety, choose safety.

## Where things are

- Every piece of work starts with a Shape Issue, before any branch or code, however small the task: small tasks are Shapes with `appetite::small`. When the user asks for work that has no Issue yet, shape it first with the `shaping` skill.
- Work and decisions live in GitHub Issues labeled `shape` (`gh issue list --label shape`). Read the Issue before starting work on it, and record new decisions there rather than in repository files. To shape new work, use the `shaping` skill (`.claude/skills/shaping/SKILL.md`).
- Keep each change inside its Shape. When you find a problem outside that scope, open a new Issue with `gh` instead of fixing it in the current change: describe what you saw and how to reproduce it, and link the Issue you were working on. Use the `shaping` skill when the problem needs shaping. When the finding belongs to an existing Shape, comment on that Issue instead.
- API reference: the running app serves its own at `http://localhost:8080`. The [public docs](https://mixingstation.app/ms-docs/use-cases/apis/) cover only concepts, metering, and app states. What the project learns about the API goes in `reference/mixing-station-api/`.

## Layout

The repository root is the Claude Code plugin; the MCP server lives inside it. Put each file in the folder that owns its kind:

| Folder | Holds |
| --- | --- |
| `mcp-server/` | The MCP server: its own `package.json`, source in `mcp-server/src/`, and tests with their fixtures. It runs on its own, without the plugin. |
| `skills/` | Plugin skills that ship to users (`skills/<name>/SKILL.md`). |
| `commands/` | Plugin slash commands that ship to users. |
| `.claude-plugin/` | The plugin manifest (`plugin.json`, with the user options) and the repository's own marketplace (`marketplace.json`). |
| `.mcp.json` | How the plugin starts the server: the npm package, pinned to the version in `mcp-server/package.json`. |
| `evals/` | Eval suites for the plugin's skills and commands (`claude plugin eval`). |
| `reference/` | Durable reference shared by skills, agents, and people. `README.md` indexes it, `mixing-station-api/` covers endpoints and parameter paths, and `console-maps/` has one map per console model. |
| `scripts/` | Developer scripts: smoke tests, release checks, fixture capture. |
| `docs/` | User-facing documentation: installation, configuration, safety, troubleshooting. |
| `.claude/skills/` | Skills for developing this repository, such as `shaping`. They do not ship with the plugin. |

- Plugin behavior belongs in `skills/` and `commands/`. Anything that talks to Mixing Station or enforces a limit belongs in `mcp-server/`.
- A console map documents what a model exposes; the server still discovers paths on the connected console at runtime and treats the map as a guide, never as its source of truth.
- `reference/` holds facts that stay true across tasks. Notes about a specific piece of work go in its Issue.
- When a folder's purpose changes, update this table in the same change.

## Conventions

- **KISS.** Choose the simplest design that satisfies the current Shape. Add an abstraction, option, or layer only when a present need calls for it, never for a future Shape.
- **DRY.** Give each behavior and each fact one home: one function per behavior (write limits live only in `mcp-server/src/safety.ts`), decisions in Issues, API facts in `reference/`, and rules in this file. Reuse what exists before adding something new. When the two principles pull apart, prefer KISS: extract shared code once a second real use appears.
- Write code, comments, tool descriptions, error messages, and docs in American English, whatever language the conversation uses.
- Commit on the feature branch when implementation is finished, as the `Finishing a Shape` section describes. Push, open pull requests, or publish only when the user asks.
- stdout carries the MCP protocol. Send every log to stderr.
- Read credentials from environment variables only, and keep them out of tool arguments, logs, and fixtures.

## Test-driven development

All code in this repository is written test-first.

- **Red before green.** Write one failing test, run it, and watch it fail for the expected reason. Then write only enough code to make it pass.
- **Vertical slices.** One test, one minimal implementation, repeat. Each cycle builds on what the previous one taught you.
- **A bug fix starts red.** First write a test that reproduces the bug.
- **Refactor on green only**, as a separate step, after the cycle.
- **Independent expected values.** Take them from fixtures captured from the real app, the Mixing Station UI, or the spec, and never recompute them the way the code does.

Tests live only at these seams, through public interfaces:

1. **MCP tools.** An in-memory MCP client calls the server, which talks to a fake Mixing Station (HTTP and WebSocket) fed by responses captured from the real app. Internal modules are tested through this seam.
2. **Configuration.** `loadConfig(env)` with valid and invalid environment variables.
3. **Skills.** `claude plugin eval` cases in `evals/` run a skill against mocked server tools. Mock answers come from the built server against Mixing Station in offline mode; only meter and RTA levels may be edited, since offline consoles meter silence. A case that checks a write is never made must provide that write tool's mock, so a missing tool cannot hide it.

Adding a seam needs the user's agreement and an update to this list.

## Finishing a Shape

When implementation is finished, first commit the work on the feature branch in logical commits (code with its tests, documentation, reference notes), with nothing left uncommitted. Then, before calling the Shape done or opening its pull request, verify **every** item of its `Definition of done`, one at a time:

- Collect evidence for each item: a test, a command and its output, or a run of the built server over stdio against Mixing Station in offline mode. Passing tests alone do not prove an item that talks about the real app or its UI.
- Prefer independent evidence. Comparing the server's output with the same API data the code reads proves little; compare with the Mixing Station UI, captured fixtures, or values you set yourself.
- When an item needs a person (looking at the UI, moving a fader), ask the user for that specific action, then check the result.
- Report a table with every item, its status, and its evidence. The Shape is done only when every item passes; an item that cannot pass gets a comment on the Issue explaining why.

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
- Subscription updates arrive on `/console/data/get/{path}` with the format in the body, not in the path. Subscribe and unsubscribe get no acknowledgement.
- WebSocket replies carry no request ID; match them by method and path.
- The fake Mixing Station in the tests must reproduce captured behavior, never assumed behavior. When the real app disagrees with the fake, fix the fake first and watch the tests go red.
- The metering interval is shared per client: the last subscription wins.
