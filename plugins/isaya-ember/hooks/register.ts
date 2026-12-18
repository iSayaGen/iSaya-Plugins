// register: wiring only. Each hook's behaviour lives in its module.

import type { Register } from 'claude-code'
import { renderBand, startBandClock, stopBandClock } from './band.ts'
import { onCommand, registerCommand } from './command.ts'
import { onGuardCall, onGuardSpawn, onGuardStart } from './guard.ts'
import { onKeepwarmCall, onUsageCall, registerTools } from './tools.ts'
import { onMeasure, pullWindows } from './usage.ts'
import { onCompact } from './compact.ts'
import { pruneStore } from './prune.ts'
import { dropReserveOf, onKeepwarmEnd, onKeepwarmSessionStart, onKeepwarmStart, onStep, onTurnComplete } from './keepwarm.ts'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await registerTools($)
    await registerCommand($)
    await pullWindows($)
    await onKeepwarmStart($) // re-arms keepwarm after a reload; never throws
    await onGuardStart($) // re-arms the continue-after-reset timer; never throws
    startBandClock($)
    return started
  })

  // Keepwarm reserve guard (decision 0003): every tool call and every new
  // subagent, decided before next. A failure lets the call run (next is replay-safe here).
  // Registered BEFORE the tool hooks: a plugin's registrations nest in order, first
  // outermost, so the keepwarm tool's hook (which answers without next) sits beneath it.
  on('tool.call', onGuardCall).catch(($, e, next) => next(e))
  on('agent.spawn', onGuardSpawn).catch(($, e, next) => next(e))

  on('session.measure', onMeasure)
  on('ui.render', { component: 'AbovePrompt' }, renderBand)
  on('tool.call', { tool: 'mcp__isaya-ember__usage' }, onUsageCall)
  on('tool.call', { tool: 'mcp__isaya-ember__keepwarm' }, onKeepwarmCall)
  on('command.run', { command: 'isaya-ember' }, onCommand)

  // Keepwarm: the start switch, the main loop's requests, the 5H check, the session's end.
  on('classic.SessionStart', async ($, e, next) => {
    const r = await next(e)
    await onKeepwarmSessionStart($, e.source)
    await onGuardStart($) // the id is settled here (/clear, /resume)
    await pruneStore($) // old sessions' keys, at most once a day; never throws
    return r
  }).catch(($, e, next) => next(e))
  on('turn.step', onStep)
  // After a compaction: new cache facts (cold, the smaller size). No .catch: onCompact catches its own errors
  // (a .catch would be safe too: next is replay-safe there, so nothing summarizes twice).
  on('session.compact', onCompact)
  on('turn.complete', onTurnComplete)
  on('session.end', async ($, e, next) => {
    onKeepwarmEnd(e.sessionId)
    // The ending id can no longer ping from here: its reserve stops guarding other sessions (a resume re-syncs it).
    await dropReserveOf($, e.sessionId) // never throws
    if (e.reason !== 'clear') stopBandClock() // a /clear keeps the process, so the band tick goes on
    return next(e)
  })
}
