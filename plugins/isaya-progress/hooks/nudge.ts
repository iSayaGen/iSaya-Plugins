// nudge: a short reminder to a helper that has gone quiet on its step reports.
//
// Every tool call of a helper of the build is counted (in memory, per agent).
// A `step` call resets its count. After NUDGE_EVERY calls without one, and
// again every NUDGE_EVERY calls after that, the tool's result carries one
// line of context the helper reads after the result (the person never sees it):
// - no plan reported yet  → report your plan now;
// - done < total          → you reported done/total k calls ago, report if a step finished.
// Never for the main session, a nested helper (no row), a finished plan or a denied call.
//
// The count lives in a Map, not in $.state: a write on every tool call would
// fight the `step` tool's compare-and-set. A hot reload forgets it; harmless.

import type { EngineInterface, Hook } from 'claude-code'
import type { Helper } from '../types'
import { readHelpers } from './state.ts'
import { STEP_TOOL } from './names.ts'

/** Tool calls without a step report before the first reminder (and between reminders). */
export const NUDGE_EVERY = 8
/** More agents than this in the Map: start over (a long session's ended helpers). */
const MAX_TRACKED = 500

const counts = new Map<string, number>()

/** Forgets every count (tests, and a new build if wanted). */
export function resetNudges(): void {
  counts.clear()
}

/** The reminder for a helper's row after `k` quiet calls, or undefined when none is due. */
export function nudgeText(row: Helper | undefined, k: number): string | undefined {
  if (row === undefined || row.state !== 'running') return undefined
  if (k < NUDGE_EVERY || k % NUDGE_EVERY !== 0) return undefined
  const s = row.steps
  if (s === undefined || !Number.isFinite(s.total) || s.total <= 0) {
    return `Step reports: you have not reported your plan yet. Call ${STEP_TOOL} now with total = your plan's step count and done = the steps already finished.`
  }
  if (s.done >= s.total) return undefined
  return `Step reports: you reported step ${s.done}/${s.total} ${k} tool calls ago. If a step has finished since, call ${STEP_TOOL} now with done and a few-word note.`
}

/** A step report of `agentId`: its quiet count starts over (called by the step tool itself, whatever the hook order). */
export function resetCount(agentId: string): void {
  if (typeof agentId === 'string' && agentId !== '') counts.set(agentId, 0)
}

/** Counts one call of `agentId`; a step call resets. Returns the count since its last step call. */
export function countCall(agentId: string, tool: unknown): number {
  if (tool === STEP_TOOL) {
    counts.set(agentId, 0)
    return 0
  }
  if (counts.size > MAX_TRACKED && !counts.has(agentId)) counts.clear()
  const k = (counts.get(agentId) ?? 0) + 1
  counts.set(agentId, k)
  return k
}

/** tool.call on every tool: passes the call on; for a quiet helper, adds the reminder to its result. */
export const onAnyToolCall: Hook<'tool.call'> = async ($: EngineInterface, e, next) => {
  const res = await next(e)
  try {
    const agentId = (e as { agentId?: unknown }).agentId
    if (typeof agentId !== 'string' || agentId === '') return res // the main session
    const k = countCall(agentId, (e as { tool?: unknown }).tool)
    if (k < NUDGE_EVERY || k % NUDGE_EVERY !== 0) return res // the common case: no state read
    if (res === undefined || res === null || (res as { deny?: unknown }).deny !== undefined) return res
    const row = (await readHelpers($)).find(h => h.agentId === agentId)
    const text = nudgeText(row, k)
    if (text === undefined) return res
    const prev = Array.isArray((res as { context?: unknown }).context) ? ((res as { context: readonly string[] }).context) : []
    return { ...res, context: [...prev, text] } as typeof res
  } catch {
    return res // a reminder is never worth failing a tool call
  }
}
