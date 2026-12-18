// cache: warm or cold, from the clock. Pure: no engine calls.
//
// Warm/cold is an estimate (now - last request < TTL), not a server check.
// Only a ping's cache_read_input_tokens proves the cache was warm.

import type { CacheFacts } from '../types'

/**
 * Assumed prompt-cache lifetime: 1 hour, the documented default for
 * included subscription usage (the only case with 5H/7D windows, so the
 * only case keepwarm serves). API-key and cloud sessions default to 5
 * minutes; the mod cannot read the TTL setting, so every figure says est.
 */
export const CACHE_TTL_MS = 60 * 60 * 1000

const MINUTE = 60 * 1000

/** The cache as the band reads it. `none`: no main-loop request yet in this session. */
export type CacheView =
  | { state: 'none' }
  | {
      state: 'warm' | 'cold'
      warm: boolean
      /** Since the last request started, ms (never negative). */
      idleMs: number
      /** Whole minutes idle, rounded down. */
      idleMinutes: number
      /** Until the cache goes cold, ms; 0 when cold. */
      msLeft: number
      /** Whole minutes left, rounded up while warm (a warm cache never shows 0); 0 when cold. */
      minutesLeft: number
      /** Tokens the last response read from or wrote to the cache. */
      tokens: number
      /** The prefix the next message sends: uncached input + cache read + cache write. */
      prefixTokens: number
      /** tokens / contextWindow, 0 to 1, when the context size is known. */
      contextShare?: number
      contextWindow?: number
    }

function count(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/** Warm while now - lastRequestAt < CACHE_TTL_MS (strictly); cold from the TTL on. */
export function cacheStatus(facts: CacheFacts | undefined, now: number, ttlMs: number = CACHE_TTL_MS): CacheView {
  if (!facts || typeof facts.lastRequestAt !== 'number' || !Number.isFinite(facts.lastRequestAt)) return { state: 'none' }
  const idleMs = Math.max(0, now - facts.lastRequestAt)
  // After a compaction the new conversation was never sent: nothing of it is cached.
  const warm = idleMs < ttlMs && facts.compacted !== true
  const msLeft = warm ? ttlMs - idleMs : 0
  const tokens = count(facts.cacheReadTokens) + count(facts.cacheWriteTokens)
  const view: CacheView = {
    state: warm ? 'warm' : 'cold',
    warm,
    idleMs,
    idleMinutes: Math.floor(idleMs / MINUTE),
    msLeft,
    minutesLeft: warm ? Math.ceil(msLeft / MINUTE) : 0,
    tokens,
    prefixTokens: tokens + count(facts.inputTokens),
  }
  const win = facts.contextWindow
  if (typeof win === 'number' && Number.isFinite(win) && win > 0) {
    view.contextWindow = win
    view.contextShare = Math.max(0, Math.min(1, tokens / win))
  }
  return view
}
