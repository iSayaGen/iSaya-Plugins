// register: wiring only. Each hook's behaviour lives in its module.

import type { Register } from 'claude-code'
import { onAgentSpawn, onTurnComplete, onTurnStep, reconcileHelpers } from './agents.ts'
import { armClocks } from './clocks.ts'
import { onCommand, registerCommand } from './command.ts'
import { onAnyToolCall } from './nudge.ts'
import { onProgressCall, onStepCall, registerTools } from './tools.ts'
import { onUiClose } from './visibility.ts'
import { onBandRender } from './bar.ts'
import { onPanelRender } from './panel.ts'
import { PANEL_ID } from './visibility.ts'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await registerTools($)
    await registerCommand($)
    await armClocks($) // timers die with a reload: re-arm from the build in $.state; never throws
    await reconcileHelpers($) // ends we missed while the module was gone; never throws
    return started
  })

  // The two report tools answer in their own try/catch; .catch passes the call on untouched if anything still escapes.
  on('tool.call', { tool: 'mcp__isaya-progress__progress' }, onProgressCall).catch(($, e, next) => next(e))
  on('tool.call', { tool: 'mcp__isaya-progress__step' }, onStepCall).catch(($, e, next) => next(e))
  // Every tool call: a helper quiet on its step reports gets a one-line reminder with a result.
  // The hook catches its own errors; .catch is a second net. next is replay-safe in a .catch
  // handler (when the hook already called next, it returns that result), so nothing runs twice.
  on('tool.call', onAnyToolCall).catch(($, e, next) => next(e))
  on('command.run', { command: 'isaya-progress' }, onCommand)
  on('ui.close', onUiClose).catch(($, e, next) => next(e))
  // Agent events: each passes the engine's result on and catches its own errors. The .catch
  // is safe for the same reason: a failure after next returns that spawn, never a second one.
  on('agent.spawn', onAgentSpawn).catch(($, e, next) => next(e))
  // turn.step streams: a .catch handler would have to be a generator that continues the
  // stream, so this one keeps none and relies on its own try/catch.
  on('turn.step', onTurnStep)
  on('turn.complete', onTurnComplete).catch(($, e, next) => next(e))
  // The build bar above the prompt (a mount point, not a gate: it returns what is beneath on any error).
  on('ui.render', { component: 'AbovePrompt' }, onBandRender)
  // The agents panel (a Pane; a failing drawing would close it, so the hook answers a plain Text on error).
  on('ui.render', { component: 'Pane', requestId: PANEL_ID }, onPanelRender)
}
