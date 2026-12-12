# Yamaha TF1

As reported by Mixing Station 3.2.4 in **offline mode** (series "TF", model `TF1`). 69 channels in total. A guide only: the server reads the layout from the connected console. Not compared with a real console: offline mode may not expose everything hardware does.

| Type | `shortName` | Indices | Count | Stereo | Pan |
| --- | --- | --- | --- | --- | --- |
| Input | Ch | 0-31 | 32 | No | Yes |
| Aux | Aux | 32-35 | 4 | No | Yes |
| FX Return | FxRet | 36-39 | 4 | No | Yes |
| Mix | Mix | 40-47 | 8 | No | No |
| St Mix | StMix | 48-53 | 6 | Yes | No |
| Main | Main | 54-55 | 2 | No | Yes |
| Sub | Sub | 56 | 1 | No | No |
| Matrix | Mtx | 57-60 | 4 | No | No |
| DCA | DCA | 61-68 | 8 | No | No |

- Fader range: -90 to +10 dB; -90 is the bottom.
- Pan range: -63 to 63, 0 at center, no unit. 42 of 69 channels have pan.
- Channel names: ASCII text, Max length 8.
- High-pass filter: `ch.<index>.preamp.filter.0.freq` ("Lowcut", 20 to 600, unit `"Hz"` with no leading space) and `.on`.
- Definition types on channel 1: boolean, enum, float, string.
- Top of the parameter tree: `ch`, `fx`, `headamp`, `mutegrp`, `routing`.
- Processing on Input 1: 4 EQ bands with `freq` (Hz), `gain` (±18 dB), and `q`; `type` on bands 1 and 4, and band 4 also has `on`. The compressor ratio is a float from 1 to 25.5. Release and hold have no unit in the definition; they are in ms (release 8.5 to 42700, gate release 3.3 to 42700), as the UI showed for values written through the API.
- No RTA: `rtaFrequencies` is empty, and metering type 10 sends nothing.
- Graphic EQ: `ch.<n>.geq.on` and 31 bands `ch.<n>.geq.levels.<0-30>` (-15 to +15 dB) on Mix and Main.
