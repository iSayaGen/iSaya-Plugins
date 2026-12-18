// usage: reads the 5H and 7D windows from the engine and keeps them live.
// The pure window rules (percent left, LOW, reset handling) live in
// windows.ts and are re-exported here.

import type { EngineInterface, Hook } from 'claude-code'
import type { UsageWindow } from '../types'
import { rememberFiveHour, rememberWindows, writeWindows } from './state.ts'

export type { WindowKind, WindowView } from './windows.ts'
export { findWindow, isLow, LOW_BELOW, percentLeft, resetAtMs, runningFiveHourReset, windowView } from './windows.ts'

/** Stores the windows for this session and remembers them (and the 5H reset) for other sessions. */
async function keep($: EngineInterface, list: readonly UsageWindow[]): Promise<void> {
  await writeWindows($, list)
  await rememberFiveHour($, list)
  await rememberWindows($, list)
}

/** Copies the engine's current windows into state. Free: no request is made. */
export async function pullWindows($: EngineInterface): Promise<void> {
  const u = await $.session.usage()
  await keep($, u.rateLimits)
}

/** session.measure: keeps the windows live as API responses report them. */
export const onMeasure: Hook<'session.measure'> = async ($, e, next) => {
  if (e.changed.includes('rateLimits')) await keep($, e.rateLimits)
  return next(e)
}
