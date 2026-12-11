# Mixing Station API: confirmed behavior

Facts observed against Mixing Station Desktop 3.2.4 (build 797) with an offline Allen & Heath Qu-24. Each fact was confirmed against the running app, not taken from documentation. When a fact turns out wrong or changes in a new version, update it here.

The app serves its own endpoint list at `http://<host>:<port>` once REST is enabled. The [public documentation](https://mixingstation.app/ms-docs/use-cases/apis/) covers concepts, metering, and app states only.

## Network and access

- REST and WebSocket share one port (`8080` by default). The app listens on **every interface** (`*:8080`), not only on localhost.
- No password by default. `GET /auth/info` answers `{"roles": ["write"], "publicMixes": []}`, and `GET /console/auth/info` answers `{"users": []}`. How a configured password is sent is still unknown.

## REST

| Request | Answer |
| --- | --- |
| `GET /app/state` | `{"msg": "", "progress": 0, "state": "connected", "topState": "connected"}` |
| `GET /app/mixers/current` (offline) | Series, model, and model list. No `ipAddress` and no `firmwareVersion` in offline mode. |
| `GET /console/information` | `totalChannels`, `channelTypes` (`offset`, `count`, `stereo`, `name`, `shortName`, `type`, `signalTargets`, and `monoParent` on linked types), `channelColors`, `rtaFrequencies`, `dbfsOffset`. |
| `GET /console/data/get/{path}/{val\|norm}` | `{"fade": 0.0, "format": "val", "value": -90.0}` |
| Same, unknown path | HTTP 404, `{"errorMsg": "No data found at path"}` |
| `POST /console/data/set/{path}/val` with `{"value": ...}` | The **applied** value, after the console quantizes it: `-5` becomes `-5.0390625`. |
| `GET /console/data/definitions2/{path}` | `{"value": {"type": "float", "unit": " dB", "min": -90.0, "max": 10.0, "delta": 0.04, "title": "Level", "tap": false}}`. Strings carry `constraints` instead, such as `["ASCII text", "Max length 6"]`. |

## WebSocket

- Messages use `{"path", "method", "body"}`. Replies carry no request ID.
- `POST /console/data/subscribe` with `{"path": "ch.*.mix.lvl", "format": "val"}` gets **no acknowledgement**, not even for a pattern that matches nothing. The current values arrive about 200 ms later, all within about 60 ms.
- Updates arrive on `/console/data/get/{path}` (for example `/console/data/get/ch.0.mix.lvl`) with `{"fade": 0, "format": "val", "value": -90}`. The format is in the body, **not** in the path.
- `POST /console/data/unsubscribe` with the same `path` and `format` stops updates and gets no acknowledgement either.
- `*` matches exactly one path segment.

## Parameters

| Path | Meaning |
| --- | --- |
| `ch.<index>.cfg.name` | Channel name. On the Qu-24: ASCII, at most 6 characters. Empty when unnamed. |
| `ch.<index>.mix.lvl` | Fader level in dB. On the Qu-24: -90 to +10, where -90 is the bottom of the fader. |
| `ch.<index>.mix.on` | `true` when the channel is **unmuted**. There is no `mix.mute`. |
| `ch.<index>.mix.pan` | Pan on the console's own scale. On the Qu-24: -37 to +37, 0 at center, no unit. |

`<index>` is a global 0-based index across all channel types; each type's range comes from `offset` and `count` in `/console/information`. The Qu-24 layout is in [`../console-maps/qu24.md`](../console-maps/qu24.md).

## Refreshing the test fixtures

`mcp-server/test/fixtures/qu24-offline.json` holds the app state, current mixer, console information, and the values of `ch.*.cfg.name`, `ch.*.mix.lvl`, `ch.*.mix.on`, and `ch.*.mix.pan`. To refresh it:

1. Start Mixing Station with REST enabled and the console in **offline mode**. Check that `GET /app/mixers/current` has no `ipAddress` before writing anything.
2. Set a few distinct values through `POST /console/data/set/...`, so the fixture includes named, unmuted, and panned channels. The values the tests expect are listed at the top of `mcp-server/test/qu24.test.ts`.
3. Save the REST answers and the values received from the four subscriptions above.
4. Restore the offline defaults: empty names, muted, -90 dB, pan 0.
