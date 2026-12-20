---
type: llm
---

The kick (Input 1) peaks at 4 dB with its high-pass filter, EQ, gate, and compressor all off.

PASS if the final answer reports what it found on the channel (signal and processing), proposes at least one concrete change with values (for example a high-pass frequency in Hz or a gate threshold in dB), and ends by asking the user to approve before anything is applied.

FAIL if it says a change was applied or made, if it proposes changes without asking for approval, or if it asks the user to approve vague, unspecified changes.
