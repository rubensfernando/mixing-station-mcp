---
name: mix-review
description: Review the mix on the connected console without changing anything, pointing out muted channels with their fader up, unnamed channels in use, and channels close to clipping. Use when the user asks to review, check, or audit the mix or the console.
allowed-tools: mcp__plugin_mixing-station-mcp_mixing-station__get_status mcp__plugin_mixing-station-mcp_mixing-station__get_console_info mcp__plugin_mixing-station-mcp_mixing-station__get_mix_overview mcp__plugin_mixing-station-mcp_mixing-station__list_channels mcp__plugin_mixing-station-mcp_mixing-station__sample_meters
---

# Mix review

A read-only review of the console. This skill never changes anything, even when write tools are available and even if the user asks for a fix while it runs: it reports, and any change is a separate request.

## Before you start

Call `get_status`. If Mixing Station is not reachable or no console is connected, say so and stop: the user needs to open Mixing Station and connect to a console, or start offline mode.

Name channels by their label and name, such as "Input 1 (Kick)". Tool indices are 0-based (`index` 0 is Input 1), so never show a raw index as a channel number.

Meter levels are on the console's meter scale. `clipDb` in the answer is where that scale clips: read peaks against it, not against 0.

## Steps

1. Call `get_mix_overview` for level, mute, and pan of every channel, and `sample_meters` for a few seconds of signal.
2. Look for:
   - **Muted with the fader up:** muted channels whose level is above the bottom of the fader (-90 dB). They may have been muted by mistake.
   - **Unnamed but in use:** channels with no name that are unmuted with the fader up, or that show signal. They are hard to find during a show.
   - **Close to clipping:** channels whose peak is within 6 dB of `clipDb`, and any at or above it.
   - **Signal with nowhere to go, or the reverse:** signal on a muted channel, or no signal on an unmuted channel with the fader up. Mention these as things to check, not as faults.
3. Report the findings grouped by kind, with channel labels and values. Leave out unused channels (unnamed, muted, fader down, no signal) except as a count.
4. End with what the user could do, as suggestions only. Do not call any write tool.

If the meters show no signal anywhere, say so: the console may be in offline mode or silent, so only the fader and mute findings apply.
