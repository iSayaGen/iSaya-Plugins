# Architecture: iSaya Ember

## What the mod does
- Usage band above the prompt: 5H and 7D usage left, with reset times.
- Cache state: warm or cold, with the estimated cost of the next message.
- Per-session keepwarm: pings until the 5H reset (or for 8 or 12 hours, across the reset) while the user is away. Off by default in every session.
- Tools `usage` and `keepwarm` for agents. The `keepwarm` tool only switches off: keepwarm is turned on only by the person (decision 0005).
- Keepwarm reserve and guard (decision 0003): while keepwarm is on, a reserve of 5H usage is held for the pings; when 5H left falls to the reserve, tool calls and new subagents are refused until the reset.
- One command `/isaya-ember` with options: `warm`, `warm 8h`, `warm 12h`, `warm off`, `status`, `reserve on|off`, `default on|off`.

## Modules
All in `hooks/` (see `filemap.md` for every file and contract).
- `state`: values of this session and the store: usage windows, keepwarm switch (`reset`, `8h` or `12h` mode), new-session default, cache facts (also kept in the store per session: the band shows them, and keepwarm re-arms from them in a new process while the cache is still warm).
- `windows`, `usage`: 5H and 7D windows (pure rules; reads from the engine).
- `cache`, `cost`: warm/cold estimate and estimated costs (pure).
- `view`: the band's view model (pure).
- `keepwarm`: timer, ping, stop rules for both modes, receipts.
- `reserve`: the reserve math, the learned rate, per-session store keys, the guard decision.
- `guard`: the unfiltered `tool.call` and `agent.spawn` refusals, and the continue timer after the 5H reset.
- `band`, `card`, `mascot`: the UI (band row, Show card, Ember).
- `tools`: agent tools `usage` and `keepwarm` (off only).
- `prune`: at a session start, at most once a day, removes the store keys of sessions quiet for more than 48 h; their `eff:` totals move into `eff:archived`.
- `command`: `/isaya-ember`.
- `register`: wiring only.

## Mod API details
- **Shape.** A plugin folder (this repo's root): `.claude-plugin/plugin.json`, `hooks/hooks.json` naming `./register.ts`, which exports `register(on)`. Every hook is `($, e, next)`; the module reaches the outside world only through `$`.
- **Band.** A `ui.render` hook on `AbovePrompt` (terminal and desktop). It calls `next(e)` first and adds its row under what other band mods drew. Elements come from `$.ui.resolve(e)` and are called as functions (no JSX). Width: `e.props.bodyColumns`.
- **Live usage.** `$.session.usage()` (free) gives `rateLimits` (`five_hour`, `seven_day`: `percentUsed`, `resetsAt`) as the last API response reported them; `session.measure` pushes changes. Values the band draws live in `$.state` (declared in `types/index.d.ts`); a write redraws the band. The last windows are also kept in `$.store` (`windows`), so after a reload or restart the band, usage tool and command show them before the next reply (display only; keepwarm and the guard read `$.state`).
- **Cache clock.** Main-loop requests are `turn.step` events without `agentId`; their `usage` holds cache read and write tokens. Resume, `/clear` and compaction arrive as `classic.SessionStart`, `session.end` and `session.compact`. After a compaction of the main conversation (`compact`), the facts are marked `compacted`: shown cold with the new, smaller size; keepwarm waits for the next real reply (a ping would re-send the old transcript).
- **Keepwarm ping.** `$.model.fork({ prompt })`: one tool-less request over the session's own transcript; its `usage.cache_read_input_tokens` proves a warm cache. It cannot be cancelled; it answers `nothing-to-fork` before a session's first turn and after `/clear`. Keepwarm then keeps the switch on and waits for the next real request (no stop).
- **Keepwarm modes.** Per session, three modes (decisions 0001, 0002, 0004): `reset` (Turn on / `warm`: until the 5H reset), `8h` (`warm 8h` / the 8h button: 8 hours from the click, across the 5H reset) and `12h` (`warm 12h`, command only: the same for 12 hours). 8h and 12h are the timed modes (`isTimed`, durations in `TIMED_MS`). `fireStep` decides each fire: `reset` stops at the 5H reset or with no 5H window; a timed mode stops at the end of its hours, or when a running 5H window shows 0% left (`fiveUsedUp`). Off stops every mode. New sessions never start in a timed mode. Timers: `$.clock.after` / `every`, lost on a reload, so state that must last goes to `$.store` (one JSON file per plugin, shared by all sessions; per-session keys carry the session id). A new process (app restart, or the desktop app resuming a session it had stopped) has an empty `$.state`: `armKeepwarm` then copies the stored cache facts back once (`factsForArm`: same id, not compacted, inside the 1 h cache lifetime), so pings go on without a real request. Receipts stay in `$.state` only, so `pingsSent` starts from 0 in the new process.
- **Guard.** An unfiltered `tool.call` hook decides before `next`: a refused call never reaches the tool. The sum of all sessions' reserves is reused for 5 s (`SUM_MEMO_MS`), so every tool call and band redraw does not re-read the store; this process's own reserve changes drop it at once. `register` wires the guard hooks before the usage and keepwarm tool hooks (first registered is outermost), so the keepwarm tool's own answer cannot skip the guard. Exempt tools are listed in `guard.ts`; the keepwarm tool is not exempt.
- **Continue.** After a guard refusal, a timer at the 5H reset + 1 min calls `$.prompt.submit` (with a toast). It only fires while the session's process is open.
- **Agent tools.** `$.tool.register` in `session.start`, listed as `mcp__isaya-ember__<name>`, served by a `tool.call` hook. A hook's `.catch(($, e, next) => next(e))` is safe: in a `.catch` handler `next` is replay-safe (when the hook already called it, it returns that result and nothing beneath runs again). `$.session.id()` in that hook is the calling session; `e.agentId` is absent on the main loop and set in a subagent.
- **Command.** `$.command.register({ name: 'isaya-ember', immediate: true })` shows as plain `/isaya-ember`; a `command.run` hook reads `e.args`.
- **Tests.** `node --test tests`: Node loads the hooks modules directly (type stripping) for unit tests and a loader check with a fake `$`; `claude plugin test .` runs the engine-kit tests (`*.test.tsx`), started from the same command.
