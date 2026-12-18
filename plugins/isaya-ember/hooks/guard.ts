// guard: the keepwarm reserve's guard and "continue after the reset"
// (decision 0003 e, e2). One unfiltered tool.call hook and one agent.spawn
// hook decide before `next`; the decision itself is reserve.checkGuard.
// Fails open: a throw in our own check lets the call run.
//
// Store key (this session's only): `guard-stopped:<sid>` = the 5H reset
// (ms) the guard refused work until. A timer at reset + 1 min sends the
// session a "continue" prompt; keepwarm off by the user or `reserve off`
// deletes the key and cancels the timer.

import type { EngineInterface, Hook } from 'claude-code'
import { checkGuard } from './reserve.ts'
import { formatClock } from './view.ts'

/**
 * Tools the guard never refuses: agents can still read the state, ask the user, and report back.
 * Not the keepwarm tool: a refused model must not lift the guard by turning keepwarm off
 * (the person does that with /isaya-ember or the band's button).
 */
export const EXEMPT_TOOLS: readonly string[] = ['mcp__isaya-ember__usage', 'ToolSearch', 'AskUserQuestion', 'SubagentHandback']

export const GUARD_STOP_PREFIX = 'guard-stopped:'
/** The continue prompt goes this long after the 5H reset. */
export const CONTINUE_DELAY_MS = 60_000
/** A stop older than this past its reset (found at a session start) is dropped without a continue. */
export const CONTINUE_WINDOW_MS = 2 * 60 * 60 * 1000

export const SUBAGENT_GUARD_TEXT =
  'iSaya Ember reserve: the 5H window is down to what keepwarm needs. Stop here, do not retry: report what you have done and what is left to the session that started you.'
export const CONTINUE_TOAST = 'iSaya Ember: 5H reset, the reserve is lifted. Continuing.'
export const CONTINUE_PROMPT = 'iSaya Ember: the 5H window has reset and the keepwarm reserve is lifted. Continue the work you were doing when the reserve stopped you.'

export function guardStopKey(sid: string): string {
  return `${GUARD_STOP_PREFIX}${sid}`
}

/** The main loop's refusal; HH:MM is the 5H reset in local time (default: the process's offset, as the band). */
export function mainGuardText(resetsAt: number, utcOffsetMin?: number): string {
  const off = typeof utcOffsetMin === 'number' ? utcOffsetMin : -new Date(resetsAt).getTimezoneOffset()
  return `iSaya Ember reserve: the 5H window is down to what keepwarm needs. Stop here, do not retry, tell the user. Work goes on after the 5H reset at ${formatClock(resetsAt, off)}: Ember will send "continue" then.`
}

export function isExempt(tool: unknown): boolean {
  return typeof tool === 'string' && EXEMPT_TOOLS.includes(tool)
}

/** A stored stop: a finite positive number, else undefined. */
export function parseStop(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined
}

// ---------------------------------------------------------------- continue timer (per process)

type Armed = { resetsAt: number; cancel: () => void }
/** One continue timer per session id. */
const armed = new Map<string, Armed>()
/** Fires in progress (test helper waits on them). */
const firing = new Set<Promise<void>>()

function cancelArmed(sid: string): void {
  const a = armed.get(sid)
  if (!a) return
  armed.delete(sid)
  try {
    a.cancel()
  } catch {
    // A timer already gone is fine.
  }
}

/** Arms (or keeps) this session's one continue timer for `resetsAt`. */
function armContinue($: EngineInterface, sid: string, resetsAt: number, now: number): void {
  const cur = armed.get(sid)
  if (cur && cur.resetsAt === resetsAt) return
  cancelArmed(sid)
  const t = $.clock.after(Math.max(0, resetsAt + CONTINUE_DELAY_MS - now), () => {
    const a = armed.get(sid)
    if (a && a.resetsAt === resetsAt) armed.delete(sid)
    const p = fireContinue($, sid).catch(() => undefined)
    firing.add(p)
    void p.finally(() => firing.delete(p))
  })
  armed.set(sid, { resetsAt, cancel: () => t.cancel() })
}

/**
 * The timer's body. Only in the session it was armed for, only while the key
 * is still set. The key is deleted before the prompt is sent, so a reload
 * meanwhile cannot send it twice. Past the reset by more than
 * CONTINUE_WINDOW_MS: delete only. Never throws.
 */
async function fireContinue($: EngineInterface, sid: string): Promise<void> {
  if ((await $.session.id()) !== sid) return // /clear or /resume moved this process on: not ours to touch
  const key = guardStopKey(sid)
  const raw = await $.store.get(key)
  const resetsAt = parseStop(raw)
  if (resetsAt === undefined) {
    if (raw !== undefined) await $.store.delete(key)
    return
  }
  const now = await $.clock.now()
  if (now < resetsAt) {
    armContinue($, sid, resetsAt, now) // early (clock moved): wait for the reset
    return
  }
  await $.store.delete(key)
  if (now - resetsAt > CONTINUE_WINDOW_MS) return
  try {
    $.ui.toast(CONTINUE_TOAST)
  } catch {
    // The toast is optional.
  }
  // Not awaited: it resolves when the turn starts (the session may be busy).
  void Promise.resolve()
    .then(() => $.prompt.submit({ text: CONTINUE_PROMPT }))
    .catch(() => undefined)
}

/** Records a refusal in this session: stores the reset once and arms one timer. Never throws. */
export async function noteGuardStop($: EngineInterface, resetsAt: number): Promise<void> {
  try {
    const sid = await $.session.id()
    const cur = armed.get(sid)
    if (cur && cur.resetsAt === resetsAt) return // already stored and armed
    const key = guardStopKey(sid)
    if (parseStop(await $.store.get(key)) !== resetsAt) await $.store.set(key, resetsAt)
    armContinue($, sid, resetsAt, await $.clock.now())
  } catch {
    // Bookkeeping never holds up the refusal.
  }
}

/** The user took over (keepwarm switched off, or `reserve off`): this session's key and timer go. Never throws. */
export async function clearGuardStop($: EngineInterface): Promise<void> {
  try {
    const sid = await $.session.id()
    cancelArmed(sid)
    await $.store.delete(guardStopKey(sid))
  } catch {
    // Best effort.
  }
}

/**
 * session.start / classic.SessionStart: drops other ids' timers in this
 * process, then re-arms this session's from the store (timers die on a
 * reload). Rule: a stored stop arms the timer for reset + 1 min, or at once
 * when that is past; the fire then sends "continue" only when the reset is
 * less than CONTINUE_WINDOW_MS ago, else it just deletes the key. Never throws.
 */
export async function onGuardStart($: EngineInterface): Promise<void> {
  try {
    const sid = await $.session.id()
    for (const id of [...armed.keys()]) if (id !== sid) cancelArmed(id)
    const key = guardStopKey(sid)
    const raw = await $.store.get(key)
    const resetsAt = parseStop(raw)
    if (resetsAt === undefined) {
      if (raw !== undefined) await $.store.delete(key)
      return
    }
    armContinue($, sid, resetsAt, await $.clock.now())
  } catch {
    // Never holds up a session start.
  }
}

/** Test helper: forgets every timer. Never called by the engine. */
export function resetGuard(): void {
  for (const id of [...armed.keys()]) cancelArmed(id)
}

/** Test helper: resolves once no continue fire is in progress. */
export async function guardIdle(): Promise<void> {
  while (firing.size > 0) await Promise.all([...firing])
}

// ---------------------------------------------------------------- hooks

/** The refusal text when the guard is active here, else undefined. A throw in the check → undefined (the call runs). */
async function refusal($: EngineInterface, agentId: unknown): Promise<string | undefined> {
  let resetsAt: number
  try {
    const g = await checkGuard($)
    if (!g.active) return undefined
    resetsAt = g.resetsAt
  } catch {
    return undefined
  }
  await noteGuardStop($, resetsAt)
  return agentId !== undefined ? SUBAGENT_GUARD_TEXT : mainGuardText(resetsAt)
}

type ToolCallArgs = Parameters<Hook<'tool.call'>>
type SpawnArgs = Parameters<Hook<'agent.spawn'>>

/**
 * tool.call, unfiltered: decides before `next`. Exempt tools always run;
 * otherwise an active guard answers `{ deny }` and nothing beneath runs.
 * `next` is called at most once, outside any try.
 */
export async function onGuardCall($: ToolCallArgs[0], e: ToolCallArgs[1], next: ToolCallArgs[2]): Promise<Awaited<ReturnType<Hook<'tool.call'>>>> {
  if (isExempt((e as { tool?: unknown }).tool)) return next(e)
  const deny = await refusal($, (e as { agentId?: unknown }).agentId)
  if (deny !== undefined) return { deny }
  return next(e)
}

/** agent.spawn: no new subagent while the guard is active (the subagent text when spawned from inside a subagent: `parentAgentId`). */
export async function onGuardSpawn($: SpawnArgs[0], e: SpawnArgs[1], next: SpawnArgs[2]): Promise<Awaited<ReturnType<Hook<'agent.spawn'>>>> {
  const deny = await refusal($, (e as { parentAgentId?: unknown }).parentAgentId)
  if (deny !== undefined) return { deny }
  return next(e)
}
