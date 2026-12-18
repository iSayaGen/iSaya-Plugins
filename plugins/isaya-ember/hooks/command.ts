// command: /isaya-ember. Options: warm, warm 8h, warm 12h, warm off, status, reserve on|off, default on|off.
// warm / warm 8h / warm 12h / warm off / reserve on|off change this session only; default changes new
// sessions only. Replies are short: a plugin command's text also reaches the model.

import type { CommandSpec, EngineInterface, MatchedHook } from 'claude-code'
import { clearGuardStop } from './guard.ts'
import { armKeepwarm, currentPeriodMs, queueReserve, syncOwnReserve } from './keepwarm.ts'
import { getReserveSwitch, setReserveSwitch } from './reserve.ts'
import { getSwitch, isTimed, modeOf, setDefault, setSwitch } from './state.ts'
import { keepwarmReport, reserveReport, takeSnapshot } from './tools.ts'
import type { Snapshot } from './tools.ts'
import type { MeterModel } from './view.ts'

export const COMMAND = 'isaya-ember'

const SPEC: CommandSpec = {
  name: 'isaya-ember',
  description: 'iSaya Ember: keepwarm for this session, status, keepwarm reserve, keepwarm default for new sessions',
  argumentHint: '[warm | warm 8h | warm 12h | warm off | status | reserve on | reserve off | default on | default off]',
  // Runs at once, even mid-turn, so the switch works during a long build.
  immediate: true,
}

/** Registers /isaya-ember; call from session.start. */
export async function registerCommand($: EngineInterface): Promise<void> {
  await $.command.register(SPEC)
}

export const HELP_TEXT = [
  '/isaya-ember options:',
  '  warm          keepwarm on for this session, until the 5H reset',
  '  warm 8h       keepwarm on for this session for 8 hours, across the 5H reset',
  '  warm 12h      keepwarm on for this session for 12 hours, across the 5H reset',
  '  warm off      keepwarm off for this session (8h and 12h included)',
  '  status        5H / 7D left, cache, keepwarm, reserve, new-session default',
  '  reserve on    keepwarm keeps a 5H reserve for its pings in this session (default)',
  '  reserve off   no reserve and no guard in this session',
  '  default on    new sessions start with keepwarm on',
  '  default off   new sessions start with keepwarm off',
].join('\n')

/** The option as typed: trimmed, lower case, spaces folded. */
export function normalize(args: string): string {
  return args.trim().toLowerCase().replace(/\s+/g, ' ')
}

function meterLine(m: MeterModel): string {
  if (m.state === 'none') return `${m.name} no window`
  const reset = m.resetText ? ` · resets in ${m.resetText}${m.resetClock ? ` (${m.resetClock})` : ''}` : ''
  return `${m.name} ${m.leftText}${m.low ? ' (low)' : ''}${reset}`
}

/** The status reply: a few short lines from one snapshot. */
export function statusText(s: Snapshot): string {
  const lines = [meterLine(s.model.fiveHour), meterLine(s.model.sevenDay)]

  const c = s.model.cache
  if (c.state === 'none') lines.push('Cache none yet (no request in this session)')
  else if (c.state === 'warm') lines.push(`Cache warm · ${c.minutesLeft}m left · idle ${c.idleText} (est.)`)
  else lines.push(`Cache cold · idle ${c.idleText}`)

  const k = s.model.keepwarm
  const kr = keepwarmReport(s)
  const parts = [k.state === 'on' ? `Keepwarm ${k.mode !== undefined && k.mode !== 'reset' ? k.mode : 'on'} until ${k.untilText}` : k.state === 'no-window' ? 'Keepwarm off (no 5H window)' : 'Keepwarm off']
  if (k.pingsSent > 0 || k.pingsPlanned !== undefined) parts.push(`pings ${k.pingsSent}${k.pingsPlanned !== undefined ? ` of ${k.pingsPlanned}` : ''}`)
  if (k.lastReceipt) parts.push(`last ping ${k.lastReceipt.atText} ${k.lastReceipt.ok ? 'ok' : 'cache gone'}`)
  if (kr.stopReason && k.state !== 'on') parts.push(`stopped: ${kr.stopReason}`)
  lines.push(parts.join(' · '))

  const rl = reserveLine(s)
  if (rl !== undefined) lines.push(rl)

  lines.push(`New sessions: keepwarm ${s.def}`)
  return lines.join('\n')
}

/** The reserve line: only when keepwarm is on or the reserve switch is off (a reserve exists only while keepwarm is on). */
export function reserveLine(s: Snapshot): string | undefined {
  const r = reserveReport(s)
  if (r.switch === 'off') return 'Reserve off for this session (no guard)'
  if (s.model.keepwarm.state !== 'on') return undefined
  const parts = [s.model.reserve ? s.model.reserve.label : 'No reserve held', `all sessions ${r.totalPercentAllSessions}%`]
  if (r.guardActive) {
    const f = s.model.fiveHour
    parts.push(`guard on: tool calls refused until ${f.state === 'open' && f.resetClock ? f.resetClock : 'the 5H reset'}`)
  }
  return parts.join(' · ')
}

export const RESERVE_USAGE = 'Usage: /isaya-ember reserve on | reserve off'

/** Runs one option and returns the reply text. Changes only this session's switch, or the new-session default. */
export async function runOption($: EngineInterface, args: string): Promise<string> {
  const opt = normalize(args)
  switch (opt) {
    case 'warm': {
      const before = await getSwitch($)
      const res = await setSwitch($, 'on')
      await armKeepwarm($) // every setSwitch caller re-arms (or stops) the engine
      if (!res.ok) {
        if (before.state === 'on' && isTimed(modeOf(before))) return 'Keepwarm needs a running 5H window to go back to the 5H reset: it is off now.'
        return before.state === 'on' ? 'Keepwarm needs a running 5H window: nothing changed.' : 'Keepwarm needs a running 5H window: it stays off.'
      }
      const k = (await takeSnapshot($)).model.keepwarm
      return `Keepwarm on for this session until ${k.untilText ?? 'the 5H reset'}. A ping about every ${intervalText(currentPeriodMs())}, each re-reads this conversation from cache (cost grows with the context, est.).`
    }
    case 'warm 8h':
    case 'warm 12h': {
      const mode = opt === 'warm 8h' ? '8h' : '12h'
      const before = await getSwitch($)
      const res = await setSwitch($, mode)
      await armKeepwarm($) // every setSwitch caller re-arms (or stops) the engine
      if (!res.ok) return before.state === 'on' ? `Keepwarm needs a running 5H window to start ${mode}: nothing changed.` : 'Keepwarm needs a running 5H window: it stays off.'
      const k = (await takeSnapshot($)).model.keepwarm
      return `Keepwarm on for this session for ${mode === '8h' ? 8 : 12} hours, until ${k.untilText ?? 'then'}, across the 5H reset. A ping about every ${intervalText(currentPeriodMs())}, each re-reads this conversation from cache (cost grows with the context, est.).`
    }
    case 'warm off': {
      await setSwitch($, 'off')
      await armKeepwarm($)
      return 'Keepwarm off for this session.'
    }
    case 'status':
      return statusText(await takeSnapshot($))
    case 'reserve':
      return `reserve is ${await getReserveSwitch($)} for this session.`
    case 'reserve off': {
      // Queued with the reserve syncs: a late step sync cannot write the entry back.
      await queueReserve(() => setReserveSwitch($, 'off'))
      await clearGuardStop($) // the user took over: no "continue" after the reset
      return 'reserve off for this session: no reserve, no guard here.'
    }
    case 'reserve on': {
      await queueReserve(() => setReserveSwitch($, 'on'))
      await syncOwnReserve($) // the reserve comes back now while keepwarm is on
      return 'reserve on for this session.'
    }
    case 'default on':
    case 'default off': {
      const v = opt === 'default on' ? 'on' : 'off'
      await setDefault($, v)
      return `New sessions now start with keepwarm ${v}. Running sessions keep their own switch.`
    }
    case '':
      return HELP_TEXT
    default:
      if (opt.startsWith('reserve ')) return RESERVE_USAGE
      return `Unknown option: ${opt}\n${HELP_TEXT}`
  }
}

/** The ping interval as the warm reply says it: "50 min", "3 min", "30 s" (a test interval can be under a minute). */
export function intervalText(ms: number): string {
  const MINUTE = 60_000
  return ms >= MINUTE ? `${Math.round(ms / MINUTE)} min` : `${Math.max(1, Math.round(ms / 1000))} s`
}

/** Options that change a switch or the default: only the person may run them. */
const CHANGES = new Set(['warm', 'warm 8h', 'warm 12h', 'warm off', 'reserve on', 'reserve off', 'default on', 'default off'])

export const NOT_TYPED_TEXT = 'Only the person can change keepwarm: type the /isaya-ember command at the prompt. Nothing changed.'

/** True when the person ran the command at the prompt (the engine stamps that origin `composer`). */
export function typedByPerson(origin: unknown): boolean {
  return typeof origin === 'object' && origin !== null && (origin as { kind?: unknown }).kind === 'composer'
}

/**
 * command.run on /isaya-ember. warm, warm 8h, warm off and default on|off run only
 * when the person typed the command; any other origin (a plugin, the SDK,
 * the bridge, a task) gets a short refusal. status and the help answer anyone.
 */
export const onCommand: MatchedHook<'command.run', { command: 'isaya-ember' }> = async ($, e) => {
  const origin = (e as { origin?: unknown }).origin
  if (CHANGES.has(normalize(e.args)) && !typedByPerson(origin)) return { text: NOT_TYPED_TEXT }
  return { text: await runOption($, e.args) }
}
