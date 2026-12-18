// tools: tools agents can call.
// `usage` (read-only, main session and subagents) and `keepwarm` (off only,
// this session's switch only, main session only; decision 0005). Both answer JSON text: a
// registered tool's `result` must be a string; an object fails at runtime.

import type { EngineInterface, MatchedHook, ToolSpec } from 'claude-code'
import type { KeepwarmStatus, SwitchMode, SwitchValue } from '../types'
import { gatherInput } from './band.ts'
import { armKeepwarm, readKeepwarm } from './keepwarm.ts'
import { getReserveSwitch, readReserveSum } from './reserve.ts'
import { getDefault, setSwitch } from './state.ts'
import { bandModel, formatSpan } from './view.ts'
import type { BandInput, BandModel } from './view.ts'
import { windowView } from './windows.ts'
import type { WindowKind } from './windows.ts'

/** The full names the model calls: mcp__<plugin>__<name>. */
export const USAGE_TOOL = 'mcp__isaya-ember__usage'
export const KEEPWARM_TOOL = 'mcp__isaya-ember__keepwarm'

const USAGE_SPEC: ToolSpec = {
  name: 'usage',
  description:
    'iSaya Ember: usage, prompt cache and keepwarm of this session. Read-only and free (no model request). ' +
    'Returns JSON text. ' +
    'fiveHour / sevenDay: { percentUsed, percentLeft (whole numbers, they add to 100), low (under 15% left), ' +
    'resetsAt (ISO), resetsIn (e.g. "3h 24m") }, or null when no window runs or none was read yet. ' +
    'cache: { state "warm" | "cold" | "none" (none = no request yet), minutesLeft (until it goes cold), idleMinutes, ' +
    'tokens (cached prompt), contextPercent, model }. ' +
    'keepwarm (this session): { state "on" | "off" | "no-window", mode "reset" | "8h" | "12h" (null when not on; 12h is set only by the /isaya-ember warm 12h command), until (ISO), pingsSent, ' +
    'pingsPlanned (total for this run, sent included), lastPing { at, ok }, stopReason }. ' +
    'newSessionDefault: "on" | "off" (keepwarm for new sessions). ' +
    'reserve (this session, held only while keepwarm is on): { tokens, percent (of the 5H window kept for the pings), measured (false = flat start value), ' +
    'guardActive (true = tool calls and new helpers are refused until the 5H reset), totalPercentAllSessions, switch "on" | "off" }. ' +
    'Cache minutes assume a 1 h cache lifetime and all costs are estimates. ' +
    'The tool only reports: when to stop (for example no new helpers at 95% of the 5H window used) is your decision.',
  inputSchema: { type: 'object', properties: {} },
}

const KEEPWARM_SPEC: ToolSpec = {
  name: 'keepwarm',
  description:
    'iSaya Ember: turn keepwarm OFF for THIS session (main session; a subagent is refused). ' +
    'Only the person can turn keepwarm on: when it would help (a long build, a long break ahead), ask them to type ' +
    '/isaya-ember warm (until the 5H reset) or /isaya-ember warm 8h, or to press Turn on on the band. ' +
    "While on, keepwarm keeps this session's prompt cache warm while the user is away: a short ping about every 50 minutes " +
    'after the last request, each re-reading the whole conversation from the cache (cost grows with the context, estimate), ' +
    'drawn from the account-wide 5H window. "off" stops every mode (reset, 8h, 12h). ' +
    'Keepwarm can also switch itself off (the cache is gone, the 5H window is used up, API errors, the end of its time): ' +
    'check stopReason with the usage tool. ' +
    "Returns JSON text: this session's keepwarm state (the same fields as the usage tool's keepwarm), " +
    'plus refused and message when the call changed nothing.',
  inputSchema: {
    type: 'object',
    properties: { state: { type: 'string', enum: ['off'], description: '"off": keepwarm off for this session (turning it on is up to the person)' } },
    required: ['state'],
  },
}

/** Registers the tools; call from session.start. */
export async function registerTools($: EngineInterface): Promise<void> {
  await $.tool.register(USAGE_SPEC)
  await $.tool.register(KEEPWARM_SPEC)
}

// ---------------------------------------------------------------- the report

export type WindowReport = { percentUsed: number; percentLeft: number; low: boolean; resetsAt: string | null; resetsIn: string | null }

export type CacheReport = {
  state: 'warm' | 'cold' | 'none'
  minutesLeft: number | null
  idleMinutes: number | null
  tokens: number | null
  contextPercent: number | null
  model: string | null
}

export type KeepwarmReport = {
  state: 'on' | 'off' | 'no-window'
  /** While on: 'reset' (until the 5H reset), '8h' or '12h' (8 / 12 hours from the click); else null. */
  mode: SwitchMode | null
  until: string | null
  pingsSent: number
  pingsPlanned: number | null
  lastPing: { at: string; ok: boolean } | null
  stopReason: string | null
}

/** This session's keepwarm reserve (decision 0003). No entry → tokens 0, percent 0. */
export type ReserveReport = {
  tokens: number
  percent: number
  measured: boolean
  guardActive: boolean
  /** Sum of the live reserves of every keepwarm session (this one included), in % of the 5H window. */
  totalPercentAllSessions: number
  switch: 'on' | 'off'
}

export type UsageReport = {
  fiveHour: WindowReport | null
  sevenDay: WindowReport | null
  cache: CacheReport
  keepwarm: KeepwarmReport
  newSessionDefault: SwitchValue
  reserve: ReserveReport
}

/** Everything the tools and the command report, read once at `now`. `reserveSum` / `reserveSwitch`: absent when they could not be read. */
export type Snapshot = { now: number; input: BandInput; model: BandModel; status?: KeepwarmStatus; def: SwitchValue; reserveSum?: number; reserveSwitch?: 'on' | 'off' }

/** Reads this session's facts the way the band does (read-only). */
export async function takeSnapshot($: EngineInterface): Promise<Snapshot> {
  const now = await $.clock.now()
  const input = await gatherInput($, now)
  const snap: Snapshot = { now, input, model: bandModel(input, now), def: await getDefault($) }
  const status = await readKeepwarm($, input.sid)
  if (status) snap.status = status
  try {
    snap.reserveSwitch = await getReserveSwitch($)
    snap.reserveSum = await readReserveSum($, now)
  } catch {
    // The reserve figures are optional: the report shows the defaults.
  }
  return snap
}

const iso = (ms: number): string => new Date(ms).toISOString()

function windowReport(s: Snapshot, kind: WindowKind): WindowReport | null {
  const w = windowView(s.input.windows, kind, s.now)
  if (w.state === 'none') return null
  const hasReset = w.resetsAt !== undefined && w.msLeft !== undefined
  return {
    percentUsed: 100 - w.percentLeft,
    percentLeft: w.percentLeft,
    low: w.low,
    resetsAt: hasReset ? iso(w.resetsAt as number) : null,
    resetsIn: hasReset ? formatSpan(w.msLeft as number) : null,
  }
}

function cacheReport(s: Snapshot): CacheReport {
  const c = s.model.cache
  const facts = s.input.cache && s.input.cache.sid === s.input.sid ? s.input.cache : undefined
  const model = s.input.model ?? facts?.model ?? null
  if (c.state === 'none') return { state: 'none', minutesLeft: null, idleMinutes: null, tokens: null, contextPercent: null, model }
  return {
    state: c.state,
    minutesLeft: c.minutesLeft,
    idleMinutes: c.idleMinutes,
    tokens: c.tokens,
    contextPercent: c.contextPct ?? null,
    model,
  }
}

/** This session's keepwarm, as the usage tool, the keepwarm tool and /isaya-ember status report it. */
export function keepwarmReport(s: Snapshot): KeepwarmReport {
  const k = s.model.keepwarm
  return {
    state: k.state,
    mode: k.state === 'on' ? (k.mode ?? 'reset') : null,
    until: k.until !== undefined ? iso(k.until) : null,
    pingsSent: k.pingsSent,
    pingsPlanned: k.pingsPlanned ?? null,
    lastPing: k.lastReceipt ? { at: iso(k.lastReceipt.at), ok: k.lastReceipt.ok } : null,
    stopReason: s.status?.stopReason ?? null,
  }
}

/** This session's reserve, as the usage tool and /isaya-ember status report it (null-safe). */
export function reserveReport(s: Snapshot): ReserveReport {
  const r = s.input.reserve
  return {
    tokens: r ? r.tokens : 0,
    percent: r ? r.percent : 0,
    measured: r ? r.measured : false,
    guardActive: s.input.guardActive === true,
    totalPercentAllSessions: s.reserveSum ?? 0,
    switch: s.reserveSwitch ?? 'on',
  }
}

/** The usage tool's answer, as an object. */
export function usageReport(s: Snapshot): UsageReport {
  return {
    fiveHour: windowReport(s, 'five_hour'),
    sevenDay: windowReport(s, 'seven_day'),
    cache: cacheReport(s),
    keepwarm: keepwarmReport(s),
    newSessionDefault: s.def,
    reserve: reserveReport(s),
  }
}

// ---------------------------------------------------------------- hooks

/** tool.call on usage: read-only; the main session and subagents both get an answer. */
export const onUsageCall: MatchedHook<'tool.call', { tool: 'mcp__isaya-ember__usage' }> = async $ => ({
  result: JSON.stringify(usageReport(await takeSnapshot($))),
})

export const SUBAGENT_DENY = 'Keepwarm can only be switched from the main session, not from a subagent. Nothing changed.'

/** Why the tool refused "on" / "8h" (decision 0005): only the person turns keepwarm on. */
export const PERSON_ONLY_TEXT =
  'Only the person can turn keepwarm on. Nothing changed. Ask them to type /isaya-ember warm (until the 5H reset) or /isaya-ember warm 8h, or to press Turn on on the band.'

/**
 * tool.call on keepwarm: off only (decision 0005), this session's switch only,
 * main session only (`e.agentId` is set inside a subagent). "on" and "8h" are
 * refused `person-only` before anything is read or written: a prompt injection
 * cannot start pings. setSwitch is always followed by armKeepwarm.
 */
export const onKeepwarmCall: MatchedHook<'tool.call', { tool: 'mcp__isaya-ember__keepwarm' }> = async ($, e) => {
  if ((e as { agentId?: unknown }).agentId !== undefined) return { deny: SUBAGENT_DENY }
  const want = (e as { state?: unknown }).state
  if (want === 'on' || want === '8h' || want === '12h') {
    const kw = keepwarmReport(await takeSnapshot($))
    return { result: JSON.stringify({ ...kw, refused: 'person-only', message: PERSON_ONLY_TEXT }) }
  }
  if (want !== 'off') {
    const kw = keepwarmReport(await takeSnapshot($))
    return { result: JSON.stringify({ ...kw, refused: 'bad-value', message: 'state must be "off". Nothing changed.' }) }
  }
  await setSwitch($, 'off')
  await armKeepwarm($)
  return { result: JSON.stringify(keepwarmReport(await takeSnapshot($))) }
}
