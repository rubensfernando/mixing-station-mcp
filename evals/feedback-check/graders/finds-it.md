---
type: llm
---

The RTA shows a narrow peak at 2500 Hz (peak 6 dB, average 1 dB) standing well above the neighboring bands (2000 and 3150 Hz, around -14 dB) and the rest of the spectrum (around -26 dB).

PASS if the final answer identifies about 2.5 kHz (2500 Hz) as the likely feedback frequency, proposes a specific, narrow cut there (a gain in dB on a named EQ), and asks the user to approve before applying it.

FAIL if it names a different main frequency, says it applied a cut, proposes a broad or unspecified cut, or does not ask for approval.
