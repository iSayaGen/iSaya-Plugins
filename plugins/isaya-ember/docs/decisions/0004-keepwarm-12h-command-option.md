# 0004: Keepwarm 12h option, command only

Status: accepted
Date: 2026-11-24

## Context
Turn on stops keepwarm at the 5H reset (0001 c), and the 8h mode (0002) goes on across the reset for 8 hours. For a longer time away (a night plus a morning) 8 hours can still end before the user is back, and the cache then goes cold an hour after the last ping.

## Decision
Keepwarm gets a third mode per session: `12h`, started only with `/isaya-ember warm 12h`. It works like 8h (from the click, across the 5H reset, same stop rules) but runs 12 hours. It has no button in the band, and the keepwarm agent tool does not take it. This adds to 0002; 0001 and 0002 stay as they are.

## Reasons and alternatives
- Same shape as 8h: one fixed end time, a countdown, the same stop rules. The engine treats 8h and 12h alike ("timed modes"), so no new rules.
- Command only, so the band stays two buttons and an agent cannot start the longest run by itself.
- Alternative: keepwarm until switched off, with no end. Not chosen: one forgotten session could ping for days against the 7D limit.

## Consequences
- Up to about 14 pings in 12 hours (est. cost grows with the context); pings after the reset open and draw on a new 5H window.
- The band shows KEEPWARM 12H while it runs. Its 8h button then reads `8h`, and pressing it starts 8 hours from now (replacing the 12h run). Turn off, `warm off`, and `warm` work as they do for 8h.
- Stored as `mode: '12h'` in the switch record. Older code reads it as `reset` mode and stops at the 5H reset (safe fallback).
