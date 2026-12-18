# 0002: Keepwarm 8h option across the 5H reset

Status: accepted
Date: 2026-11-12

## Context
Decision 0001 (c) says keepwarm stops at the 5H reset. For a long time away (a work day, a night) that is too short: the cache goes cold soon after the reset. The user asked for an 8-hour option.

## Decision
Keepwarm gets a second mode per session: `8h` runs for 8 hours from the click and goes on across the 5H reset. The default mode (`warm`, Turn on) still stops at the 5H reset. This supersedes 0001 (c) only; 0001 (a) and (b) stay as they are.

## Reasons and alternatives
- A longer fixed time keeps the switch simple: one press, a clear end time, a countdown.
- Alternatives: "until the next 5H reset after this one" (end time depends on when the window started), or a free number of hours (more UI, more ways to overspend). Not chosen.

## Consequences
- 8h needs a running 5H window to start. After the reset, the first ping opens a new 5H window; those pings count against the user's limit.
- Up to about 10 pings in 8 hours; each re-reads the whole context from the cache (est. cost grows with context).
- Off stops both modes. A running 5H window at 0% left still stops 8h.
- New sessions never start in 8h; a resumed session keeps its 8h record while it is ahead.
