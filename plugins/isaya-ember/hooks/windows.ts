// windows: pure rules for the 5H and 7D usage windows. No engine calls, no
// imports beyond types, so state, usage and the band view can all use it.
//
// A window "runs" only while its reset time is known and still ahead. A
// reading whose reset time has passed is stale (the engine keeps the last
// response's figures until the next request): we treat it as reset, never
// as a negative time.

import type { UsageWindow } from '../types'

export type WindowKind = 'five_hour' | 'seven_day'

/** LOW when fewer than this many percent are left (15% is not low, 14% is). */
export const LOW_BELOW = 15

/** A window as the band reads it. `none`: no reading, or its reset has passed. */
export type WindowView =
  | { state: 'none' }
  | {
      state: 'open'
      percentUsed: number
      /** Whole number, 0 to 100: the figure shown. */
      percentLeft: number
      /** percentLeft < LOW_BELOW, from the same rounded figure that is shown. */
      low: boolean
      /** Reset time, ms since epoch, when the engine reported one. */
      resetsAt?: number
      /** Time until the reset in ms, never negative; present with resetsAt. */
      msLeft?: number
    }

/** The window of one kind, or undefined while the engine has no reading for it. */
export function findWindow(list: readonly UsageWindow[], kind: WindowKind): UsageWindow | undefined {
  return list.find(w => w.kind === kind)
}

/** Percent of a window still left, a whole number from 0 to 100. */
export function percentLeft(w: UsageWindow): number {
  const used = Number.isFinite(w.percentUsed) ? w.percentUsed : 0
  return Math.max(0, Math.min(100, Math.round(100 - used)))
}

/** True when the shown percent left is under LOW_BELOW. */
export function isLow(w: UsageWindow): boolean {
  return percentLeft(w) < LOW_BELOW
}

/** The reset time in ms since epoch, or undefined when absent or unreadable. */
export function resetAtMs(w: UsageWindow | undefined): number | undefined {
  if (!w || typeof w.resetsAt !== 'string') return undefined
  const ms = Date.parse(w.resetsAt)
  return Number.isFinite(ms) ? ms : undefined
}

/** The window of `kind` as the band reads it at `now`. */
export function windowView(list: readonly UsageWindow[], kind: WindowKind, now: number): WindowView {
  const w = findWindow(list, kind)
  if (!w) return { state: 'none' }
  const at = resetAtMs(w)
  if (at !== undefined && at <= now) return { state: 'none' }
  const left = percentLeft(w)
  const view: WindowView = { state: 'open', percentUsed: w.percentUsed, percentLeft: left, low: left < LOW_BELOW }
  if (at !== undefined) {
    view.resetsAt = at
    view.msLeft = at - now
  }
  return view
}

/** The 5H reset time (ms) while a 5H window runs (reset known and ahead), else undefined. */
export function runningFiveHourReset(list: readonly UsageWindow[], now: number): number | undefined {
  const at = resetAtMs(findWindow(list, 'five_hour'))
  return at !== undefined && at > now ? at : undefined
}
