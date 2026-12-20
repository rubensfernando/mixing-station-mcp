---
name: feedback-check
description: Find likely feedback or ringing frequencies with the console's RTA and meters, and propose narrow EQ cuts, applying them only after the user confirms. Use when the user hears feedback, howling, or ringing, or wants to ring out a system.
allowed-tools: mcp__plugin_mixing-station-mcp_mixing-station__get_status mcp__plugin_mixing-station-mcp_mixing-station__describe_parameter mcp__plugin_mixing-station-mcp_mixing-station__get_console_info mcp__plugin_mixing-station-mcp_mixing-station__list_channels mcp__plugin_mixing-station-mcp_mixing-station__get_channel_processing mcp__plugin_mixing-station-mcp_mixing-station__get_graphic_eq mcp__plugin_mixing-station-mcp_mixing-station__sample_rta mcp__plugin_mixing-station-mcp_mixing-station__sample_meters
---

# Feedback check

Use the RTA to find where feedback sits, then propose the narrowest cut that should stop it.

## Before you start

Call `get_status`. If Mixing Station is not reachable or no console is connected, say so and stop: the user needs to open Mixing Station and connect to a console, or start offline mode.

Name channels by their label and name, such as "Input 1 (Kick)". Tool indices are 0-based (`index` 0 is Input 1), so never show a raw index as a channel number.

Meter levels are on the console's meter scale. `clipDb` in the answer is where that scale clips: read peaks against it, not against 0.

**Know a value's range before you judge or propose it.** Pan, and any value whose range no tool reported, is on the console's own scale. Read the range with `describe_parameter` on its path (pan is `ch.<index>.mix.pan`) before calling a value too much, too little, or narrow, and never propose a value outside it. A value at the end of its range is already as far as it goes.

## Steps

1. Call `sample_rta` for a few seconds while the ringing is audible. If the user says it comes and goes, sample again.
2. Look for a band whose peak stands clearly above its neighbors and the rest of the spectrum, typically 6 dB or more. Feedback is narrow and sustained: a peak that stands out in both peak and average is a stronger sign than a broad hump. Name the frequency, the margin above the neighbors, and how sure you are. If nothing stands out, say so instead of guessing.
3. Find where to cut:
   - Feedback in the main PA: the graphic EQ of the main output (`get_graphic_eq`), at the band nearest the frequency.
   - Feedback through a monitor mix: that mix's graphic EQ.
   - One microphone causing it: a narrow band of that channel's parametric EQ (`get_channel_processing`), with a high Q.
   If an output has both EQs and the user did not say which, ask.
4. Propose a cut of a few dB (start around -3 to -6 dB) on that band, as an exact change with the current and new values, and ask the user to confirm. Suggest lowering the offending channel or mix instead when a cut would have to be deep.

## Changing the console

A wrong value on a live console means feedback or silence in front of an audience.

- **Propose first, always.** Before any write, show the exact list of changes: channel label, parameter, current value, and new value with units. Then stop and ask the user to confirm that list.
- **Approval is the user's answer to that list.** A request made before the user saw the list, such as "fix it", "just do it", or "kill it", is not approval: propose and ask anyway. Apply only what the user confirmed, and propose again if anything changes.
- **Never approve on the user's behalf.** When the server asks for approval, the user answers it. Never fill in, guess, or repeat a confirmation for them.
- **One change at a time, then check.** Apply confirmed changes one by one, read the result back, and stop at the first refusal or error: report it as the server gave it, and do not retry around a safety limit.
- **Read-only mode.** If the write tools (such as `set_channel_processing`) are not available, the server is read-only: deliver the diagnosis and proposals only, and say that writes are enabled with `/plugin configure mixing-station-mcp`.

After a confirmed cut, sample the RTA again and report whether the peak went down.
