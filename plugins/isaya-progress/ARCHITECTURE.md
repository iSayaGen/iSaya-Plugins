# Architecture

iSaya Progress is a Claude Code mod (a user-scope plugin in the `isaya-plugins` marketplace, folder `plugins/isaya-progress`). It is separate from iSaya Ember: no code dependency between the two. Exact exports and state keys: `filemap.md` (contracts block).

## Modules

- **state** (`hooks/state.ts`, `types/index.d.ts`): the build and the helper rows in `$.state` (keys `build`, `helpers`, `panel` for the folded panel groups), written with compare-and-set. Pure rules: merging a progress report, step reports, matching helpers to planned tasks by title, bar visibility (a finished build shows 15 minutes), counts and tier-weighted shares (light 1, medium 2, careful 3, heavy 4).
- **tools** (`hooks/tools.ts`): `progress` (main session only; a subagent's call is ignored) and `step` (a helper's own row only; ignored for agents without a row). `progress` is deferred; `step` is listed up front (`isDeferred: false`). Its answer names the next moment to report. Tool names and the one SVG escape `xml()` live in `hooks/names.ts` (a leaf module, so any module imports them without a cycle).
- **command** (`hooks/command.ts`): `/isaya-progress` with no option toggles the panel; `open`, `close`, `clear`, `colour [lavender | heat]`.
- **visibility** (`hooks/visibility.ts`): opening the panel (automatically once per build on the first plan report, never with focus), the bar's close mark, the person closing the panel.
- **clocks** (`hooks/clocks.ts`): a 30 s redraw tick only while a build runs or its finished state still shows.
- **agents** (`hooks/agents.ts`): helper rows from agent events (only a spawn creates a row), state and end, context size, reconcile with the engine's agent list. At spawn it appends the step rule to the brief of a new top-level helper, only for the five isaya-appbuilder helpers (`HELPER_TYPE`; no other plugin's `isaya-…` agent) (`STEP_BRIEF`). A helper missing from the agent list 60 s after its start ends as `stopped` (how it ended is unknown).
- **nudge** (`hooks/nudge.ts`): counts each helper's tool calls since its last `step` call (in memory, not `$.state`); every 8 quiet calls it adds one line of context to the tool result for a running helper with no plan or steps left.
- **cost** (`hooks/cost.ts`): a dated price table and an estimate per request; always shown as "est.".
- **ember** (`hooks/ember.ts`): the ember sprite (colour = model, size = tier) and its terminal glyph. A planned task has no model yet, so its colour comes from the tier (`tierFamily`, mirrors the `isaya-*` agent files).
- **colour** (`hooks/colour.ts`): the bar's colour, lavender or heat (yellow-orange → orange → red), kept in `$.store` (key `barColour`) so it holds across sessions; switched by the bar's percent (a plain Button on the desktop) or `/isaya-progress colour`.
- **bar** (`hooks/bar.ts`): the one-row bar above the prompt, drawn above what other band mods draw. Desktop: drawn track, label inside, divider strip below. Terminal: text track.
- **panel** (`hooks/panel.ts`): the agents panel (Pane `isaya-progress`, asks for 56 columns): header, summary with a weighted strip, finished line with Clear, helper cards (running first), planned tasks, empty state; terminal text lines. Desktop cards are Svgs at the pane's exact px width (see `docs/decisions/0002-panel-drawn-as-sized-svg-cards.md`). Text is never cut: it wraps (`wrapLines`, widths estimated on the wide side by `textPx`) and each card's Svg grows to fit (decision 0004). The Finished and Planned heads fold. A helper that finished with steps unreported shows them as hollow dim segments and "steps not reported". It only shows; it starts no agents and changes no files (Clear only clears the finished build).

## Decisions

- `docs/decisions/`: accepted records. 0001: own mod, separate from iSaya Ember. 0002: panel cards are sized Svgs. 0003: live step reports (step tool up front, step rule in the brief, reminder). 0004: panel text wraps, panel asks for 56 columns.

## Hooks used

- `session.start`: registers tools and command, re-arms timers, reconciles helpers.
- `tool.call` (`progress`, `step`; and every tool, for the reminder), `command.run` (`isaya-progress`), `ui.close`.
- `agent.spawn`, `turn.step`, `turn.complete`: helper rows.
- `ui.render` with `AbovePrompt` (the bar); `Pane` with `requestId` `isaya-progress` (the panel).

## Entry points

- `hooks/hooks.json` names `./register.ts`.
- `hooks/register.ts` wires events to module hooks. Wiring only. Hooks carry `.catch(($, e, next) => next(e))` where it helps: in a `.catch` handler `next` is replay-safe (when the hook already called it, it returns that result and nothing beneath runs again). `turn.step` streams and keeps none.
