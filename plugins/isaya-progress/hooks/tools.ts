// tools: the two tools agents call.
// - progress: the main session (the orchestrator) reports the build: plan,
//   phase, tasks accepted, finished. A helper's call is ignored.
// - step: a helper reports its own steps; only its own row changes.
// progress stays deferred (behind ToolSearch); step is listed up front in every
// agent's tool list (isDeferred: false), so a helper never has to load it first.
// Both answer one line of text: a registered tool's `result` must be a string.

import type { EngineInterface, MatchedHook, ToolSpec } from 'claude-code'
import type { Build } from '../types'
import { armClocks } from './clocks.ts'
import { applyStep, isEmptyInput, mergeProgress, readProgressInput, updateBuild, updateHelpers } from './state.ts'
import { autoOpenPanel } from './visibility.ts'
import { resetCount } from './nudge.ts'

/** The full names the model calls (kept in names.ts, a leaf module). */
export { PROGRESS_TOOL, STEP_TOOL } from './names.ts'

export const PROGRESS_SPEC: ToolSpec = {
  name: 'progress',
  description:
    'iSaya Progress: report the build you orchestrate, for the progress bar and the Agents panel. ' +
    'Main session only: a call from a helper (subagent) is ignored. ' +
    'Send the plan once: title and tasks. Each task title must equal the description you give the Agent tool ' +
    'when you start its helper: that is how the panel matches helpers to tasks (a second helper with the same ' +
    'description is round 2). tier: light | medium | careful | heavy | fable. waitsFor: 1-based numbers of the tasks it waits for. ' +
    'Then report only what changed: phase (plan | design | delegate | review | close), done (tasks accepted so far), ' +
    'finished: true when the build is done. Fields left out keep their value; total defaults to the number of tasks. ' +
    'After a finished build, a report with a new title or new tasks starts a new build. ' +
    'Helpers report their own steps with mcp__isaya-progress__step (always in their tool list; ' +
    'the five isaya-appbuilder helpers get the reporting rule added to their brief). Returns one line of text.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'The build title' },
      total: { type: 'integer', minimum: 0, description: 'Tasks planned (default: the number of tasks)' },
      tasks: {
        type: 'array',
        description: 'The plan, in order. Each title equals the Agent tool description of its helper.',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            tier: { type: 'string', description: 'light | medium | careful | heavy | fable' },
            waitsFor: { type: 'array', items: { type: 'integer', minimum: 1 }, description: '1-based task numbers' },
          },
          required: ['title'],
        },
      },
      phase: { type: 'string', description: 'plan | design | delegate | review | close' },
      done: { type: 'integer', minimum: 0, description: 'Tasks accepted so far' },
      finished: { type: 'boolean', description: 'true when the build is done' },
    },
  },
}

/** step is not deferred: a tool behind ToolSearch is one more thing a helper must remember. */
export const STEP_SPEC: ToolSpec & { isDeferred: boolean } = {
  name: 'step',
  description:
    'iSaya Progress: a helper (subagent) reports its own steps for the Agents panel. ' +
    'Right after reading your brief, call it with total = your plan\'s step count and done: 0. ' +
    'Before you start step n+1, call it with done: n and a few-word note. Before your final report, ' +
    'send done = total (or the real done and a note why not). Only your own row changes. ' +
    'Your task is known by your Agent tool description, which equals the task title in the plan. ' +
    'From the main session it is ignored (the main session uses mcp__isaya-progress__progress). Returns one line of text.',
  inputSchema: {
    type: 'object',
    properties: {
      done: { type: 'integer', minimum: 0, description: 'Steps finished' },
      total: { type: 'integer', minimum: 0, description: 'Steps planned' },
      note: { type: 'string', description: 'A few words on the step just finished' },
    },
    required: ['done', 'total'],
  },
  isDeferred: false,
}

/** Registers both tools (progress deferred, step listed up front); call from session.start. */
export async function registerTools($: EngineInterface): Promise<void> {
  await $.tool.register(PROGRESS_SPEC)
  await $.tool.register(STEP_SPEC)
}

export const PROGRESS_FROM_HELPER = 'ignored: only the main session reports progress'
export const STEP_FROM_MAIN = 'ignored: step is for helpers'
export const NOTHING_TO_REPORT = 'ignored: nothing to report (send title and tasks to start a build)'
export const NO_BUILD_TO_UPDATE = 'ignored: no build running (send title and tasks to start one)'
export const BUSY = 'not saved: the state was busy, try again'

/** The agent that called, or undefined for the main session. */
function callerOf(e: unknown): string | undefined {
  const id = (e as { agentId?: unknown }).agentId
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** One line on a build: title, phase, accepted of total, finished. */
export function summary(b: Build, isNew: boolean): string {
  const parts = [`progress: "${b.title}"`, b.phase, `${b.accepted}/${b.total} accepted`]
  if (b.finished) parts.push('finished')
  if (isNew) parts.push('new build')
  return parts.join(' · ')
}

/**
 * tool.call on progress. Main session only. Merges the report into the build
 * (compare-and-set), clears the helpers when a new build starts, opens the
 * panel by itself on the first plan report of a build, and re-arms the clocks.
 */
export const onProgressCall: MatchedHook<'tool.call', { tool: 'mcp__isaya-progress__progress' }> = async ($, e) => {
  if (callerOf(e) !== undefined) return { result: PROGRESS_FROM_HELPER }
  try {
    const input = readProgressInput(e)
    const now = await $.clock.now()
    let open = false as boolean
    let noStart = false
    const r = await updateBuild($, b => {
      open = false
      noStart = false
      if (isEmptyInput(input)) return b // nothing to change (and nothing to start from)
      // With no build, only a plan (a title or tasks) starts one: a lone `finished` or `done` is ignored.
      if (b === null && input.title === undefined && input.tasks === undefined) {
        noStart = true
        return b
      }
      const next = mergeProgress(b, input, now)
      if (input.tasks !== undefined && input.tasks.length > 0 && !next.autoOpened && !next.panelClosedByPerson) {
        next.autoOpened = true // in the same write: two quick reports open it once
        open = true
      }
      return next
    })
    const after = r.after
    if (isEmptyInput(input)) return { result: after === null ? NOTHING_TO_REPORT : summary(after, false) }
    if (noStart) return { result: NO_BUILD_TO_UPDATE }
    if (!r.written || after === null) return { result: BUSY }
    const isNew = r.before === null || r.before.key !== after.key
    if (isNew) await updateHelpers($, rows => (rows.length === 0 ? rows : []))
    if (open) autoOpenPanel($)
    await armClocks($)
    return { result: summary(after, isNew) }
  } catch {
    return { result: 'progress: not saved (an error); nothing changed' }
  }
}

/** The step tool's answer: the count, then the next moment to report. */
export function stepReply(s: { done: number; total: number } | undefined): string {
  if (!s) return 'step: saved'
  const head = `step: ${s.done}/${s.total}`
  if (s.total <= 0) return head
  if (s.done >= s.total) return `${head} · all steps reported`
  const when = s.done + 1 >= s.total ? 'before your final report' : `before you start step ${s.done + 2}`
  return `${head} · next: call step with done: ${s.done + 1} ${when}`
}

/** tool.call on step. Helpers only; changes the caller's row and no other. */
export const onStepCall: MatchedHook<'tool.call', { tool: 'mcp__isaya-progress__step' }> = async ($, e) => {
  const agentId = callerOf(e)
  if (agentId === undefined) return { result: STEP_FROM_MAIN }
  resetCount(agentId) // the reminder's count starts over, whatever order the tool.call hooks run in
  try {
    const now = await $.clock.now()
    const a = e as { done?: unknown; total?: unknown; note?: unknown }
    let known = true
    const r = await updateHelpers($, rows => {
      known = rows.some(h => h.agentId === agentId) // only agent.spawn creates rows (nested helpers are not shown)
      return known ? applyStep(rows, agentId, { done: a.done, total: a.total, note: a.note }, now) : rows
    })
    if (!known) return { result: 'ignored: not a helper of this build' }
    if (!r.written) return { result: BUSY }
    const row = r.after.find(h => h.agentId === agentId)
    const s = row?.steps
    return { result: stepReply(s) }
  } catch {
    return { result: 'step: not saved (an error); nothing changed' }
  }
}
