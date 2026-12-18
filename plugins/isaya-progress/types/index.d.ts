// The values this mod keeps in $.state (per session, held by the engine,
// kept through a hot reload). `claude plugin validate` checks every
// $.state key the hooks name against this contract.
// Values are JSON: optional fields are left out, never set to undefined.

/** One planned task of a build. `waitsFor`: 1-based numbers of the tasks it waits for. */
export type Task = { title: string; tier?: string; waitsFor?: number[] }

/**
 * The build the main session reports with the `progress` tool.
 * - `key`: new for every build (helpers belong to the build of their time).
 * - `total`: tasks planned; `accepted`: tasks accepted so far (0..total).
 * - `phase`: as reported (plan | design | delegate | review | close, or any other text).
 * - `finished` / `finishedAt`: set once by a report with `finished: true` (ms since epoch).
 * - `hidden`: the person pressed the bar's close mark while the build ran.
 * - `autoOpened`: the panel was opened by itself for this build (once per build).
 * - `panelClosedByPerson`: the person closed the panel during this build: no auto-open.
 */
export type Build = {
  key: string
  title: string
  total: number
  tasks: Task[]
  phase: string
  accepted: number
  finished: boolean
  startedAt: number
  finishedAt?: number
  hidden: boolean
  autoOpened: boolean
  panelClosedByPerson: boolean
}

/** A helper's own steps, from its `step` calls. */
export type HelperSteps = { done: number; total: number; note?: string }

/** Where a helper's run stands. */
export type HelperState = 'running' | 'finished' | 'failed' | 'stopped'

/**
 * One helper (subagent) of the build. Filled from agent events (spawn, steps,
 * end) and the helper's own `step` calls.
 * - `description`: the Agent tool's description ('' = not known yet).
 * - `taskIndex`: 0-based index into `Build.tasks` when the description matched a title.
 * - `round`: 1 for the first helper of a description, 2 for the repeat, and so on.
 * - `contextTokens`: input side of its latest request; `costUsd`: estimate.
 */
export type Helper = {
  agentId: string
  description: string
  taskIndex?: number
  round: number
  state: HelperState
  model?: string
  effort?: string
  steps?: HelperSteps
  contextTokens?: number
  costUsd?: number
  startedAt: number
  endedAt?: number
}

/** Which panel groups the person folded (the Finished and Planned section heads). Both default to false. */
export type PanelPrefs = { finishedCollapsed: boolean; plannedCollapsed: boolean }

/** The values this mod keeps in $.state (the same shape as PluginState['isaya-progress'] below, which the validator reads as written). */
export type ProgressState = {
  /** The current build, or null when none was reported (or it was cleared). */
  build: Build | null
  /** The helpers of the current build, in the order first seen. */
  helpers: Helper[]
  /** The panel's folded groups. */
  panel: PanelPrefs
}

declare module 'claude-code' {
  interface PluginState {
    'isaya-progress': { build: Build | null; helpers: Helper[]; panel: PanelPrefs }
  }
}
