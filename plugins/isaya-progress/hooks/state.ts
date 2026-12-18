// state: the build and its helpers, as data and rules.
//
// $.state (this session, held by the engine; a write redraws whatever read it):
//   build    the build the main session reports with the progress tool, or null
//   helpers  the helpers (subagents) of that build, in the order first seen
//   panel    which panel groups (Finished, Planned) the person folded
//
// The pure functions at the top take values and return new values; they never
// throw, never touch `$`, and never put `undefined` into a value (optional
// fields are left out). The `$` functions at the bottom read and write the
// two keys with compare-and-set, so parallel writers (helpers calling `step`,
// the agent hooks) never lose each other's changes.
//
// Rules the engine holds us to: every $.state ref is written inline as a
// literal `{ plugin, key }` in the $.state call itself (the validator refused
// a shared module-level ref const here), only this module touches the two
// keys, and every key is declared in types/index.d.ts. Other modules read and
// write through the functions below.

import type { EngineInterface } from 'claude-code'
import type { Build, Helper, HelperSteps, PanelPrefs, Task } from '../types'

/** A finished build stays on the bar this long (DONE), then the bar goes. */
export const DONE_MS = 15 * 60_000

/** Caps that keep one bad report from filling the state. */
export const MAX_TASKS = 200
export const MAX_HELPERS = 200
const MAX_TITLE = 200
const MAX_PHASE = 40
const MAX_TIER = 40
const MAX_NOTE = 120
const MAX_COUNT = 1_000_000

/** Title of a build reported without one. */
export const DEFAULT_TITLE = 'Build'
/** Phase of a build reported without one. */
export const DEFAULT_PHASE = 'plan'

// ---------------------------------------------------------------- input

/** A progress report, cleaned: only fields the caller gave, each valid. */
export type ProgressInput = {
  title?: string
  total?: number
  tasks?: Task[]
  phase?: string
  /** Tasks accepted so far. */
  done?: number
  finished?: boolean
}

/** A whole, non-negative count from a number or a numeric string; undefined otherwise. */
export function toCount(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : Number.NaN
  if (!Number.isFinite(n)) return undefined
  return Math.min(MAX_COUNT, Math.max(0, Math.floor(n)))
}

/** Trimmed text, cut to `max`; undefined when not a string or empty. */
function toText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t === '' ? undefined : t.slice(0, max)
}

/**
 * The planned tasks, cleaned; undefined when `v` is not an array.
 * An entry may be a title string or `{ title, tier, waitsFor }`; a missing
 * title becomes "Task n" (so later task numbers keep their place). `waitsFor`
 * keeps only whole numbers naming another task of the list (1-based).
 */
export function cleanTasks(v: unknown): Task[] | undefined {
  if (!Array.isArray(v)) return undefined
  const list = v.slice(0, MAX_TASKS)
  const n = list.length
  return list.map((entry, i) => {
    const o = typeof entry === 'object' && entry !== null ? (entry as { title?: unknown; tier?: unknown; waitsFor?: unknown }) : {}
    const title = toText(typeof entry === 'string' ? entry : o.title, MAX_TITLE) ?? `Task ${i + 1}`
    const task: Task = { title }
    const tier = toText(o.tier, MAX_TIER)
    if (tier !== undefined) task.tier = tier
    if (Array.isArray(o.waitsFor)) {
      const waits: number[] = []
      for (const w of o.waitsFor) {
        const k = toCount(w)
        if (k !== undefined && k >= 1 && k <= n && k !== i + 1 && !waits.includes(k)) waits.push(k)
      }
      if (waits.length > 0) task.waitsFor = waits
    }
    return task
  })
}

/** Reads a progress report from the tool's arguments. Wrong-typed fields are left out. */
export function readProgressInput(raw: unknown): ProgressInput {
  const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const input: ProgressInput = {}
  const title = toText(o.title, MAX_TITLE)
  if (title !== undefined) input.title = title
  const total = toCount(o.total)
  if (total !== undefined) input.total = total
  const tasks = cleanTasks(o.tasks)
  if (tasks !== undefined) input.tasks = tasks
  const phase = toText(o.phase, MAX_PHASE)
  if (phase !== undefined) input.phase = phase
  const done = toCount(o.done)
  if (done !== undefined) input.done = done
  if (typeof o.finished === 'boolean') input.finished = o.finished
  return input
}

/** True when the report names nothing (every field missing or invalid). */
export function isEmptyInput(input: ProgressInput): boolean {
  return Object.keys(input).length === 0
}

// ---------------------------------------------------------------- the build

function copyTasks(tasks: readonly Task[]): Task[] {
  return tasks.map(t => {
    const c: Task = { title: t.title }
    if (t.tier !== undefined) c.tier = t.tier
    if (t.waitsFor !== undefined) c.waitsFor = [...t.waitsFor]
    return c
  })
}

/** A key no earlier build of this session has. */
function newKey(now: number, prev: string | undefined): string {
  const key = `b${now.toString(36)}`
  return key === prev ? `${key}x` : key
}

/**
 * Whether a report starts a new build instead of changing the current one:
 * there is no build, or the current one is finished and the report brings a
 * new title or a new plan (tasks).
 */
export function startsNewBuild(build: Build | null, input: ProgressInput): boolean {
  if (build === null) return true
  if (!build.finished) return false
  return (input.title !== undefined && input.title !== build.title) || input.tasks !== undefined
}

/**
 * The build after a progress report.
 * - Fields left out keep their value.
 * - A new build (see startsNewBuild) gets a new key; its helpers are the
 *   caller's to clear. Its title defaults to "Build", its phase to "plan".
 * - `total` defaults to the number of tasks when tasks are given; `accepted`
 *   is always kept within 0..total.
 * - `finished: true` sets `finishedAt` once. Finished is final for a build:
 *   `finished: false` does not reopen it.
 * - A report on a hidden running build shows it again.
 */
export function mergeProgress(build: Build | null, input: ProgressInput, now: number): Build {
  const fresh = startsNewBuild(build, input)
  const cur: Build =
    fresh || build === null
      ? {
          key: newKey(now, build?.key),
          title: DEFAULT_TITLE,
          total: 0,
          tasks: [],
          phase: DEFAULT_PHASE,
          accepted: 0,
          finished: false,
          startedAt: now,
          hidden: false,
          autoOpened: false,
          panelClosedByPerson: false,
        }
      : build

  const tasks = input.tasks !== undefined ? copyTasks(input.tasks) : copyTasks(cur.tasks)
  const total = input.total ?? (input.tasks !== undefined ? input.tasks.length : cur.total)
  const accepted = Math.min(total, input.done ?? cur.accepted)
  const finished = cur.finished || input.finished === true

  const next: Build = {
    key: cur.key,
    title: input.title ?? cur.title,
    total,
    tasks,
    phase: input.phase ?? cur.phase,
    accepted,
    finished,
    startedAt: cur.startedAt,
    hidden: cur.hidden && cur.finished, // a report on a running build shows it again
    autoOpened: cur.autoOpened,
    panelClosedByPerson: cur.panelClosedByPerson,
  }
  if (finished) next.finishedAt = cur.finishedAt ?? now
  return next
}

/** Whether the bar shows: a build exists, is not hidden, and finished less than DONE_MS ago (or runs). */
export function barVisible(build: Build | null, now: number): boolean {
  if (build === null || build.hidden) return false
  if (!build.finished || build.finishedAt === undefined) return true
  return now - build.finishedAt < DONE_MS
}

/** Whether running times or a DONE countdown still need the 30 s redraw. */
export function needsTick(build: Build | null, now: number): boolean {
  if (build === null) return false
  if (!build.finished || build.finishedAt === undefined) return true
  return now - build.finishedAt < DONE_MS
}

/** What the bar's close mark does: hide a running build, clear a finished one. */
export function closeAction(build: Build | null): 'hide' | 'clear' | 'none' {
  if (build === null) return 'none'
  return build.finished ? 'clear' : 'hide'
}

/** Work weight of a planned task by its tier (a "smarter percent"); unknown tier = medium. */
export const TIER_WEIGHT: Readonly<Record<string, number>> = { light: 1, medium: 2, careful: 3, heavy: 4, fable: 4 }
export const tierWeight = (tier: string | undefined): number => TIER_WEIGHT[(tier ?? '').toLowerCase()] ?? 2

/**
 * Shares of the build's work, 0..1, weighted by each task's tier: `done` (accepted) and `run`
 * (done + running, never past 1), plus `percent` (whole, rounded down). Free: from the plan alone.
 * The orchestrator reports how many tasks are accepted, not which: tasks whose helper finished count
 * first, then the rest of the count is filled in plan order. Running = tasks with a running helper.
 */
export function weightedShares(build: Build | null, helpers: readonly Helper[]): { done: number; run: number; percent: number } {
  // Weights only when the task list describes the whole build; otherwise (no list, or a total the
  // orchestrator changed without resending the list) count tasks.
  if (build === null || build.tasks.length === 0 || build.tasks.length !== build.total) {
    const c = counts(build, helpers)
    const done = c.total > 0 ? c.accepted / c.total : 0
    const run = c.total > 0 ? Math.min(1, done + c.running / c.total) : 0
    return { done, run, percent: build?.finished ? 100 : c.percent }
  }
  const tasks = build.tasks
  const all = tasks.reduce((s, t) => s + tierWeight(t.tier), 0)
  const want = Math.min(tasks.length, Math.min(build.accepted, build.total))
  const doneIdx = new Set<number>()
  for (const h of helpers) if (h.state === 'finished' && h.taskIndex !== undefined && h.taskIndex < tasks.length && doneIdx.size < want) doneIdx.add(h.taskIndex)
  for (let i = 0; i < tasks.length && doneIdx.size < want; i++) doneIdx.add(i)
  const runIdx = new Set<number>()
  if (!build.finished) for (const h of helpers) if (h.state === 'running' && h.taskIndex !== undefined && h.taskIndex < tasks.length && !doneIdx.has(h.taskIndex)) runIdx.add(h.taskIndex)
  const sum = (s: Set<number>): number => [...s].reduce((a, i) => a + tierWeight(tasks[i]?.tier), 0)
  const done = build.finished ? 1 : all > 0 ? sum(doneIdx) / all : 0
  const run = Math.min(1, done + (all > 0 ? sum(runIdx) / all : 0))
  return { done, run, percent: build.finished ? 100 : Math.floor(done * 100) }
}

/** The bar and panel numbers: tasks accepted of total, helpers running, percent (0..100, whole, rounded down). */
export function counts(build: Build | null, helpers: readonly Helper[]): { accepted: number; total: number; running: number; percent: number } {
  const running = helpers.filter(h => h.state === 'running').length
  if (build === null) return { accepted: 0, total: 0, running, percent: 0 }
  const total = build.total
  const accepted = Math.min(build.accepted, total)
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.floor((accepted / total) * 100))) : 0
  return { accepted, total, running, percent }
}

// ---------------------------------------------------------------- helpers

/** A title as compared: trimmed, lower case, spaces folded, trailing punctuation dropped. */
export function normTitle(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.,;:!?…]+$/u, '')
}

/** The index of the planned task whose title equals the description (normalised), or undefined. */
export function matchTask(tasks: readonly Task[], description: string): number | undefined {
  if (typeof description !== 'string') return undefined
  const want = normTitle(description)
  if (want === '') return undefined
  const i = tasks.findIndex(t => normTitle(t.title) === want)
  return i >= 0 ? i : undefined
}

/**
 * The round of a new helper with this description: 1, or one more than the
 * helpers already seen with the same description (normalised). A row of the
 * same agent (a resumed helper) does not count.
 */
export function nextRound(helpers: readonly Helper[], description: string, agentId?: string): number {
  const want = normTitle(description)
  if (want === '') return 1
  return 1 + helpers.filter(h => h.agentId !== agentId && normTitle(h.description) === want).length
}

/** A new helper row: running, round 1, description unknown ('') unless given. */
function blankHelper(agentId: string, now: number): Helper {
  return { agentId, description: '', round: 1, state: 'running', startedAt: now }
}

/** Keeps the newest MAX_HELPERS rows. */
function capped(rows: Helper[]): Helper[] {
  return rows.length > MAX_HELPERS ? rows.slice(rows.length - MAX_HELPERS) : rows
}

/**
 * A helper's own step report. Changes only that agent's row. Only agent.spawn
 * creates rows: an unknown agent (an engine fork, a nested helper) and an empty
 * id return the rows unchanged (the same array, so nothing is written).
 * - `total` left out keeps the row's total (or takes `done`); `done` left out keeps the row's.
 * - Numbers are whole and non-negative; `done` is kept within 0..total.
 * - `note` belongs to this report: left out, the row has none.
 * An empty agent id changes nothing.
 */
export function applyStep(helpers: readonly Helper[], agentId: string, step: { done?: unknown; total?: unknown; note?: unknown }, _now?: number): Helper[] {
  const i = typeof agentId === 'string' && agentId !== '' ? helpers.findIndex(h => h.agentId === agentId) : -1
  if (i < 0) return helpers as Helper[]
  const prev = helpers[i]!
  const prevSteps = prev.steps
  const doneIn = toCount(step.done) ?? prevSteps?.done ?? 0
  const total = toCount(step.total) ?? prevSteps?.total ?? doneIn
  const steps: HelperSteps = { done: Math.min(doneIn, total), total }
  const note = toText(step.note, MAX_NOTE)
  if (note !== undefined) steps.note = note
  const out = [...helpers]
  out[i] = revive({ ...prev, steps })
  return out
}

/**
 * A helper that ended a turn but works again (it waited on its own background
 * work and woke up) runs again: a step report or a new request after its end
 * means it was not done. Its last turn.complete sets the end once more.
 */
export function revive(row: Helper): Helper {
  if (row.state === 'running') return row
  const copy: Helper = { ...row, state: 'running' }
  delete copy.endedAt
  return copy
}

/** Fields a writer may set on a helper row (everything but the id). */
export type HelperPatch = Partial<Omit<Helper, 'agentId'>>

/**
 * Merges what is known of one helper into its row (the agent hooks' rule).
 * - Fields given replace the row's; fields left out (or undefined) keep it.
 * - An unknown agent gets a new row: running, round 1, description '' and
 *   startedAt = now unless the patch says otherwise.
 * - Steps are kept unless the patch carries `steps`.
 * Changes only that agent's row. An empty agent id changes nothing.
 */
export function upsertHelper(helpers: readonly Helper[], agentId: string, patch: HelperPatch, now: number): Helper[] {
  if (typeof agentId !== 'string' || agentId === '') return [...helpers]
  const i = helpers.findIndex(h => h.agentId === agentId)
  const base: Helper = i >= 0 ? helpers[i]! : blankHelper(agentId, now)
  const row: Helper = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined && k !== 'agentId') (row as Record<string, unknown>)[k] = v
  }
  if (i >= 0) {
    const out = [...helpers]
    out[i] = row
    return out
  }
  return capped([...helpers, row])
}

// ---------------------------------------------------------------- $.state

/** How often a compare-and-set write is tried before it gives up. */
const TRIES = 8

/** What an update did: the value before, the value after, whether it was written. */
export type Updated<T> = { before: T; after: T; written: boolean }

/** The current build, or null. */
export async function readBuild($: EngineInterface): Promise<Build | null> {
  const { value } = await $.state.get({ plugin: 'isaya-progress', key: 'build' })
  return value && typeof value === 'object' ? value : null
}

/** The helpers of the current build ([] when none). */
export async function readHelpers($: EngineInterface): Promise<Helper[]> {
  const { value } = await $.state.get({ plugin: 'isaya-progress', key: 'helpers' })
  return Array.isArray(value) ? value : []
}

/**
 * Changes the build with compare-and-set: reads it, applies `change`, writes
 * only if nobody wrote in between, tries again on a miss. `change` returning
 * the value it got (the same object) writes nothing. After TRIES misses it
 * gives up: `written` false, `after` = `before`.
 */
export async function updateBuild($: EngineInterface, change: (b: Build | null) => Build | null): Promise<Updated<Build | null>> {
  let before: Build | null = null
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.state.get({ plugin: 'isaya-progress', key: 'build' })
    before = value && typeof value === 'object' ? value : null
    const after = change(before)
    if (after === before) return { before, after, written: false }
    const r = await $.state.set({ plugin: 'isaya-progress', key: 'build' }, after, { ifVersion: version })
    if (r.isSet) return { before, after, written: true }
  }
  return { before, after: before, written: false }
}

/** Changes the helpers with compare-and-set (the same rules as updateBuild). */
export async function updateHelpers($: EngineInterface, change: (rows: Helper[]) => Helper[]): Promise<Updated<Helper[]>> {
  let before: Helper[] = []
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.state.get({ plugin: 'isaya-progress', key: 'helpers' })
    before = Array.isArray(value) ? value : []
    const after = change(before)
    if (after === before) return { before, after, written: false }
    const r = await $.state.set({ plugin: 'isaya-progress', key: 'helpers' }, after, { ifVersion: version })
    if (r.isSet) return { before, after, written: true }
  }
  return { before, after: before, written: false }
}

/** Both groups open. */
export const DEFAULT_PANEL: PanelPrefs = { finishedCollapsed: false, plannedCollapsed: false }

const cleanPanel = (v: unknown): PanelPrefs => {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return { finishedCollapsed: o.finishedCollapsed === true, plannedCollapsed: o.plannedCollapsed === true }
}

/** The panel's folded groups (both open when never set). */
export async function readPanel($: EngineInterface): Promise<PanelPrefs> {
  const { value } = await $.state.get({ plugin: 'isaya-progress', key: 'panel' })
  return cleanPanel(value)
}

/** Flips one group's folded flag with compare-and-set. Returns the new flags (the old ones after TRIES misses). */
export async function togglePanelGroup($: EngineInterface, group: 'finished' | 'planned'): Promise<PanelPrefs> {
  let before: PanelPrefs = DEFAULT_PANEL
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.state.get({ plugin: 'isaya-progress', key: 'panel' })
    before = cleanPanel(value)
    const after: PanelPrefs = group === 'finished' ? { ...before, finishedCollapsed: !before.finishedCollapsed } : { ...before, plannedCollapsed: !before.plannedCollapsed }
    const r = await $.state.set({ plugin: 'isaya-progress', key: 'panel' }, after, { ifVersion: version })
    if (r.isSet) return after
  }
  return before
}

/** Removes the build and its helpers. */
export async function clearAll($: EngineInterface): Promise<void> {
  await updateBuild($, () => null)
  await updateHelpers($, rows => (rows.length === 0 ? rows : []))
}
