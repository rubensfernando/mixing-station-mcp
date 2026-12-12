# Allen & Heath SQ-5

As reported by Mixing Station 3.2.4 in **offline mode** (series "SQ", model `SQ-5`). 99 channels in total. A guide only: the server reads the layout from the connected console. Not compared with a real console: offline mode may not expose everything hardware does.

| Type | `shortName` | Indices | Count | Stereo | Pan |
| --- | --- | --- | --- | --- | --- |
| Input | Ch | 0-47 | 48 | No | Yes |
| FX Return | FxRet | 48-55 | 8 | Yes | Yes |
| Mix | Mix | 56-67 | 12 | No | No |
| Group | Grp | 68-79 | 12 | No | Yes |
| FX Send | FxSnd | 80-83 | 4 | No | No |
| Matrix | Mtx | 84-89 | 6 | No | No |
| Main | Main | 90 | 1 | Yes | No |
| DCA | DCA | 91-98 | 8 | No | No |

- Fader range: -90 to +10 dB; -90 is the bottom.
- Pan range: -37 to 37, 0 at center, no unit. 68 of 99 channels have pan.
- Channel names: ASCII text, Max length 6.
- High-pass filter: `ch.<index>.preamp.filter.0.freq` ("Lowcut", 20 to 2000, no unit in the definition), `.on`, and `.type` (Butterworth 12/18/24).
- Definition types on channel 1: boolean, enum, float, string.
- Top of the parameter tree: `automix`, `bc`, `ch`, `dirOut`, `fx`, `headamp`, `mutegrp`, `routing`, `rta`, `show`.
- Processing on Input 1: 4 EQ bands with `freq` (no unit), `gain` (±15 dB), and `q`; `type` on bands 1 and 4. The compressor ratio is an enum with 41 entries, 1:1 to Inf.; the compressor also has parallel compression and sidechain filters. The high-pass filter has a `type` (Butterworth 12, 18, or 24).
- The RTA reports 62 bands, from 20 Hz to 17891.3 Hz.
- Graphic EQ: `ch.<n>.geq.on` and 28 bands `ch.<n>.geq.levels.<0-27>` (-12 to +12 dB) on Mix, Group, Matrix, and Main.
