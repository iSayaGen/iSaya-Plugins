// The values this mod keeps in $.state (per session, held by the engine,
// kept through a hot reload). `claude plugin validate` checks every
// $.state key the hooks name against this contract.

/** One usage window as the engine reports it: which one, percent used (0 to 100), when it resets (ISO 8601). */
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

/** A keepwarm switch: off, or on until the 5H reset it was armed for. */
export type SwitchValue = 'off' | 'on'

/**
 * How a switch that is on runs: 'reset' = until the 5H reset it was armed for;
 * '8h' / '12h' = for 8 / 12 hours from the click, across the 5H reset (12h only
 * from the command). Stored only as '8h' or '12h': a record or mirror without
 * `mode` reads as 'reset'.
 */
export type SwitchMode = 'reset' | '8h' | '12h'

/** This session's switch as last written, for drawing. `sid` names the session it belongs to; `armedUntil` (ms since epoch) and `mode` (only '8h' or '12h' is written) only when on. */
export type SwitchView = { sid: string; state: SwitchValue; armedUntil?: number; mode?: SwitchMode }

/**
 * Facts of the last main-loop request, written by the turn hooks.
 * `lastRequestAt`: ms since epoch when it started. Tokens: what that
 * response reported (uncached input, cache read, cache write). `model`: the
 * API id that answered. `contextWindow`: the session's context size in tokens, when known.
 */
export type CacheFacts = {
  sid: string
  lastRequestAt: number
  inputTokens?: number
  cacheReadTokens: number
  cacheWriteTokens: number
  model?: string
  contextWindow?: number
  /**
   * Written after a compaction of the main conversation: the new, smaller
   * conversation was never sent, so nothing of it is cached (shown cold; the
   * size is in cacheWriteTokens). Keepwarm reads such facts as "no request
   * yet": a ping would re-send the old transcript. The next real reply clears it.
   */
  compacted?: true
}

/**
 * One keepwarm ping as kept in state. The same shape as view.ts's
 * PingReceipt (the band's input). `at`: when the ping was sent; `ok`: it
 * found the cache warm and refreshed it.
 */
export type PingReceiptValue = { at: number; ok: boolean; cacheReadTokens?: number; usd?: number }

/**
 * This session's keepwarm run, for the band and status (written by keepwarm.ts).
 * `receipts`: pings of the current run, oldest first, capped. `runUntil`: the
 * armedUntil (5H reset) the run belongs to. `stopReason` / `stoppedAt` /
 * `stopStatus`: why and when the engine last turned the switch off (absent
 * while it runs); `stopStatus` is the HTTP status of an API error.
 */
export type KeepwarmStatus = {
  sid: string
  receipts: PingReceiptValue[]
  runUntil?: number
  stopReason?: string
  stoppedAt?: number
  stopStatus?: number
}

declare module 'claude-code' {
  interface PluginState {
    'isaya-ember': { windows: UsageWindow[]; switch: SwitchView; cache: CacheFacts; show: boolean; keepwarm: KeepwarmStatus }
  }
}
