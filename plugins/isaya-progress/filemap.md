# File map

Update this file when files or exports change.

| Path | Purpose |
|---|---|
| `.gitignore` | Keeps status, design, local config, dependencies and the engine-laid types out of git |
| `icon.svg` | The project icon (hexagon family, ecosystem decision 0008); text stays outlines |
| `README.md` | What the mod is, install, test |
| `CHEATSHEET.md` | Every command with its explanation |
| `ARCHITECTURE.md` | Modules, hooks used and entry points |
| `LICENSE.md` | MIT, holder iSayaGen |
| `filemap.md` | This file: tracked files and module contracts |
| `.claude-plugin/plugin.json` | Plugin manifest: name `isaya-progress`, version `0.1.0`, types path |
| `hooks/hooks.json` | Names the hooks module: `./register.ts` |
| `hooks/register.ts` | Wiring only: session.start, the two tool hooks, the command, ui.close, the agent events, the two ui.render mounts (bar and panel) |
| `hooks/state.ts` | The build and helpers: pure rules (merge, steps, matching, visibility, counts), the panel's fold flags (`readPanel`, `togglePanelGroup`) and the `$.state` reads and compare-and-set writes |
| `hooks/tools.ts` | The `progress` and `step` tools: specs, registration, `tool.call` hooks, the step reply |
| `hooks/names.ts` | The full tool names and `xml()`, the one SVG escape (leaf module: no imports) |
| `hooks/nudge.ts` | The reminder for a helper quiet on its step reports (`tool.call` on every tool) |
| `hooks/command.ts` | `/isaya-progress` (toggle, open, close, clear) |
| `hooks/visibility.ts` | Panel open/close/toggle, the auto-open, the bar's close mark (`hideBuild`), the `ui.close` hook |
| `hooks/clocks.ts` | The 30 s redraw tick (which also reconciles the helpers) and the DONE redraw timer |
| `hooks/bar.ts` | The build bar above the prompt: pure model and track drawing, `onBandRender` (ui.render AbovePrompt) |
| `hooks/agents.ts` | Helper rows from `agent.spawn`, `turn.step`, `turn.complete`, and the reconcile with `$.agent.list()`; the step rule added to `isaya-*` briefs |
| `hooks/panel.ts` | The agents panel, layout A: header, cards, planned cards and the finished line are Svgs drawn at the pane's px width (`panelWidth`); long text wraps and cards grow (`wrapLines`, `textPx`, `svgHeight`); foldable Finished and Planned heads are plain Buttons; `onPanelRender` (ui.render Pane `isaya-progress`) |
| `hooks/colour.ts` | The bar's colour (lavender or heat) in `$.store` key `barColour`: `readBarColour`, `setBarColour` (redraws), `heatTrack`, `solidColour`, `HEAT` |
| `hooks/cost.ts` | Estimated cost of a request: the dated price table, model-id mapping, money text (pure) |
| `hooks/ember.ts` | The ember sprite: SVG for the desktop, a glyph for the terminal (pure) |
| `types/index.d.ts` | State contract: `PluginState['isaya-progress'] = { build, helpers, panel }`, types `Build`, `Task`, `Helper`, `HelperSteps`, `HelperState`, `PanelPrefs`, `ProgressState` |
| `docs/decisions/0001-own-mod-separate-from-ember.md` | Decision: own mod, no code dependency on iSaya Ember, the panel never acts |
| `docs/decisions/0002-panel-drawn-as-sized-svg-cards.md` | Decision: each panel card is one Svg at the pane's exact px width, because the desktop stretches an Svg to its slot |
| `tests/fake-engine.mjs` | Not a test: a fake `$` (versioned state with compare-and-set, recorded timers, pane ops, `agent.list` from `f.agents`) for the Node tests |
| `tests/loader.test.mjs` | Node tests: `register` wires its hooks; session.start registers tools and command (fake `on`, fake `$`) |
| `tests/state.test.mjs` | Node tests of the pure rules in `state.ts` |
| `tests/colour.test.mjs` | Colour switch: store, toggle, heat track, percent Button, `/isaya-progress colour` |
| `tests/ember.test.mjs` | Node tests of `ember.ts` |
| `tests/bar.test.mjs` | Node tests of the bar model, track svg, row and hook |
| `tests/panel.test.mjs` | Node tests of the panel's pure parts and drawing |
| `tests/panel.test.tsx` | Engine-kit tests: mounts the Pane on terminal and desktop |
| `tests/bar.test.tsx` | Engine-kit tests: mounts AbovePrompt on terminal and desktop |
| `tests/agents.test.mjs` | Node tests of `agents.ts` (spawn, steps, ends, reconcile, errors) on the fake engine |
| `tests/cost.test.mjs` | Node tests of `cost.ts` |
| `tests/nudge.test.mjs` | Node tests of live step reports: brief rule, reminder, step reply, panel fallback |
| `tests/tools.test.mjs` | Node tests of the tools, panel rules, close mark, command and clocks on the fake engine |
| `tests/progress.test.tsx` | Engine-kit tests (registration, subagent ignored, auto-open once, step, parallel steps, clear) |
| `tests/leak.test.mjs` | Fails if tracked or new files contain private paths, personal emails or words listed in `local.json` |
| `tests/engine.test.mjs` | Runs `claude plugin test .` from `node --test tests` (skips without the CLI) |

## Contracts

Hooks modules are plain TypeScript that Node can load: erasable syntax, `.ts` sibling imports, `import type` only from `'claude-code'`.

### State (`types/index.d.ts`, keys under `PluginState['isaya-progress']`)

Only `hooks/state.ts` names these keys. Every `$.state` ref there is an inline literal `{ plugin: 'isaya-progress', key }` inside the `$.state` call (the validator refused a shared module-level ref const). Other modules go through the state.ts functions below. Values are JSON: optional fields are left out, never `undefined`.

- `build: Build | null`. `Build = { key, title, total, tasks: Task[], phase, accepted, finished, startedAt, finishedAt?, hidden, autoOpened, panelClosedByPerson }`.
  - `key`: `b<now base 36>`, new per build. `phase`: any text (plan | design | delegate | review | close expected). `accepted` within 0..total.
  - `hidden`: the bar's close mark on a running build. `autoOpened`: the panel opened by itself for this build. `panelClosedByPerson`: the person closed the panel during this build.
- `$.store` key `barColour` (`hooks/colour.ts`, `COLOUR_KEY`): `'lavender' | 'heat'`, one value for all sessions. Read and written only by `colour.ts`; any other value reads as lavender.
- `Task = { title, tier?, waitsFor?: number[] }` (`waitsFor`: 1-based task numbers).
- `panel: { finishedCollapsed, plannedCollapsed }`: the folded Finished and Planned groups (default both false); written only by `togglePanelGroup` (compare-and-set).
- `helpers: Helper[]`, order first seen, at most `MAX_HELPERS` (200, oldest dropped).
  - `Helper = { agentId, description, taskIndex?, round, state: 'running'|'finished'|'failed'|'stopped', model?, effort?, steps?: { done, total, note? }, contextTokens?, costUsd?, startedAt, endedAt? }`.
  - `description` `''` = not known yet (a row a `step` call created). `taskIndex` is 0-based into `build.tasks`.
  - Cleared when a new build starts, on `/isaya-progress clear`, and by the close mark on a finished build.

### `hooks/state.ts`

Pure (no `$`, never throw, return new values):
- `DONE_MS = 15 * 60_000`; `MAX_TASKS = 200`; `MAX_HELPERS = 200`; `DEFAULT_TITLE = 'Build'`; `DEFAULT_PHASE = 'plan'`.
- `type ProgressInput = { title?, total?, tasks?, phase?, done?, finished? }` (cleaned).
- `toCount(v) → number | undefined`: whole, >= 0, from a number or numeric string.
- `cleanTasks(v) → Task[] | undefined`: undefined when not an array; strings are titles; missing title → `Task n`; `waitsFor` keeps other tasks' numbers only.
- `readProgressInput(raw) → ProgressInput`: wrong-typed fields left out; negatives clamp to 0.
- `isEmptyInput(input) → boolean`.
- `startsNewBuild(build, input) → boolean`: no build, or the build is finished and the report brings a new title or tasks.
- `mergeProgress(build | null, input, now) → Build`. Rules:
  - Fields left out keep their value. `total` defaults to `tasks.length` when tasks are given. `accepted = min(done, total)`.
  - `finished: true` sets `finishedAt` once; finished is final (`finished: false` is ignored).
  - A new build: new key, title `Build`, phase `plan`, flags false (the caller clears the helpers).
  - A report on a hidden running build sets `hidden` false.
- `barVisible(build, now)`: false when null, hidden, or `now - finishedAt >= DONE_MS`.
- `needsTick(build, now)`: true while running or while DONE is still shown.
- `closeAction(build) → 'hide' | 'clear' | 'none'`.
- `counts(build, helpers) → { accepted, total, running, percent }`: `percent` = floor(accepted / total x 100), 0 when total is 0. `running` = helpers in state `running`.
- `TIER_WEIGHT`, `tierWeight(tier)`: light 1, medium 2, careful 3, heavy/fable 4, unknown 2.
- `weightedShares(build, helpers) → { done, run, percent }`: tier-weighted shares of the work (0..1) and percent; **the bar and the panel use this** for fill and percent (labels still count tasks). Done tasks = those whose helper finished, then plan order up to `accepted`; run = tasks with a running helper. Falls back to counts when the task list is empty or does not match `total`.
- `normTitle(s)`: trim, lower case, spaces folded, trailing `. , ; : ! ? …` dropped.
- `matchTask(tasks, description) → index | undefined`: exact normalised match, first wins.
- `nextRound(helpers, description, agentId?) → number`: 1 + rows of other agents with the same normalised description.
- `applyStep(helpers, agentId, { done, total, note }, now?) → Helper[]`. Rules:
  - Changes only that agent's `steps`. Only `agent.spawn` creates rows: an unknown agent or an empty id returns the rows unchanged (the same array, so nothing is written).
  - `total` left out keeps the row's (or takes `done`). `done` is clamped to 0..total. `note` belongs to this report (left out = none).
- `revive(row) → Helper`: a row that ended but is asked to run again (a step report or a new request) becomes running with `endedAt` removed. A running row is returned as it is.
- `type HelperPatch = Partial<Omit<Helper, 'agentId'>>`; `upsertHelper(helpers, agentId, patch, now) → Helper[]`. Rules:
  - Given fields replace; left-out or `undefined` fields keep; steps are kept unless the patch has `steps`.
  - A new row defaults: running, round 1, description `''`, `startedAt: now`.

With `$` (the build and helpers are written only through these; never `$.state.set` directly):
- `readBuild($) → Build | null`; `readHelpers($) → Helper[]`. These are reads, so safe while drawing (they subscribe the drawing).
- `updateBuild($, change)` and `updateHelpers($, change)`. Rules:
  - Compare-and-set: get, `change(value)`, set with `ifVersion`, up to 8 tries. Resolve `{ before, after, written }`.
  - Returning the same object writes nothing. After 8 misses: `written` false, `after = before`.
  - Never call these from a `ui.render` hook (writes are refused while drawing).
- `clearAll($)`: build null, helpers `[]`.
- `DEFAULT_PANEL = { finishedCollapsed: false, plannedCollapsed: false }`; `readPanel($) → PanelPrefs` (both open when never set); `togglePanelGroup($, 'finished' | 'planned') → PanelPrefs` (compare-and-set; the old flags after 8 misses).

### `hooks/tools.ts`

- `PROGRESS_TOOL = 'mcp__isaya-progress__progress'`, `STEP_TOOL = 'mcp__isaya-progress__step'`, `PROGRESS_SPEC` (deferred: no `isDeferred`), `STEP_SPEC` (`isDeferred: false`), `registerTools($)`. The names are re-exported from `names.ts`.
- `stepReply({ done, total } | undefined)`: `step: d/t · next: call step with done: d+1 before you start step d+2` (`before your final report` for the last step), `step: t/t · all steps reported`, or `step: saved`.
- `onProgressCall` (tool.call hook). Rules:
  - `e.agentId` set → `{ result: PROGRESS_FROM_HELPER }`, nothing changed.
  - Otherwise `readProgressInput(e)` and `mergeProgress` via `updateBuild`. A new build clears the helpers.
  - The first report of a build with a non-empty `tasks` (not `autoOpened`, not `panelClosedByPerson`) sets `autoOpened` in the same write, then calls `autoOpenPanel`. Then `armClocks`.
  - Answers: `summary(build, isNew)` (`progress: "<title>" · <phase> · a/b accepted[ · finished][ · new build]`). Otherwise `NOTHING_TO_REPORT` (empty report, no build), `NO_BUILD_TO_UPDATE` (no build and no plan: a lone `finished` or `done`) or `BUSY`.
  - The reply texts are exported constants: `PROGRESS_FROM_HELPER`, `STEP_FROM_MAIN`, `NOTHING_TO_REPORT`, `NO_BUILD_TO_UPDATE`, `BUSY`.
- `onStepCall` (tool.call hook): no `e.agentId` → `STEP_FROM_MAIN`; an agent with no row (not spawned in this build, nested helpers included) → `ignored: not a helper of this build`, nothing written; else `applyStep` via `updateHelpers` → `stepReply(steps)` (or `BUSY`).
- Every answer is `{ result: string }`; errors answer a text, never throw.

### `hooks/visibility.ts`

- `PANEL_ID = 'isaya-progress'`, `PANEL_TITLE = 'Agents'`, `PANEL_COLUMNS = 40`.
- `autoOpenPanel($)`: fire and catch; `$.ui.open({ id, title, columns })` only (no focus, holdToasts, closeOnEscape).
- `openPanel($) → isPlaced`; `closePanel($)`; never throw.
- `panelShown($)`: in `$.ui.panes()` and `isPlaced` (open but undrawn counts as closed).
- `togglePanel($) → 'opened' | 'closed'`.
- `hideBuild($) → 'hidden' | 'cleared' | 'none'`: for the bar's close mark (called from its press).
  - Running build: `hidden: true` and the panel closed.
  - Finished build: build null, helpers `[]`. The panel is left as it is.
  - Then `armClocks`. Never throws.
- `onUiClose` (ui.close hook): calls `next(e)` first, always. Then, for our id with `e.origin.kind === 'person'`, sets `panelClosedByPerson` on the current build.

### `hooks/clocks.ts`

- `TICK_MS = 30_000`; `armClocks($)` (never throws); `stopClocks()`; `isTicking()`.
- While `needsTick`: a `$.clock.every(TICK_MS)` calls `$.ui.invalidate('ui.render')`, then stops itself once `needsTick` is false (so the tick past DONE redraws once more). A finished build also gets a `$.clock.after` at `finishedAt + DONE_MS` that redraws and re-arms.
- Called from session.start, after every progress report, after clear and the close mark. Drawing must still compare the clock itself (`barVisible`).
- Each tick also calls `reconcileHelpers($)` (fire and forget; never throws).
- `DONE_MS` is the bar's and panel's finished-state window (in `state.ts`); the DONE timer is set from it.

### `hooks/agents.ts`

Rows come from `agent.spawn` only (the `step` tool ignores agents with no row). `turn.step` and `turn.complete` change existing rows only: an unknown `agentId` (an engine fork) changes nothing. Main-loop events (no `agentId`) are passed on untouched. Every hook returns the engine's result unchanged and catches its own errors; `next(e)` stays outside the try. Register adds `.catch` to `agent.spawn` and `turn.complete` as a second net (`next` is replay-safe there: no second spawn); `turn.step` streams and has none. All writes go through `updateHelpers`, computed inside the compare-and-set callback; nothing to change = the same array = no write.

Pure (never throw):
- `MISSING_MS = 60_000`. `type SpawnInfo = { agentId, description, model?, isResume, now }`; `type StepInfo = { model?, effort?, contextTokens?, costUsd }`; `type ListedAgent = { id, status }`.
- `endStateOf(reason)`: `answer` → finished, `aborted` → stopped, `refusal` / `error` / other → failed.
- `spawnRows(rows, build, spawn) → Helper[]`. Rules:
  - A resume (`e.resume`) of a known row: state running, `endedAt` removed, model updated; round, task and start kept (recorded even when the build has finished).
  - Otherwise recorded only while a build runs (not null, not finished). Through `upsertHelper`: description (trimmed, max 200), `taskIndex` = `matchTask`, `round` = `nextRound`, running, model, `startedAt` = the earlier of the row's and now. A row already there for the same agent merges (steps kept).
- `stepRows(rows, agentId, step)`: model, effort (strings only), `contextTokens` replaced (latest request), `costUsd` added.
- `endRows(rows, agentId, state, now, fallback?)`: state and `endedAt`. `fallback` (turn usage) sets `costUsd` and a missing model only when the row has no `costUsd` yet.
- `reconcileRows(rows, list, now)`: running rows only. Listed `completed` → finished, `failed` → failed, `killed` → stopped. Missing from the list with `now - startedAt >= MISSING_MS` → stopped (how it ended is unknown; never shown as finished). Other statuses stay running.

With `$`:
- `reconcileHelpers($)`: when a row runs, `$.agent.list()` then `reconcileRows`. Never throws. Called from session.start and the clock tick.
- `onAgentSpawn` (agent.spawn): `await next(e)` first; nothing for a deny, no `agentId`, or a nested spawn (`e.parentAgentId` set: a helper's own subagent). Else `readBuild`, then `spawnRows`. Model = the result's resolved `model`.
- `onTurnStep` (turn.step, async generator): `yield* next(e)` (chunks untouched), then for `e.agentId` with a `usage`: model = `usage.model` or `e.model`, effort = `e.effort` when a string, `contextTokens = input + cacheRead + cacheWrite`, cost = `requestCost(usage, model)`.
- `onTurnComplete` (turn.complete): `await next(e)` first, then `endRows` with `endStateOf(e.reason)`; `e.usage` is the cost fallback. A `finished` end is first checked against the listed status: a still active one (`STILL_ACTIVE`) keeps the row running.
- `STILL_ACTIVE`: the listed statuses `pending`, `running` and `waiting`.

### `hooks/colour.ts`

- `type BarColour = 'lavender' | 'heat'`; `HEAT` (three stops: `#ffb020`, `#ff6a2b`, `#e0393e`); `COLOUR_KEY = 'barColour'`; `DEFAULT_COLOUR = 'lavender'`.
- `readBarColour($) → BarColour`: `heat` only; anything else, or a read error, is lavender.
- `setBarColour($, to: BarColour | 'toggle') → BarColour`: writes `$.store`, then `$.ui.invalidate('ui.render')` (a store write does not redraw by itself).
- `heatTrack(svg, width, build, buildInk)` and `solidColour(colour, lavender, finished)`: the track colouring used by `bar.ts`.

### `hooks/cost.ts` (pure)

- Price table dated `PRICES_DATED = '2026-11-12'` (comment names the source). `PRICES` (USD per million: `input`, `output`, `cacheWrite` at the 1 h rate, `cacheRead`) keyed by normalised id; `HAIKU_55_LARGE`, `HAIKU_TIER_TOKENS = 100_000`; `FAMILY_DEFAULT`; `UNKNOWN_DEFAULT = 'claude-opus-5-5'`.
- `normalizeModelId(id)`: lower case, trailing `[...]` and `-YYYYMMDD` dropped.
- `priceIdFor(id)`: exact id, else family by substring (fable, opus, sonnet, haiku) → its default, else Opus 5.5. `priceFor(id) → Price`.
- `requestCost(usage, modelId) → USD`: missing or bad counts are 0. Haiku 5.5 uses `HAIKU_55_LARGE` when `input + cacheRead + cacheWrite > 100_000`.
- `formatCost(usd)`: `$0.42` (2 decimals); `<$0.01` above 0 and below a cent; `$0.00` for 0 or bad input. The UI adds "est.".

### `hooks/command.ts`

- `COMMAND = 'isaya-progress'`, `COMMAND_SPEC` (immediate), `registerCommand($)`, `HELP_TEXT`, `TEXT`, `normalize(args)`, `clearFinished($) → 'cleared' | 'running' | 'none'`, `runOption($, args) → text`, `onCommand` (command.run hook).
- Options: none = `togglePanel`; `open`; `close`; `clear`, which on a running build answers `TEXT.running` and changes nothing.

### `hooks/ember.ts` (pure)

- `EMBER_GRID` (12 x 10: `f` tip, `o` body, `e` eye); `FAMILY_COLOURS`; `EYE_COLOUR = '#1a1918'`; `TIER_PX` (light 1.3, medium 1.7, careful 2.1, heavy 2.5, fable 2.5); `UNKNOWN_OPACITY = 0.6`; `CARD_BG = '#232220'`.
- `modelFamily(id) → 'haiku'|'sonnet'|'opus'|'fable'|undefined` (substring, any case); `tierOf(tier) → Tier` (unknown = medium).
- `emberColours(model) → { body, tip, isKnown }`. An unknown model gets Opus colours.
- `emberSvg(model, tier, scale = 1) → string`. Cell px = `TIER_PX[tier] x scale`, so width = 12 x px and height = 10 x px. It uses crispEdges and a CSS bob that stops under `prefers-reduced-motion`. An unknown model's group has `opacity="0.6"`. No `alt`: the caller's Svg gives it.
- `emberGlyph(model, tier) → { char: '▴' | '▲', color }`.
  - `▴` for light and medium; `▲` for careful, heavy and fable.
  - `color` is the body colour. For an unknown model it is the Opus body blended 60 % over `CARD_BG` (`#a74427`).
- `blend(fg, bg, alpha) → '#rrggbb'`.

### `hooks/register.ts`

- session.start: `next(e)` first, then `registerTools`, `registerCommand`, `armClocks`, `reconcileHelpers`.
- `tool.call` progress → `onProgressCall`; `tool.call` step → `onStepCall`; `tool.call` (every tool) → `onAnyToolCall` (nudge.ts, with `.catch` passing on); `command.run` isaya-progress → `onCommand`; `ui.close` → `onUiClose` (with `.catch` passing on).
- `agent.spawn` → `onAgentSpawn` and `turn.complete` → `onTurnComplete` (each catches its own errors; `.catch` passing on, replay-safe); `turn.step` → `onTurnStep` (streams: no `.catch`).
- `ui.render` AbovePrompt → `onBandRender` (bar.ts); `ui.render` Pane `isaya-progress` → `onPanelRender` (panel.ts). Both only draw.

### `hooks/panel.ts`

- Pure Svg builders (ported from the mockup generator, same pixel values): `panelWidth(bodyColumns)` = `max(240, min(900, cols * 8 - 8))`, `header`, `card`, `planned`, `finishedLine`, `chip`, `segs` (heat gradient, unique id per Svg; too many segments fall back to one strip), `weightedStrip`, `emberAt`, `fit`, `label`, `t`, `formatTokens`, `totalTokens`, `cardData`, `cardMeta`. `cardData.step` = the 1-based plan step (`taskIndex + 1`) when the helper matches a plan task, else undefined; `card` and `cardMeta` put it first on the second line (`3 · careful · opus · high`; desktop: bold mono, dim dot), never in the title. Every card Svg is H + 6 px tall (the gap is drawn in).
- Also pure: `PANEL_COLORS`, `shortModel`, `formatContext`, `helperTitle`, `totalCost`, `orderHelpers`, `plannedRows`, `plannedMeta`, `tagStyle`, `stepShares`, `stepStates` (a finished helper's unreported steps are `unreported`), `stepsUnreported`, `taskStates`, `textStrip`, texts `EMPTY_TEXT`, `FINISHED_TEXT`, `FALLBACK_TEXT`, `UNREPORTED_TEXT` (`steps not reported`). `segs` draws an `unreported` segment as a hollow pill (stroke `dim`); `cardData.unreported` makes `card` and the terminal card show `UNREPORTED_TEXT` when the helper left no note (its own note wins: it may say why).

### `hooks/agents.ts` (brief) and `hooks/nudge.ts`

- `STEP_BRIEF`, `HELPER_TYPE`, `isIsayaHelper(subagentType)` (only `isaya-light|medium|careful|heavy|fable`, plain or `isaya-appbuilder:`-scoped), `withStepBrief(e)`: appends `STEP_BRIEF` to a new top-level spawn of those helpers whose prompt does not carry `STEP_BRIEF_MARK` yet (a brief that only names the tool still gets the rule); resumes, nested helpers and other agents come back as the same object. `onAgentSpawn` passes `withStepBrief(e)` to `next`.
- `NUDGE_EVERY = 8`, `countCall(agentId, tool)` (a step call resets to 0), `resetCount(agentId)` (also called by `onStepCall`, so the reset holds whatever order the hooks run in), `nudgeText(row, k)`, `resetNudges()`, `onAnyToolCall`: `next(e)` first; for a helper with a row, running, no steps or done < total, at every 8th quiet call appends one line to the result's `context`. Never for the main session, an agent with no row, a deny; any error returns the result untouched. Counts live in a Map (lost on reload: harmless).
- `drawPanel(ui, build | null, helpers, { cols, desktop, now, onClear, collapse?, onToggle? }) → tree`. Desktop: header Svg (W x 108), finished line Svg and Clear (finished build), `Running · n` Text, `▾/▸ Finished · n` and `▾/▸ Planned · n` plain Buttons (press → `onToggle`), card Svgs (W x 84), planned Svgs (W x 58). Terminal: Text lines only (title [state], `tier · model · effort · ctx · cost · time`, `d/t · note`, block strip). Null build = the empty state.
- `onPanelRender` (ui.render Pane `isaya-progress`): reads build, helpers and the fold flags only; any error answers one plain `Text`. Clear press → `clearFinished`; section head press → `togglePanelGroup` (state.ts).
