# 0003: Keepwarm reserve and guard

Status: accepted
Date: 2026-11-12

## Context
While keepwarm is on, a session can use up the 5H window with its own work and leave nothing for its pings: the cache goes cold although keepwarm was meant to keep it warm. The 5H window is shared by all sessions of the account and is only known as a whole-number "% used".

## Decision
(a) **Reserve, only while keepwarm is on** (either mode). Reserve tokens = cost per ping x pings left (planned minus sent). Cost per ping is in effective tokens, taken from the last ping receipt, else from the current cache size. A user message is never counted as a ping.

(b) **Effective tokens.** One weighting function for everything: input x 1, cache write, cache read and output x their price relative to input (ratios from `cost.ts`, per model).

(c) **Learned rate.** Every request of every session counts: main loop, subagents and pings. Each session adds its own effective tokens to its own store key (`eff:<session id>`, written only by that session); readers sum all keys. Each time the account's 5H "% used" moves up by one, the tokens since the last step make one sample of "effective tokens per 1%". Samples are keyed by the window's reset time and the percent, so two sessions seeing the same step count it once. The first step after learning starts is dropped (partial baseline); a downward move is a reset and starts a new baseline. Reserve % = reserve tokens / rate, rounded up, plus 1% margin. Until 3 samples exist: a flat 5% per keepwarm session.

(d) **Several sessions.** Each keepwarm session stores its reserve under its own key with its keepwarm end time; an expired entry counts for nothing. The guard compares 5H left with the sum of all live reserves.

(e) **Guard.** When 5H left is at or below that sum, a `tool.call` hook refuses tool calls with one text that tells the model to stop, not retry, and tell the user the reset time. Exempt: iSaya Ember's `usage` tool, `ToolSearch`, `AskUserQuestion` and `SubagentHandback` (agents can still read the state, ask the user, and subagents can report back and end). Not the `keepwarm` tool: a refused model must not lift the guard by turning keepwarm off; the person does that with `/isaya-ember` or the band's button. While active it also refuses new subagents (`agent.spawn`). A refused call still costs the model one request to read the refusal; chat answers and server tools (the advisor) cannot be blocked. If the guard's own check fails (an error), the call runs: a bug never locks the user out. The guard lifts by the clock at the stored 5H reset time (no new usage reading needed).

(e2) **Continue after the reset** (user, 2026-11-12, after research showed `$.prompt.submit` exists): when the guard refused work in a session, Ember shows a toast at the 5H reset and sends that session a "continue" message itself. Only while the session's process is open (re-armed after a reload from the store); nothing for sessions the guard never stopped.

(f) **Scope.** The guard runs only in sessions with keepwarm on (user, 2026-11-12). A session without keepwarm is never refused, even though it can still use up the reserve (accepted trade-off).

(g) **Switches.** `/isaya-ember reserve off|on` for this session only. Keepwarm off drops the session's reserve.

## Reasons and alternatives
- Effective tokens let one number cover cheap cache reads and full-price input and output.
- Comparing in % matches the only figure the API reports; the learned rate bridges tokens and %.
- One key per session avoids lost writes between processes (store writes are not atomic across processes).
- Alternatives: a fixed % reserve forever (wrong for small or large caches), or warn only (too late in an unattended build). Not chosen.

## Consequences
- The rate is an estimate; the 5% start value and the 1% margin are tuned in the live checks.
- Store keys grow by one `eff:` key per session and are not deleted yet (deleting one lowers the shared sum and resets learning). Every main-loop request reads all of them: a known limit to fix with per-window keys if it ever slows requests.
- A session's reserve entry is dropped at `session.end` (exit, /clear, /resume); a resumed session writes it again.
- In 8h mode only the pings before the running 5H reset count toward the reserve.
