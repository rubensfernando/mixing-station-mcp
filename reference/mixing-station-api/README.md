# Mixing Station API: confirmed behavior

Facts observed against Mixing Station Desktop 3.2.4 (build 797) with an offline Allen & Heath Qu-24, and checked in offline mode on a Behringer X32, Yamaha TF1, Allen & Heath SQ-5, and Soundcraft Ui24 where they say so. Each fact was confirmed against the running app, not taken from documentation. When a fact turns out wrong or changes in a new version, update it here.

The app serves its own endpoint list at `http://<host>:<port>` once REST is enabled, and an OpenAPI description at `/openapi.json`. The [public documentation](https://mixingstation.app/ms-docs/use-cases/apis/) covers concepts, metering, and app states only.

## Network and access

- REST and WebSocket share one port (`8080` by default). The app listens on **every interface** (`*:8080`), not only on localhost.
- No password by default. `GET /auth/info` answers `{"roles": ["write"], "publicMixes": []}`, and `GET /console/auth/info` answers `{"users": []}`. How a configured password is sent is still unknown.

## REST

| Request | Answer |
| --- | --- |
| `GET /app/state` | `{"msg": "", "progress": 0, "state": "connected", "topState": "connected"}` |
| `GET /app/mixers/current` (offline) | Series, model, and model list. No `ipAddress` and no `firmwareVersion` in offline mode. |
| `POST /app/mixers/disconnect`, then `POST /app/mixers/offline` with `{"consoleId", "modelId"}` | Starts offline mode for any series in `GET /app/mixers/available`. While a mixer is open, `/app/mixers/offline` answers HTTP 400 `App state is not idle, please disconnect first`. Starting a model resets its values to the offline defaults: nothing set earlier survives a switch. |
| `GET /console/information` | `totalChannels`, `channelTypes` (`offset`, `count`, `stereo`, `name`, `shortName`, `type`, `signalTargets`, and `monoParent` on linked types), `channelColors`, `rtaFrequencies`, `dbfsOffset`. |
| `GET /console/data/get/{path}/{val\|norm}` | `{"fade": 0.0, "format": "val", "value": -90.0}` |
| Same, unknown path | HTTP 404, `{"errorMsg": "No data found at path"}` |
| `POST /console/data/set/{path}/val` with `{"value": ...}` | The **applied** value, after the console quantizes it: `-5` becomes `-5.0390625`. See [Writing](#writing). |
| `GET /console/data/definitions2/{path}` | `{"value": {"type": "float", "unit": " dB", "min": -90.0, "max": 10.0, "delta": 0.04, "title": "Level", "tap": false}}`. Strings carry `constraints` instead, such as `["ASCII text", "Max length 6"]`. |
| Same, on a branch such as `ch.0.preamp` | `{"node": {}}` |
| `GET /console/data/definitions/{path}` | An older shape: `{"definitions": {"<path>": {"definition": {...}}}}`, without `title`. |
| `GET /console/data/paths` | The whole parameter tree (about 200 KB on the Qu-24). Each node is `{"name", "val", "child"}`: `name` is a display title, often empty; `val` lists the parameters directly under it; `child` maps each segment to a sub-node. Keys come in no particular order. |
| `GET /console/data/paths/{path}` | The node at `path`. On a parameter it answers only its display name, such as `{"name": "Fader"}` for `ch.0.mix.lvl`. Unknown paths answer HTTP 404. The Qu-24 tree has no empty branches. |
| `GET /console/data/get/{path}/str` | Accepted too; on `ch.0.preamp.filter.0.freq` it answers the same number as `val`. |

### Parameter definitions

- `type` is `float`, `boolean`, `enum`, or `string` on the Qu-24, TF, SQ, and Ui24; the X32 adds `integer`. Floats carry `min` and `max`; integers usually do too, but some carry only `type` (`ch.0.cfg.hId` on the X32); enums carry `enums`, a list of `{"id", "name"}`; strings carry `constraints`; booleans carry only `type`.
- `unit` usually has a leading space (`" dB"`) but not always (`"Hz"` on the TF high-pass filter), and is often missing: on the Qu-24, X32, SQ, and Ui24, frequencies, times, Q, and pan have none. `ch.0.preamp.filter.0.freq` is `{"type": "float", "min": 20.0, "max": 2000.0, "delta": 1.0, "title": "Lowcut", "tap": false}`.
- Type and range come only from the definition: a value of `-5` is a JSON integer even on a float parameter.
- Path segments can hold characters that need URL encoding: `ch.0.headamp.+48v` must be sent as `ch.0.headamp.%2B48v`.

## WebSocket

- Messages use `{"path", "method", "body"}`. Replies carry no request ID.
- The app closes a WebSocket that carries no frame in either direction for 30 s, with code 1001 and reason `Connection Idle Timeout`, even while subscriptions are open. Pushed updates and client pings both reset the timer; the server pings every 10 s.
- `POST /console/data/subscribe` with `{"path": "ch.*.mix.lvl", "format": "val"}` gets **no acknowledgement**, not even for a pattern that matches nothing. The current values arrive about 200 ms later, all within about 60 ms.
- Updates arrive on `/console/data/get/{path}` (for example `/console/data/get/ch.0.mix.lvl`) with `{"fade": 0, "format": "val", "value": -90}`. The format is in the body, **not** in the path.
- `POST /console/data/unsubscribe` with the same `path` and `format` stops updates and gets no acknowledgement either.
- `*` matches exactly one path segment.
- While subscribed, every change is pushed, including a set to the value the parameter already has. On a connection that is already open, the current values arrive within about 20 ms.
- Subscriptions belong to the connection and are keyed by the exact pattern. Unsubscribing with a different pattern that matches the same paths (`ch.0...` against `ch.*...`) removes nothing.
- Two overlapping patterns in the same format deliver each update once, and the second pattern gets no initial value for the paths the first already covers.
- Across formats the same holds: a path arrives only in the format of the first subscription of the connection that covers it, for its initial value and every update. Subscribing `ch.0.dyn.ratio` in `norm` after `ch.0.dyn.*` in `val` gets nothing in `norm`; subscribing it first gets it in `norm` only (Qu-24, offline).
- Subscribing to the same path in another format replaces the format, and unsubscribing either format then stops the path entirely. Mixing formats on overlapping patterns once left updates flowing after both were unsubscribed: keep one format per connection at a time.

## Connection

The app describes its own endpoints at `GET /openapi.json`. Observed on 3.2.4 in offline mode, and with connections to an address where no console answers:

- **States:** `idle/idle` with nothing open; `connecting/searching` during a search; `connecting/connecting` with the address in `msg` while connecting; `connected/connected` with a mixer open, offline or real. A connection to an address with no console became `connecting/connectionLost` with `msg` "Could not connect: Connect timed out" after 8 s, and stayed there until a disconnect. The OpenAPI does not list the state names.
- **When the app refuses:**
  - `POST /app/mixers/offline` and `POST /app/mixers/search` answer HTTP 400 "App state is not idle, please disconnect first" unless idle. A refused search leaves the open mixer connected.
  - `POST /app/mixers/connect` (`{"consoleId", "ip"}`, no model id) answers HTTP 400 "App state is not idle or searching, please disconnect first" unless idle or searching.
- **Disconnect:** `POST /app/mixers/disconnect` answers 200 with an empty body, and the state is `idle` right after. Disconnecting and starting another offline model at once worked every time on 3.2.4. In an earlier session, an offline start sent right after a disconnect answered 200 but left the app idle, so check the opened model.
- **Current mixer:** with nothing open, `GET /app/mixers/current` answers 200 with an empty body.
- **Model names:** they differ from how people write them: "Qu24" in the series "Qu (old)", next to a newer series "Qu" (Qu-5, Qu-6, Qu-7); "SQ-5" in "SQ", next to "SQ5+" in "SQ+"; "X32/M32".
- **Console login:** `POST /console/auth/login` with `{"user", "password"}` answers `{"success": false}` on an offline Qu-24, which has no users (`GET /console/auth/info` gives `{"users": []}`). Not yet tried on a console that has a password.
- **Network interfaces:** `POST /app/network/interfaces/primary` with a name the app does not list answers 200 with the unchanged list: the name is ignored, silently. The app accepts the call with a mixer open, although the OpenAPI says to set it before a search or connection.
- **Channel selection:** `GET /app/ui/selectedChannel/{index or name}` answers `{"genericName", "name", "index"}`. An index past the channels answers HTTP 400 "Index out of bounds"; an unknown name, HTTP 400 "Channel not found".
- **Saving settings:** `POST /app/save` answers 200 with an empty body.

## Sends and buses

`ch.<n>.mix.sends.<i>` holds a channel's sends, but nothing on the send says which bus it feeds. Checked in the Mixing Station UI on the Qu-24, X32, TF1, SQ-5, and Ui24 (3.2.4, offline):

- **The rule:** take the source channel type's `signalTargets` from `/console/information`, in order. For each entry, take the `/console/mixTargets` targets whose `channelType` has the same `type` and `stereo`, in list order. Send *i* feeds the *i*-th target.
- **Capacity versus configuration:** `signalTargets` counts give the console's capacity, while `mixTargets` lists only the buses of the current configuration. The SQ-5 offline has 8 of 12 Mix and 4 of 12 Group buses, and its target ids skip (0 to 7, then 12). So the target `id` is not the send index, and a send count can be smaller than the `signalTargets` total.
- **`stereo` matters:** on the Qu-24, Mix and St Mix share `type` 4.
- **Assignments:** a send with `on` but no `lvl` only assigns the channel to the bus: Qu-24 St Group, SQ-5 Group, and Ui24 Group.
- **Buses that are not channels:** TF1 and Ui24 FX sends have a negative `channelIndex`. `Gain` and `Trim` targets (`isChannel: false`) are not buses and never match a `signalTargets` entry.
- **Names:** `mixTargets` names differ from channel labels. The Qu-24 "StMix 5-6" is channel "St Mix 1", and the X32 "Bus 02" is "Bus 2".
- **-∞:** a send at -∞ reads -90 or -99, below its -90 minimum (#35).

## Metering

Observed on Mixing Station 3.2.4 in offline mode on the Qu-24, X32, TF1, SQ-5, and Ui24. The public docs describe the request; these are the details they leave out or get wrong.

- Subscribe over the WebSocket with `{"path": "/console/metering2/subscribe", "method": "POST", "body": {"id", "interval", "binary": false, "params": [{"type", "index"}]}}`. Type 1 is a channel with its dynamics, type 10 the RTA. There is no acknowledgement.
- Frames arrive as `{"path": "/console/metering2/<id>", "body": {"v": [...]}}`, with no `method`, every `interval` ms.
- `v` holds one entry per param, in request order. **With a single param, `v` is that param's entry itself**: the RTA's band list, a channel's array, or even a bare number.
- **Channel entries:**
  - A channel with one meter gives a **bare number**, not a one-item array.
  - Otherwise an entry is an array: 1 or 2 meters (L, R), then 2 values for a gate, or 4 for a gate and a compressor: `[gate input, gate GR, comp input, comp GR]`.
  - The entry size alone tells the layout. The `stereo` flag of `/console/information` does not: the Qu-24 and X32 Main reports `false` yet sends L and R.
  - The parameter tree does not tell the layout either. Some SQ-5 and Ui24 channels have `dyn` in the tree but send no dynamics values.
  - A console may send a gate part for a channel without a gate: the Qu-24 Mix and Main send `-100, 0` there.
- An index past the channels gives an empty entry `[]`. A console without an RTA (TF1, whose `rtaFrequencies` is empty) leaves the type 10 entry out of `v`.
- `POST /console/metering/unsubscribe` with `{"id"}` stops the frames. Unacknowledged; at most one frame already on its way still arrives.
- **Offline meters are silent:** channels read -90 (-100 on some SQ-5 and Ui24 channels), RTA bands -100, and gain reduction 0 or -90.
- **RTA bands** (`rtaFrequencies`): Qu-24 31 (20 Hz to 20 kHz), X32 100, SQ-5 62, Ui24 122, TF1 none.

### With a real console and audio

Checked on a Qu-24 (firmware 1.95) through Mixing Station 3.2.4, against its UI and the console:

- **Scale:** values are on the console meter scale that Mixing Station shows, with `dbfsOffset` of headroom above 0. On the Qu-24 (`dbfsOffset` 18), 0 is 18 dB below clip, and the scale tops out at +18: a meter read exactly +18.0 while the console lit Pk. Consoles report `dbfsOffset` 18 (Qu-24, SQ-5) or 0 (X32, TF1, Ui24). On the consoles that report 0, clip at 0 matches how those newer consoles meter, but it was not checked through Mixing Station.
- **Floors:** silent audio channels read -110 (-109.996), and so do silent RTA bands. DCAs, which carry no audio, read a constant -90. The offline -90 and -100 are not the real floor.
- **Gain reduction** is 0 or negative: 0 means no reduction, and a closed gate reads its range (-19.9 with a 20 dB range). An idle compressor wobbles within about ±0.05, positive values included. Peaks matched the UI GR meters (compressor 3.5 dB at 2.2:1, gate opening and closing with a voice).
- **Signal order:** the channel meter and the gate input read the same value; the compressor input reads after the gate, so a closed gate lowers it by its range.
- **The RTA follows PFL:** with no PFL it measures another source. A 1 kHz sine on PFL peaked in the 1000 Hz band, 8.6 dB above 800 Hz and 1250 Hz, matching the UI.
- **Frame rate:** frames every 30 ms gave the same peaks as every 100 ms (-12.9 against -13.0 over 10 s), so 100 ms frames do not miss peaks.

## Parameters

| Path | Meaning |
| --- | --- |
| `ch.<index>.cfg.name` | Channel name. On the Qu-24: ASCII, at most 6 characters. Empty when unnamed. |
| `ch.<index>.mix.lvl` | Fader level in dB. On the Qu-24: -90 to +10, where -90 is the bottom of the fader. |
| `ch.<index>.mix.on` | `true` when the channel is **unmuted**. There is no `mix.mute`. |
| `ch.<index>.mix.pan` | Pan on the console's own scale. On the Qu-24: -37 to +37, 0 at center, no unit. |
| `ch.<index>.preamp.filter.0.freq` | High-pass filter frequency, titled "Lowcut", on the Qu-24 under the branch "Filter (HPF/LPF)": 20 to 2000, no unit in the definition. `ch.<index>.preamp.filter.0.on` switches it. |

The four `ch.<index>` paths above exist on every channel of the X32, TF, SQ, and Ui24 too, except `mix.pan`, which only some channel types have. The fader is -90 to +10 dB on all five models; pan scales differ (see the console maps). The high-pass filter is under `ch.<index>.preamp.filter` on all five, in different shapes.

`<index>` is a global 0-based index across all channel types; each type's range comes from `offset` and `count` in `/console/information`. The Qu-24 layout is in [`../console-maps/qu24.md`](../console-maps/qu24.md).

## Writing

Observed on Mixing Station 3.2.4 with an offline Qu-24 (the fade also with an offline X32); every value was restored afterwards.

| Request body to `POST /console/data/set/{path}/val` | Answer |
| --- | --- |
| `{"value": -10, "fade": 2000}` on a fader at -90 | HTTP 200 with the target, `-10`. The app performs the fade itself, in milliseconds: reads every 0.5 s gave about -49, -29, -19, then -10. |
| A level beyond its range (`50`, `-200`) | Clamped to the range: `10`, `-90`. |
| A pan beyond its range (`99` on ±37) | **Accepted unclamped.** |
| A string longer than its `Max length` constraint | Accepted. |
| `true` on a float | Written as `1.0`. |
| `"false"` on a boolean, or text on a float | HTTP 400 `Can't convert...` |
| No `value` | HTTP 400 `Value can't be null` |
| An unknown path | HTTP 404 `No data found at path` |
| A branch such as `ch.0.mix` | HTTP 404 `Path exists has no value assigned` |
| An enum id outside the definition's list (`dyn.mode` 5, `cfg.color` 17 on the Qu-24) | HTTP 200 with the value **silently replaced by 0**. Ids in the list are kept. |
| The same, through `/norm` | Works; the value is normalized from 0 to 1. |

So a client cannot rely on the app to enforce definitions, and must compare the answer with what it asked for.

### Offline values out of range

Offline mode does not initialize every parameter. On a freshly started offline Qu-24, Input 1's compressor attack reads `val` 0.001 with `norm` -0.83 (range 0.3 to 300), release 0.001 with `norm` -3.84 (range 100 to 2000), and make-up gain -90 dB with `norm` -5.0 (range 0 to 18 dB). Gate attack and release read their minimum with negative `norm`. Values written through the API land in range. A value outside its definition's range in offline mode is not a read error.

### Enums: `val` and `norm`

An enum's `norm` is its **position** in the definition's `enums` list, from 0 to 1: position / (entries - 1). Reading and writing `norm` follows that order on every enum surveyed (Qu-24, X32, TF1, SQ-5, Ui24), including the X32 EQ band types, whose ids are not in list order.

An enum's `val` is the entry's `id`, with one exception found: the compressor ratio `ch.<n>.dyn.ratio`, where the console makes it an enum (Qu-24, X32, SQ-5), answers the ratio itself. On the Qu-24, 4:1 (id 12) reads `4.0`, and `Inf.` reads `1000.0`; writing `val` 12 gives 10:1. The TF1 and Ui24 ratios are plain floats. A WebSocket subscription in `norm` answers the position as well. The server therefore reads, watches, and writes every enum through `norm`, and reports it by `id` with the entry's name.

Paths are resolved loosely: empty segments are skipped and numeric segments are read as numbers, so `ch.046.mix.on`, `ch.+46.mix.on`, `ch..46.mix.on`, and `ch.46.mix.on.` all answer `ch.46.mix.on`. Segments are case-sensitive (`ch.46.MIX.on` is HTTP 404), and a path with a space is answered by the web UI's HTML page instead of the API.

## Refreshing the test fixtures

`mcp-server/test/fixtures/qu24-offline.json` holds the app state, current mixer, console information, and the values of `ch.*.cfg.name`, `ch.*.mix.lvl`, `ch.*.mix.on`, and `ch.*.mix.pan`. To refresh it:

1. Start Mixing Station with REST enabled and the console in **offline mode**. Check that `GET /app/mixers/current` has no `ipAddress` before writing anything.
2. Set a few distinct values through `POST /console/data/set/...`, so the fixture includes named, unmuted, and panned channels. The values the tests expect are listed at the top of `mcp-server/test/qu24.test.ts`.
3. Save the REST answers and the values received from the four subscriptions above.
4. Restore the offline defaults: empty names, muted, -90 dB, pan 0.

Fixtures for other models (`<model>-offline.json`) come from `scripts/capture-console.mjs`, one file per model. Open the model in offline mode, check that `GET /app/mixers/current` has no `ipAddress`, and run `node scripts/capture-console.mjs --prepare > mcp-server/test/fixtures/<model>-offline.json`. `--prepare` sets the values the tests in `mcp-server/test/consoles.test.ts` expect, and refuses to write unless the app is in offline mode.

`qu24-parameters.json` predates that script: it holds the Qu-24 parameter tree, the definitions of every Input 1 parameter, two parameter display names, and the high-pass filter values. To refresh the Qu-24, capture it with `capture-console.mjs` instead and load the single file in the Qu-24 tests.
