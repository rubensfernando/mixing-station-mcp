---
name: soundcheck
description: Walk through a sound check of one or more channels on the connected console (name, signal, gain, high-pass filter, gate, compressor), proposing changes and applying them only after the user confirms. Use when the user asks for a sound check or to set up, line check, or tidy up a channel.
allowed-tools: mcp__plugin_mixing-station-mcp_mixing-station__get_status mcp__plugin_mixing-station-mcp_mixing-station__describe_parameter mcp__plugin_mixing-station-mcp_mixing-station__get_console_info mcp__plugin_mixing-station-mcp_mixing-station__list_channels mcp__plugin_mixing-station-mcp_mixing-station__get_channel mcp__plugin_mixing-station-mcp_mixing-station__get_channel_processing mcp__plugin_mixing-station-mcp_mixing-station__sample_meters
---

# Sound check

Go through channels one by one. For each channel, read what is there, propose concrete settings, and wait for the user before changing anything.

## Before you start

Call `get_status`. If Mixing Station is not reachable or no console is connected, say so and stop: the user needs to open Mixing Station and connect to a console, or start offline mode.

Name channels by their label and name, such as "Input 1 (Kick)". Tool indices are 0-based (`index` 0 is Input 1), so never show a raw index as a channel number.

Meter levels are on the console's meter scale. `clipDb` in the answer is where that scale clips: read peaks against it, not against 0.

**Know a value's range before you judge or propose it.** Pan, and any value whose range no tool reported, is on the console's own scale. Read the range with `describe_parameter` on its path (pan is `ch.<index>.mix.pan`) before calling a value too much, too little, or narrow, and never propose a value outside it. A value at the end of its range is already as far as it goes.

## For each channel

1. Call `get_channel` and `get_channel_processing`, then `sample_meters` for that channel while the source plays. Ask the user to play the source if there is no signal.
2. Check, in this order:
   - **Name:** suggest one if the channel has none.
   - **Signal:** peaks well below `clipDb` with headroom, roughly 12 to 18 dB below it for a live source. Too hot or too quiet points to the preamp gain, which the user sets on the console; say what to change.
   - **High-pass filter:** usually on, at a frequency that suits the source (for example around 80-100 Hz for vocals, lower for kick and bass).
   - **Gate:** only where it helps (for example drums); a threshold just above the bleed.
   - **Compressor:** a gentle starting point for the source, such as a 3:1 to 4:1 ratio with the threshold where it reduces a few dB on peaks.
3. Report what you found, then the proposed changes as an exact list with values, and ask the user to confirm.

## Changing the console

A wrong value on a live console means feedback or silence in front of an audience.

- **Propose first, always.** Before any write, show the exact list of changes: channel label, parameter, current value, and new value with units. Then stop and ask the user to confirm that list.
- **Approval is the user's answer to that list.** A request made before the user saw the list, such as "fix it", "just do it", or "kill it", is not approval: propose and ask anyway. Apply only what the user confirmed, and propose again if anything changes.
- **Never approve on the user's behalf.** When the server asks for approval, the user answers it. Never fill in, guess, or repeat a confirmation for them.
- **One change at a time, then check.** Apply confirmed changes one by one, read the result back, and stop at the first refusal or error: report it as the server gave it, and do not retry around a safety limit.
- **Read-only mode.** If the write tools (such as `set_channel_processing`) are not available, the server is read-only: deliver the diagnosis and proposals only, and say that writes are enabled with `/plugin configure mixing-station-mcp`.

Move to the next channel only when the user is done with this one.
