// agents: the helper rows, filled from the engine's agent events.
//
// - agent.spawn   a helper of the main session started (or woke again): its row,
//                 matched to a planned task by its description.
// - turn.step     one model request of a helper: model, effort, context size, cost.
// - turn.complete a helper's run ended: finished, stopped or failed.
// - reconcile     on the clock tick and at session start, $.agent.list() ends
//                 rows whose end we missed.
//
// Rows are created by agent.spawn only (and by the helper's own `step` tool).
// A step or end of an id with no row changes nothing: the engine's own forks
// carry ids no spawn names. Main-loop events (no agentId) are passed on untouched.
//
// Every hook passes the engine's result on unchanged and never fails an agent
// event: our part is wrapped in try/catch. The pure functions below never throw
// and return the same array when nothing changes (so nothing is written).

import type { EngineInterface, Hook } from 'claude-code'
import type { Build, Helper, HelperState } from '../types'
import { requestCost } from './cost.ts'
import type { RequestUsage } from './cost.ts'
import { STEP_TOOL } from './names.ts'
import { matchTask, nextRound, readBuild, readHelpers, revive, updateHelpers, upsertHelper } from './state.ts'

/** A description longer than this is cut. */
const MAX_DESCRIPTION = 200
/** A running row missing from $.agent.list() this long after its start is taken as ended. */
export const MISSING_MS = 60_000

// ---------------------------------------------------------------- pure rules

/** What the spawn hook knows of a started helper. */
export type SpawnInfo = { agentId: string; description: string; model?: string; isResume: boolean; now: number }

/** What one request (turn.step) tells about a helper. */
export type StepInfo = { model?: string; effort?: string; contextTokens?: number; costUsd: number }

/** turn.complete's reason as a row state. */
export function endStateOf(reason: unknown): Exclude<HelperState, 'running'> {
  if (reason === 'answer') return 'finished'
  if (reason === 'aborted') return 'stopped'
  return 'failed'
}

function cleanDescription(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, MAX_DESCRIPTION) : ''
}

function withoutEnd(row: Helper): Helper {
  if (row.endedAt === undefined) return row
  const copy = { ...row }
  delete copy.endedAt
  return copy
}

/**
 * The rows after a spawn. A new helper gets its task (description = a planned
 * title, normalised) and its round; a row the `step` tool made first is merged
 * (its steps kept). A resumed helper keeps its row (round, task, start) and runs again.
 * Spawns are recorded only while a build runs; a resume of a known row always is.
 */
export function spawnRows(rows: Helper[], build: Build | null, s: SpawnInfo): Helper[] {
  if (typeof s.agentId !== 'string' || s.agentId === '') return rows
  const i = rows.findIndex(h => h.agentId === s.agentId)
  const prev = i >= 0 ? rows[i] : undefined
  if (s.isResume && prev !== undefined) {
    const out = [...rows]
    const row: Helper = withoutEnd({ ...prev, state: 'running' })
    if (s.model) row.model = s.model
    out[i] = row
    return out
  }
  if (build === null || build.finished) return rows
  const description = cleanDescription(s.description)
  const patched = upsertHelper(rows, s.agentId, {
    description: description || prev?.description || '',
    taskIndex: matchTask(build.tasks, description),
    round: nextRound(rows, description, s.agentId),
    state: 'running',
    model: s.model || undefined,
    startedAt: prev !== undefined ? Math.min(prev.startedAt, s.now) : s.now,
  }, s.now)
  const j = patched.findIndex(h => h.agentId === s.agentId)
  if (j >= 0) patched[j] = withoutEnd(patched[j]!)
  return patched
}

/** The rows after one request of a helper: model, effort, latest context size, cost added. Unknown id: unchanged. */
export function stepRows(rows: Helper[], agentId: string, step: StepInfo): Helper[] {
  const i = rows.findIndex(h => h.agentId === agentId)
  if (i < 0) return rows
  const prev = rows[i]!
  const row: Helper = revive({ ...prev, costUsd: (prev.costUsd ?? 0) + (Number.isFinite(step.costUsd) ? step.costUsd : 0) })
  if (step.model) row.model = step.model
  if (step.effort) row.effort = step.effort
  if (step.contextTokens !== undefined && Number.isFinite(step.contextTokens)) row.contextTokens = step.contextTokens
  const out = [...rows]
  out[i] = row
  return out
}

/**
 * The rows after a helper's run ended. Unknown id: unchanged. `fallback` (the
 * turn's summed usage) prices a row no step was seen for (a reload mid-run).
 */
export function endRows(rows: Helper[], agentId: string, state: Exclude<HelperState, 'running'>, now: number, fallback?: { model?: string; costUsd: number }): Helper[] {
  const i = rows.findIndex(h => h.agentId === agentId)
  if (i < 0) return rows
  const row: Helper = { ...rows[i]!, state, endedAt: now }
  if (fallback !== undefined && row.costUsd === undefined) {
    if (Number.isFinite(fallback.costUsd)) row.costUsd = fallback.costUsd
    if (fallback.model && row.model === undefined) row.model = fallback.model
  }
  const out = [...rows]
  out[i] = row
  return out
}

/** One entry of $.agent.list(), as far as the reconcile reads it. */
export type ListedAgent = { id: string; status: string }

/**
 * Ends running rows whose end we missed: listed `completed` → finished,
 * `failed` → failed, `killed` → stopped; missing from the list MISSING_MS after
 * its start → stopped (the list drops ended subagents some time after their end,
 * so how it ended is unknown: never shown as a green `finished`).
 * Other statuses (pending, running, waiting, idle) leave the row running.
 */
export function reconcileRows(rows: Helper[], list: readonly ListedAgent[], now: number): Helper[] {
  const status = new Map<string, string>()
  for (const a of list) if (a && typeof a.id === 'string') status.set(a.id, a.status)
  let out: Helper[] | undefined
  rows.forEach((h, i) => {
    if (h.state !== 'running') return
    const s = status.get(h.agentId)
    const end: Exclude<HelperState, 'running'> | undefined =
      s === 'completed' ? 'finished'
      : s === 'failed' ? 'failed'
      : s === 'killed' ? 'stopped'
      : s === undefined && now - h.startedAt >= MISSING_MS ? 'stopped'
      : undefined
    if (end === undefined) return
    out ??= [...rows]
    out[i] = { ...h, state: end, endedAt: now }
  })
  return out ?? rows
}

// ---------------------------------------------------------------- with $

function agentOf(e: unknown): string | undefined {
  const id = (e as { agentId?: unknown }).agentId
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** Ends missed rows from $.agent.list(). Never throws; asks the list only while a row runs. */
export async function reconcileHelpers($: EngineInterface): Promise<void> {
  try {
    const rows = await readHelpers($)
    if (!rows.some(h => h.state === 'running')) return
    const list = await $.agent.list()
    const now = await $.clock.now()
    await updateHelpers($, cur => reconcileRows(cur, list, now))
  } catch {
    // The list is a safety net; the next tick tries again.
  }
}

/**
 * Added to the end of an isaya-* helper's brief. A rule in the agent file sits in
 * the system prompt and smaller models drop it; the same rule in the brief is kept.
 */
export const STEP_BRIEF_MARK = 'Step reports (for the Agents panel):'
export const STEP_BRIEF =
  '\n\n---\n' + STEP_BRIEF_MARK + ' call `' + STEP_TOOL + '` right after reading this brief ' +
  'with `total` = the number of steps in your plan and `done: 0`. Before you start step n+1, call it with ' +
  '`done: n` and a few-word `note`. Before your final report, call it with `done` = `total` ' +
  '(or the real `done` and a note why not).'

/** The five isaya-appbuilder helpers, plain or scoped by their plugin (`isaya-appbuilder:isaya-medium`); no other agent. */
export const HELPER_TYPE = /^(?:isaya-appbuilder:)?isaya-(?:light|medium|careful|heavy|fable)$/

/** True for the five isaya-* helper agents only: another plugin's or a user's own `isaya-…` agent is left alone. */
export function isIsayaHelper(subagentType: unknown): boolean {
  return typeof subagentType === 'string' && HELPER_TYPE.test(subagentType)
}

/**
 * The spawn as the engine gets it: a new top-level isaya-* helper whose brief does
 * not name the step tool gets STEP_BRIEF appended. Resumes, nested helpers and
 * other agents pass unchanged (the same object).
 */
export function withStepBrief<E extends { prompt?: unknown; subagentType?: unknown; resume?: unknown; parentAgentId?: unknown }>(e: E): E {
  if (!isIsayaHelper(e.subagentType) || e.resume !== undefined || e.parentAgentId !== undefined) return e
  // The mark, not the tool name: a brief that only names the tool still gets the rule.
  if (typeof e.prompt !== 'string' || e.prompt.includes(STEP_BRIEF_MARK)) return e
  return { ...e, prompt: e.prompt + STEP_BRIEF }
}

/** agent.spawn: the engine starts the helper first (isaya-* briefs get the step rule); then its row (main session's helpers only). */
export const onAgentSpawn: Hook<'agent.spawn'> = async ($, e, next) => {
  let ev = e
  try {
    ev = withStepBrief(e)
  } catch {
    ev = e
  }
  const started = await next(ev)
  try {
    if (started.deny !== undefined || started.agentId === undefined) return started
    if (e.parentAgentId !== undefined) return started // a helper's own subagent: not a row of the build
    const agentId = started.agentId
    const info: SpawnInfo = {
      agentId,
      description: typeof e.description === 'string' ? e.description : '',
      model: typeof started.model === 'string' ? started.model : undefined,
      isResume: e.resume !== undefined,
      now: await $.clock.now(),
    }
    const build = await readBuild($)
    await updateHelpers($, rows => spawnRows(rows, build, info))
  } catch {
    // The panel only watches: never fail a spawn.
  }
  return started
}

/** turn.step: every chunk passes untouched; then the helper's model, effort, context size and cost. */
export const onTurnStep: Hook<'turn.step'> = async function* ($, e, next) {
  const res = yield* next(e)
  try {
    const agentId = agentOf(e)
    const u = res?.usage
    if (agentId === undefined || u === null || u === undefined) return res
    const model = (typeof u.model === 'string' && u.model) || (typeof e.model === 'string' ? e.model : undefined)
    const step: StepInfo = {
      model: model || undefined,
      effort: typeof e.effort === 'string' ? e.effort : undefined,
      contextTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      costUsd: requestCost(u as RequestUsage, model),
    }
    await updateHelpers($, rows => stepRows(rows, agentId, step))
  } catch {
    // Never break a helper's request.
  }
  return res
}

/** List statuses that mean the agent is not done, though a turn of it ended. */
export const STILL_ACTIVE: ReadonlySet<string | undefined> = new Set(['pending', 'running', 'waiting'])

async function listedStatus($: EngineInterface, agentId: string): Promise<string | undefined> {
  try {
    const list = await $.agent.list()
    return list.find(a => a && a.id === agentId)?.status
  } catch {
    return undefined
  }
}

/** turn.complete: the engine first; then a helper's end (finished, stopped or failed). */
export const onTurnComplete: Hook<'turn.complete'> = async ($, e, next) => {
  const done = await next(e)
  try {
    const agentId = agentOf(e)
    if (agentId === undefined) return done
    const state = endStateOf(e.reason)
    // A helper that ends a turn to wait on its own background work is still listed as active:
    // keep it running; the 30 s reconcile ends it once the list says completed.
    if (state === 'finished' && STILL_ACTIVE.has(await listedStatus($, agentId))) return done
    const now = await $.clock.now()
    const u = e.usage
    const fallback = u ? { model: typeof u.model === 'string' ? u.model : undefined, costUsd: requestCost(u as RequestUsage, u.model) } : undefined
    await updateHelpers($, rows => endRows(rows, agentId, state, now, fallback))
  } catch {
    // Watch only.
  }
  return done
}
