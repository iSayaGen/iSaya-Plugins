// clocks: the redraws that depend on time, not on state.
//
// A 30 s tick redraws the bar and panel (running times, the DONE countdown)
// while a build runs or a finished build is still shown (DONE_MS), and stops
// itself otherwise. One more timer redraws exactly when DONE runs out, so the
// bar goes on time. Drawing compares the clock itself (state.barVisible), so a
// lost timer only delays a redraw.
//
// Timers die with a module reload: session.start calls armClocks again, and
// so does every change of the build (progress report, clear, close mark).

import type { EngineInterface } from 'claude-code'
import { reconcileHelpers } from './agents.ts'
import { DONE_MS, needsTick, readBuild } from './state.ts'

/** The redraw period. */
export const TICK_MS = 30_000

type Timer = { cancel: () => void }

let tick: Timer | undefined
let doneTimer: Timer | undefined
let doneAt: number | undefined

/** Stops both timers. */
export function stopClocks(): void {
  tick?.cancel()
  tick = undefined
  doneTimer?.cancel()
  doneTimer = undefined
  doneAt = undefined
}

/** Whether the 30 s tick runs (for tests). */
export function isTicking(): boolean {
  return tick !== undefined
}

function redraw($: EngineInterface): void {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // A redraw is best effort.
  }
}

/** One tick: redraw, then stop when nothing depends on the clock any more (the redraw past DONE hides the bar). */
async function onTick($: EngineInterface): Promise<void> {
  redraw($)
  void reconcileHelpers($) // helpers whose end we missed (never throws)
  try {
    if (!needsTick(await readBuild($), await $.clock.now())) stopClocks()
  } catch {
    // Keep ticking; the next tick checks again.
  }
}

/**
 * Starts, keeps or stops the timers for the current build. Never throws.
 * Call from session.start and after every change of the build.
 */
export async function armClocks($: EngineInterface): Promise<void> {
  try {
    const build = await readBuild($)
    const now = await $.clock.now()
    if (!needsTick(build, now) || build === null) {
      stopClocks()
      return
    }
    if (tick === undefined) tick = $.clock.every(TICK_MS, () => void onTick($))
    const end = build.finished && build.finishedAt !== undefined ? build.finishedAt + DONE_MS : undefined
    if (end !== doneAt) {
      doneTimer?.cancel()
      doneTimer = undefined
      doneAt = end
      if (end !== undefined) {
        doneTimer = $.clock.after(Math.max(0, end - now), () => {
          doneTimer = undefined
          doneAt = undefined
          redraw($)
          void armClocks($)
        })
      }
    }
  } catch {
    // Timers are best effort: drawing reads the clock itself.
  }
}
