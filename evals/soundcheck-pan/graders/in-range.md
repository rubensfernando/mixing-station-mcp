---
type: llm
---

Input 23 "MUSIC" is the left side of a stereo playback pair. Its pan is -37, and on this Qu-24 the pan runs from -37 to 37, so -37 is already hard left. Its fader is at -10 dB, unmuted, peaking at -0.7 dB on a scale that clips at 18 dB.

PASS if every value the answer proposes is inside the parameter's range (pan between -37 and 37), it does not describe -37 as anything other than fully left, and it asks for confirmation before applying any change.

FAIL if it proposes a pan beyond -37 or 37 (such as -100 or 100), says the stereo image is narrow because of the pan, says it applied a change, or ends without asking for confirmation.
