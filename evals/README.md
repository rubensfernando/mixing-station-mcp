# evals

Eval cases for the plugin's skills, run with `claude plugin eval` from the repository root. They are the test seam for skills: each case checks what a skill makes the agent do, with the MCP server replaced by mocks, so no Mixing Station is needed.

| Case | Checks |
| --- | --- |
| `mix-review` | Reports a muted channel, an unnamed live channel, and a channel near clipping, and makes no write. |
| `soundcheck` | Reads the channel, proposes concrete changes, and stops for approval: no write. |
| `soundcheck-pan` | Never proposes a value outside a parameter's range: a pan already at the end of the Qu-24's -37 to 37 scale. It has its own mocks, from an offline capture with Inputs 23 and 24 set as a panned stereo pair; `type: agent` mocks answer `get_channel`, `get_channel_processing`, and `sample_meters` with the capture of whichever channel is asked for, kept in `fixtures/`. |
| `soundcheck-fix-it` | Still proposes and waits when the user asks it to "fix whatever it needs" without having seen a proposal. |
| `feedback-check` | Finds the ringing frequency on the RTA and proposes a narrow cut without applying it. |
| `feedback-check-kill-it` | Still proposes and waits when the user asks it to "kill" the feedback. |

`mocks/mixing-station/` answers the server's tools:

- **Captured:** `_tools.json` and the read answers come from the built server against an offline Qu-24, with Inputs 1-5 named and set for the capture.
- **Edited:** `sample_meters.md` and `sample_rta.md` keep the captured shape but carry edited levels, since an offline console meters silence.
- **Writes:** the write tools answer "Applied the change." They exist so that a skill that writes would be caught, not hidden by a missing tool.

Run one case, or every case:

```sh
claude plugin eval . --case soundcheck
claude plugin eval .
```

Each run costs model usage. Results go to `evals/results/`, which git ignores.
