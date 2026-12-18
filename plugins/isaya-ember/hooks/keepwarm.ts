// keepwarm: timer, ping and stop rules.
//
// Purpose: the user can be away from the machine and come back to a warm
// session, whenever that is. While THIS session's switch is on, ping about
// every 50 minutes after the last request, including the last ping before
// the 5H reset (that ping's cache lasts past the reset). The reset is only
// the end point of the switch: no ping after it. A real request restarts
// the 50-minute timer. Main chat only, never subagents. Off by default.
// In 8h mode the end point is 8 hours after the click instead, and the pings
// go on across the 5H reset: a missing or just-reset 5H window never stops
// them (after a reset no window runs until the next request or ping).
//
// Shape: pure rules first (tested alone), then a thin engine shell. The
// shell keeps per-session runtime in a Map keyed by session id (timer,
// generation, retry count, the fire in progress); it never keeps a `$`.
// Each timer closes over the `$` that set it. The truth lives in the store
// (switch record) and $.state (cache facts, receipts), so a hot reload
// re-arms from there.
//
// Pings cost tokens: nothing here pings unless the store holds an unexpired
// switch record for the session the timer was made for.

import type { EngineInterface, Hook, ModelUsage, TurnUsage } from 'claude-code'
import type { CacheFacts, KeepwarmStatus, PingReceiptValue, UsageWindow } from '../types'
import { CACHE_TTL_MS } from './cache.ts'
import { familyOf, num, rateFor } from './cost.ts'
import { cacheKey, getSwitch, initSwitch, isTimed, mirrorSwitch, modeOf, parseCacheFacts, parseSaved, readCache, readCacheAny, readSwitchView, readWindows, setSwitch, switchKey, writeCache, effectiveSwitch } from './state.ts'
import type { SavedSwitch } from './state.ts'
import { findWindow, percentLeft, resetAtMs, windowView } from './windows.ts'
import { forgetReserveSum, recordRequest, reserveFacts, reserveKey, syncReserve } from './reserve.ts'
import { clearGuardStop } from './guard.ts'

/** Decision 0001: a new session starts with keepwarm off. One value, kept in state.ts. */

const KEEPWARM = { plugin: 'isaya-ember', key: 'keepwarm' } as const

const MINUTE = 60 * 1000

/** Decision 0001: about 50 minutes after the last request (inside the 1 h cache, with room for retries). */
export const PING_AFTER_MS = 50 * MINUTE

/**
 * "Large" cache write: a ping that WROTE more than this share of what it READ
 * found most of the conversation gone from the cache (it paid a full write),
 * so the cache was cold before the ping. A warm ping reads the whole prefix
 * and writes almost nothing (the fork's own tail is never cached).
 */
export const LARGE_WRITE_SHARE = 0.5

/** Waits before each retry of a busy ping (429, 529, 5xx, no response): doubling, at most four. */
export const RETRY_DELAYS_MS: readonly number[] = [45_000, 90_000, 180_000, 360_000]

/** A retry must start at least this long before the cache's est. expiry, so it lands while warm. */
export const RETRY_MARGIN_MS = 2 * MINUTE

/** Receipts kept per session (oldest dropped first). */
export const RECEIPTS_KEPT = 20

/** The ping's one message. No effort is passed (a different level would write a new cache entry). */
export const PING_PROMPT = 'Keepwarm check from a plugin. Do not use tools and do not think it over: reply with the one word ok.'

/** The optional local.json field (gitignored file) that shortens the interval for a live test. */
export const TEST_INTERVAL_FIELD = 'keepwarmTestMinutes'

/** The optional local.json field that forces every keepwarm reserve to this percent, for a live guard test. */
export const TEST_RESERVE_FIELD = 'reserveTestPercent'

/** local.json's `reserveTestPercent` when a number from 1 to 100; else undefined (normal reserve). */
export function reserveTestFrom(localJson: string | undefined): number | undefined {
  if (typeof localJson !== 'string') return undefined
  let data: unknown
  try {
    data = JSON.parse(localJson)
  } catch {
    return undefined
  }
  if (typeof data !== 'object' || data === null) return undefined
  const p = (data as Record<string, unknown>)[TEST_RESERVE_FIELD]
  return typeof p === 'number' && Number.isFinite(p) && p >= 1 && p <= 100 ? Math.round(p) : undefined
}

/** Why the engine turned the switch off (or found it off). */
export type StopReason =
  | 'reset' // armedUntil was reached: the 5H reset, or the end of the 8 / 12 hours in a timed mode
  | 'switched-off' // the user turned it off
  | 'cache-gone' // a ping read no cache or wrote a large share, or the clock says the cache expired
  | 'used-up' // a running 5H window shows 0% left
  | 'no-5h-window' // no five_hour window: an API-key process, or no reading ('reset' mode only at fire time)
  | 'api-busy' // 429 / 529 / 5xx / no response, and no retry could land before the cache expires
  | 'api-error' // any other API error (400, 401, ...)
  | 'nothing-to-fork' // the engine had no main-thread request to fork
  | 'fork-failed' // the fork call rejected or is missing

// ---------------------------------------------------------------- pure rules

/** The ping interval from local.json's text: `keepwarmTestMinutes` when a number > 0 and shorter than the normal; else PING_AFTER_MS. */
export function pingIntervalFrom(localJson: string | undefined): number {
  if (typeof localJson !== 'string') return PING_AFTER_MS
  let data: unknown
  try {
    data = JSON.parse(localJson)
  } catch {
    return PING_AFTER_MS
  }
  if (typeof data !== 'object' || data === null) return PING_AFTER_MS
  const m = (data as Record<string, unknown>)[TEST_INTERVAL_FIELD]
  if (typeof m !== 'number' || !Number.isFinite(m) || m <= 0) return PING_AFTER_MS
  const ms = Math.round(m * MINUTE)
  return ms > 0 && ms < PING_AFTER_MS ? ms : PING_AFTER_MS
}

/**
 * How many pings are still ahead before the reset, the next one included:
 * pings fall at lastRequestAt + k * period (k >= 1; an overdue one counts as
 * now) and count only while strictly before armedUntil. The last ping before
 * the reset counts; one exactly at the reset does not.
 */
export function pingsPlanned(now: number, lastRequestAt: number, armedUntil: number, periodMs: number = PING_AFTER_MS): number {
  if (![now, lastRequestAt, armedUntil, periodMs].every(Number.isFinite) || periodMs <= 0) return 0
  const first = Math.max(lastRequestAt + periodMs, now)
  if (first >= armedUntil) return 0
  return Math.ceil((armedUntil - first) / periodMs)
}

/** When the next ping is due: anchor + period, or the reset when that comes first (the timer then only stops the switch). */
export function nextFireAt(anchor: number, armedUntil: number | undefined, periodMs: number = PING_AFTER_MS): number {
  const due = anchor + periodMs
  return armedUntil !== undefined && armedUntil < due ? armedUntil : due
}

/** True when a ping's usage shows the cache was warm: it read something and wrote at most LARGE_WRITE_SHARE of that. */
export function cacheWasWarm(usage: Pick<ModelUsage, 'cache_read_input_tokens' | 'cache_creation_input_tokens'>): boolean {
  const read = num(usage.cache_read_input_tokens)
  const write = num(usage.cache_creation_input_tokens)
  return read > 0 && write <= read * LARGE_WRITE_SHARE
}

/** A busy API, worth a retry: 429, 529, any 5xx, or no response at all (null). */
export function isBusy(status: number | null): boolean {
  return status === null || status === 429 || status === 529 || (status >= 500 && status <= 599)
}

/**
 * The wait before retry number `attempt` (0 = the first retry), or undefined
 * when there is none left or it could not land in time: it must start by
 * anchor + CACHE_TTL_MS - RETRY_MARGIN_MS and before armedUntil.
 */
export function retryDelay(attempt: number, now: number, anchor: number, armedUntil: number): number | undefined {
  const wait = RETRY_DELAYS_MS[attempt]
  if (wait === undefined) return undefined
  const at = now + wait
  return at <= anchor + CACHE_TTL_MS - RETRY_MARGIN_MS && at < armedUntil ? wait : undefined
}

/** Estimated USD of a ping's input side (uncached input, cache read, 1 h cache write), from cost.ts rates; undefined for an unknown model. */
export function pingUsd(model: string | undefined, usage: Partial<Pick<ModelUsage, 'input_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>>): number | undefined {
  const family = familyOf(model)
  if (!family) return undefined
  const input = num(usage.input_tokens)
  const read = num(usage.cache_read_input_tokens)
  const write = num(usage.cache_creation_input_tokens)
  const r = rateFor(family, input + read + write)
  return (input * r.input + read * r.read + write * r.write1h) / 1e6
}

/** What a fire does, decided from what it read. */
export type FireStep =
  | { kind: 'idle' } // switch off, or nothing to warm yet: no ping, no timer
  | { kind: 'stop'; reason: StopReason }
  | { kind: 'wait'; at: number } // too early: set the timer again
  | { kind: 'ping' }

/**
 * The fire-time checks, in order: switch record (off = idle; armedUntil
 * reached = stop), cache facts (none = idle), the 5H window ('reset' mode:
 * none = stop, 0% left = stop; timed modes 8h / 12h: only a running window showing 0%
 * left stops, a missing or just-reset one does not), the due time (early =
 * wait, unless a retry is running), the cache clock (expired = stop without
 * pinging: a cold ping pays a full write).
 */
export function fireStep(input: {
  now: number
  saved: SavedSwitch | undefined
  facts: CacheFacts | undefined
  windows: readonly UsageWindow[]
  periodMs: number
  retrying: boolean
}): FireStep {
  const { now, saved, facts, windows, periodMs, retrying } = input
  if (!saved) return { kind: 'idle' }
  if (now >= saved.armedUntil) return { kind: 'stop', reason: 'reset' }
  if (!facts) return { kind: 'idle' }
  if (isTimed(modeOf(saved))) {
    const w = windowView(windows, 'five_hour', now)
    if (w.state === 'open' && w.percentLeft === 0) return { kind: 'stop', reason: 'used-up' }
  } else {
    const five = findWindow(windows, 'five_hour')
    if (!five) return { kind: 'stop', reason: 'no-5h-window' }
    if (percentLeft(five) === 0) return { kind: 'stop', reason: 'used-up' }
  }
  const at = nextFireAt(facts.lastRequestAt, saved.armedUntil, periodMs)
  if (!retrying && now < at) return { kind: 'wait', at }
  if (now - facts.lastRequestAt >= CACHE_TTL_MS) return { kind: 'stop', reason: 'cache-gone' }
  return { kind: 'ping' }
}

/** What a fork's result comes to, checked field by field (a result of the wrong shape never throws later). */
export type ForkOutcome =
  | { kind: 'reply'; usage: ModelUsage } // answered, or answered with no text: the usage tells warm or cold
  | { kind: 'api-error'; status: number | null; usage?: ModelUsage }
  | { kind: 'aborted' }
  | { kind: 'nothing-to-fork' }
  | { kind: 'fork-failed' } // rejected or missing, a reply with no usage, or an unknown reason

/** Sorts a fork's result. Anything this module does not know is 'fork-failed' (a stop with a reason, never a silent death). */
export function forkOutcome(r: unknown): ForkOutcome {
  if (typeof r !== 'object' || r === null) return { kind: 'fork-failed' }
  const o = r as { isAnswered?: unknown; reason?: unknown; usage?: unknown; status?: unknown }
  const usage = typeof o.usage === 'object' && o.usage !== null && !Array.isArray(o.usage) ? (o.usage as ModelUsage) : undefined
  if (o.isAnswered === true) return usage ? { kind: 'reply', usage } : { kind: 'fork-failed' }
  if (o.isAnswered !== false) return { kind: 'fork-failed' }
  switch (o.reason) {
    case 'aborted':
      return { kind: 'aborted' }
    case 'nothing-to-fork':
      return { kind: 'nothing-to-fork' }
    case 'empty-reply':
      return usage ? { kind: 'reply', usage } : { kind: 'fork-failed' }
    case 'api-error': {
      const status = typeof o.status === 'number' && Number.isFinite(o.status) ? o.status : null
      return usage ? { kind: 'api-error', status, usage } : { kind: 'api-error', status }
    }
    default:
      return { kind: 'fork-failed' }
  }
}

/** The status with one receipt added: oldest first, at most RECEIPTS_KEPT. */
export function withReceipt(status: KeepwarmStatus, r: PingReceiptValue): KeepwarmStatus {
  const receipts = [...status.receipts, r].slice(-RECEIPTS_KEPT)
  return { ...status, receipts }
}

// ---------------------------------------------------------------- status in $.state

/** This session's keepwarm status, or undefined before anything was written for this id. */
export async function readKeepwarm($: EngineInterface, sid: string): Promise<KeepwarmStatus | undefined> {
  const { value } = await $.state.get(KEEPWARM)
  if (!value || typeof value !== 'object' || value.sid !== sid) return undefined
  return value
}

async function writeKeepwarm($: EngineInterface, s: KeepwarmStatus): Promise<void> {
  const copy: KeepwarmStatus = { sid: s.sid, receipts: s.receipts.map(plainReceipt) }
  if (s.runUntil !== undefined) copy.runUntil = s.runUntil
  if (s.stopReason !== undefined) copy.stopReason = s.stopReason
  if (s.stoppedAt !== undefined) copy.stoppedAt = s.stoppedAt
  if (s.stopStatus !== undefined) copy.stopStatus = s.stopStatus
  // Inline ref, as in state.ts writeCache: the loader can refuse one module-level ref shared by a read and a write.
  await $.state.set({ plugin: 'isaya-ember', key: 'keepwarm' }, copy)
}

function plainReceipt(r: PingReceiptValue): PingReceiptValue {
  const out: PingReceiptValue = { at: r.at, ok: r.ok }
  if (r.cacheReadTokens !== undefined) out.cacheReadTokens = r.cacheReadTokens
  if (r.usd !== undefined) out.usd = r.usd
  return out
}

/** The status of the run armed until `armedUntil`: a new run (other reset) starts with no receipts and no stop. */
function runStatus(prev: KeepwarmStatus | undefined, sid: string, armedUntil: number): KeepwarmStatus {
  if (prev && prev.runUntil === armedUntil) {
    const s: KeepwarmStatus = { sid, receipts: prev.receipts, runUntil: armedUntil }
    return s
  }
  return { sid, receipts: [], runUntil: armedUntil }
}

/**
 * What the band's bandModel needs from keepwarm: this session's receipts
 * (oldest first) and, while the switch is on and a request was made, the
 * pings still planned before the reset, and warmUntil: when the cache goes cold
 * if nobody comes back (the last planned ping, or the last request when none is
 * left, plus the cache lifetime; assumes the pings land). Reads $.state only
 * (subscribes a render).
 */
export async function keepwarmBand($: EngineInterface, sid: string, now: number): Promise<{ receipts: PingReceiptValue[]; pingsPlanned?: number; warmUntil?: number }> {
  const status = await readKeepwarm($, sid)
  const receipts = status ? status.receipts : []
  const sw = effectiveSwitch(await readSwitchView($), sid, now)
  const facts = await readCache($, sid)
  if (sw.state !== 'on' || !facts) return { receipts }
  const planned = pingsPlanned(now, facts.lastRequestAt, sw.armedUntil, periodMs)
  const out: { receipts: PingReceiptValue[]; pingsPlanned?: number; warmUntil?: number } = { receipts, pingsPlanned: planned }
  const until = warmUntil(now, facts.lastRequestAt, planned, periodMs)
  if (until !== undefined) out.warmUntil = until
  return out
}

/**
 * When the cache goes cold if nobody comes back: the last of `planned` pings
 * (they fall every period from the first, which is lastRequestAt + period or
 * now when overdue), or lastRequestAt when none is planned, plus the cache
 * lifetime. Undefined when the cache is already cold.
 */
export function warmUntil(now: number, lastRequestAt: number, planned: number, periodMs: number = PING_AFTER_MS): number | undefined {
  if (now >= lastRequestAt + CACHE_TTL_MS) return undefined
  const first = Math.max(lastRequestAt + periodMs, now)
  const last = planned > 0 ? first + (planned - 1) * periodMs : lastRequestAt
  return last + CACHE_TTL_MS
}

// ---------------------------------------------------------------- runtime (per process)

type Timer = { cancel: () => void }
type Run = {
  timer?: Timer
  /** Bumped by a switch change, a stop, a session end: a fork reply from an older generation is dropped. */
  gen: number
  /** Busy-API retries spent on the current ping. */
  attempt: number
  /** The fire in progress (one at a time). */
  busy?: Promise<void>
  /** A timer fired while busy: fire once more when the current fire ends. */
  again?: boolean
  /** The first main response's 5H check ran. */
  windowChecked: boolean
}

const runs = new Map<string, Run>()
let periodMs = PING_AFTER_MS

function runOf(sid: string): Run {
  let r = runs.get(sid)
  if (!r) {
    r = { gen: 0, attempt: 0, windowChecked: false }
    runs.set(sid, r)
  }
  return r
}

function cancel(run: Run): void {
  if (run.timer) {
    try {
      run.timer.cancel()
    } catch {
      // A timer already gone is fine.
    }
    run.timer = undefined
  }
}

function schedule($: EngineInterface, sid: string, run: Run, at: number, now: number): void {
  cancel(run)
  run.timer = $.clock.after(Math.max(0, at - now), () => {
    fire($, sid)
  })
}

/** The ping interval in force in this process (PING_AFTER_MS unless local.json shortens it). */
export function currentPeriodMs(): number {
  return periodMs
}

/** Test helper: forgets every session's runtime and the interval. Never called by the engine. */
export function resetKeepwarm(): void {
  for (const r of runs.values()) cancel(r)
  runs.clear()
  periodMs = PING_AFTER_MS
  testReservePercent = undefined
}

/** Test helper: resolves once no fire is in progress for any session. */
export async function keepwarmIdle(): Promise<void> {
  for (;;) {
    const pending = [...runs.values()].map(r => r.busy).filter((p): p is Promise<void> => p !== undefined)
    if (pending.length === 0) return
    await Promise.all(pending)
  }
}

/** local.json's reserve test percent in this process (undefined: normal reserve). Set by loadInterval. */
let testReservePercent: number | undefined

/** Reads local.json beside the plugin (gitignored) for the test interval and the reserve test percent; missing or invalid: 50 minutes, normal reserve. */
export async function loadInterval($: EngineInterface): Promise<number> {
  let text: string | undefined
  try {
    text = await $.fs.read(`${$.plugin.root}/local.json`)
  } catch {
    text = undefined
  }
  const t = typeof text === 'string' ? text : undefined
  periodMs = pingIntervalFrom(t)
  testReservePercent = reserveTestFrom(t)
  return periodMs
}

// ---------------------------------------------------------------- the reserve entry (decision 0003)

/** Reserve writes and drops run one after another in this process (a late step sync cannot undo a `reserve off`). */
let reserveChain: Promise<unknown> = Promise.resolve()

/** Runs `fn` after every reserve write queued before it. Never rejects. */
export function queueReserve<T>(fn: () => Promise<T>): Promise<T | undefined> {
  const p = reserveChain.then(fn).catch(() => undefined)
  reserveChain = p
  return p
}

/**
 * Keeps this session's reserve entry current: syncReserve from the store's
 * switch, the band's pings ahead and receipts, and the cache facts (keepwarm
 * off → the entry is dropped). Queued; never throws.
 */
export async function syncOwnReserve($: EngineInterface): Promise<void> {
  await queueReserve(async () => {
    const sid = await $.session.id()
    const now = await $.clock.now()
    const decision = await getSwitch($)
    const band = await keepwarmBand($, sid, now)
    const cache = await readCache($, sid)
    // Only pings inside the running 5H window draw on it (8h / 12h go on past the reset).
    let planned = band.pingsPlanned
    const fiveAt = resetAtMs(findWindow((await $.session.usage()).rateLimits, 'five_hour')) // the live reading (free); not $.state, which the fire reads
    if (planned !== undefined && cache && fiveAt !== undefined && fiveAt > now) planned = Math.min(planned, pingsPlanned(now, cache.lastRequestAt, fiveAt, periodMs))
    const facts = reserveFacts({ decision, ...(planned !== undefined ? { pingsPlanned: planned } : {}), receipts: band.receipts, ...(cache ? { cache } : {}) })
    if (testReservePercent !== undefined) facts.testPercent = testReservePercent
    await syncReserve($, facts)
  })
}

/**
 * session.end: drops the ending id's reserve entry (its own key; the process
 * stops pinging for it, so it must stop guarding the other sessions). Queued
 * behind the syncs; never throws.
 */
export async function dropReserveOf($: EngineInterface, sid: string): Promise<void> {
  if (typeof sid !== 'string' || !sid) return
  await queueReserve(async () => {
    forgetReserveSum()
    await $.store.delete(reserveKey(sid))
  })
}

/** Test helper: resolves when every queued reserve write has finished. */
export async function reserveSyncIdle(): Promise<void> {
  let seen: Promise<unknown> | undefined
  while (seen !== reserveChain) {
    seen = reserveChain
    await seen
  }
}

// ---------------------------------------------------------------- engine shell

/** Turns the switch off for the reason, records it, stops the timer. Only for the session the run belongs to. */
async function stop(
  $: EngineInterface,
  sid: string,
  run: Run,
  reason: StopReason,
  extra: { status?: number; receipt?: PingReceiptValue; runUntil?: number } = {},
): Promise<void> {
  run.gen++
  run.attempt = 0
  cancel(run)
  if ((await $.session.id()) !== sid) return
  const now = await $.clock.now()
  if (reason !== 'switched-off') await setSwitch($, 'off')
  const prev = await readKeepwarm($, sid)
  let s: KeepwarmStatus = extra.runUntil !== undefined ? runStatus(prev, sid, extra.runUntil) : prev ? { ...prev } : { sid, receipts: [] }
  if (extra.receipt) s = withReceipt(s, extra.receipt)
  s.stopReason = reason
  s.stoppedAt = now
  if (extra.status !== undefined) s.stopStatus = extra.status
  else delete s.stopStatus
  await writeKeepwarm($, s)
  // The user switched it off: they took over, so no "continue" after the reset.
  // A stop of keepwarm's own (the reset, cache gone, ...) keeps it.
  if (reason === 'switched-off') await clearGuardStop($)
  await syncOwnReserve($)
}

/** The timer's body: never throws, one fire at a time per session. */
function fire($: EngineInterface, sid: string): void {
  const run = runOf(sid)
  if (run.busy) {
    // A timer that fires while a ping is out is not lost: the fire runs again
    // afterwards and re-checks everything (it cannot send a second ping early).
    run.again = true
    return
  }
  run.busy = fireOnce($, sid, run)
    .catch(() => undefined)
    .then(() => syncOwnReserve($)) // after each ping: receipts and pings left moved
    .finally(() => {
      run.busy = undefined
      if (run.again && runs.get(sid) === run) {
        run.again = false
        fire($, sid)
      }
    })
}

/** One ping's receipt (USD est. from the model of the cache facts). */
function receiptOf(model: string | undefined, at: number, ok: boolean, usage: Partial<ModelUsage> | undefined): PingReceiptValue {
  const u = usage ?? {}
  const rec: PingReceiptValue = { at, ok, cacheReadTokens: num(u.cache_read_input_tokens) }
  const usd = pingUsd(model, u)
  if (usd !== undefined) rec.usd = usd
  return rec
}

/**
 * A warm ping: records its receipt and moves the cache facts to the ping time
 * (it refreshed the cache), unless a real request started later. Returns the
 * anchor the next ping counts from.
 */
async function recordGoodPing(
  $: EngineInterface,
  sid: string,
  armedUntil: number,
  pingAt: number,
  facts: CacheFacts,
  usage: ModelUsage,
): Promise<number> {
  const prev = await readKeepwarm($, sid)
  await writeKeepwarm($, withReceipt(runStatus(prev, sid, armedUntil), receiptOf(facts.model, pingAt, true, usage)))
  // A compaction while the ping was out: its facts stand (the ping warmed the old transcript only).
  if ((await readCacheAny($, sid))?.compacted) return pingAt
  const latest = (await readCache($, sid)) ?? facts
  if (pingAt <= latest.lastRequestAt) return latest.lastRequestAt
  const next: CacheFacts = {
    ...latest,
    lastRequestAt: pingAt,
    inputTokens: num(usage.input_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    cacheWriteTokens: num(usage.cache_creation_input_tokens),
  }
  await writeCache($, next)
  return pingAt
}

/**
 * True when a running 5H window shows 0% left: in $.state, or in the engine's
 * live reading (free). A reading whose reset has passed is stale (right after
 * the reset it can still show 100% used) and never counts.
 */
async function fiveUsedUp($: EngineInterface, now: number): Promise<boolean> {
  const held = windowView(await readWindows($), 'five_hour', now)
  if (held.state === 'open' && held.percentLeft === 0) return true
  try {
    const live = (await $.session.usage()).rateLimits.find(w => w.kind === 'five_hour')
    if (live === undefined || typeof live.percentUsed !== 'number') return false
    const view = windowView([{ kind: 'five_hour', percentUsed: live.percentUsed, ...(typeof live.resetsAt === 'string' ? { resetsAt: live.resetsAt } : {}) }], 'five_hour', now)
    return view.state === 'open' && view.percentLeft === 0
  } catch {
    return false
  }
}

/** The same switch record: same armedUntil and same mode. */
function sameRecord(a: SavedSwitch, b: SavedSwitch): boolean {
  return a.armedUntil === b.armedUntil && modeOf(a) === modeOf(b)
}

async function fireOnce($: EngineInterface, sid: string, run: Run): Promise<void> {
  // The generation before any await: a switch change (armKeepwarm, a stop, a
  // session end) during the reads below is seen, and its caller owns the timer.
  const gen = run.gen
  if ((await $.session.id()) !== sid) return // the session changed (/clear, /resume): this timer is stale
  const now = await $.clock.now()
  const saved = parseSaved(await $.store.get(switchKey(sid)))
  const facts = await readCache($, sid)
  const step = fireStep({ now, saved, facts, windows: await readWindows($), periodMs, retrying: run.attempt > 0 })
  if (run.gen !== gen) return
  if (step.kind === 'idle') {
    cancel(run)
    return
  }
  if (step.kind === 'stop') return stop($, sid, run, step.reason)
  if (step.kind === 'wait') return schedule($, sid, run, step.at, now)
  if (!saved || !facts) return

  // Last check, fresh from the store, with NO await between it and the fork
  // call: a switch turned off (record deleted, gen unchanged until an
  // armKeepwarm), re-armed (gen moved) or a new session meanwhile sends nothing.
  const sidNow = await $.session.id()
  const record = parseSaved(await $.store.get(switchKey(sid)))
  if (sidNow !== sid || run.gen !== gen || !record || !sameRecord(record, saved)) return

  // The ping. One tool-less request over the main thread; no effort passed.
  const pingAt = now
  let raw: unknown
  try {
    raw = await $.model.fork({ prompt: PING_PROMPT })
  } catch {
    raw = undefined
  }
  const out = forkOutcome(raw)
  // The ping's tokens count for the reserve's rate even when the reply is dropped below (no learning from its reading).
  if (out.kind === 'reply' || (out.kind === 'api-error' && out.usage)) await recordRequest($, out.usage ?? {}, { model: facts.model, learn: false })

  // Drop a reply that arrives stale: the session changed, or the switch went
  // off or was armed for another reset while the fork ran (it cannot be cancelled).
  if ((await $.session.id()) !== sid) return
  const still = parseSaved(await $.store.get(switchKey(sid)))
  if (!still || !sameRecord(still, saved)) return
  if (run.gen !== gen) {
    // Re-armed with the same record while the ping was out (warm twice, off
    // then on): a warm reply still refreshed the cache, so it is recorded and
    // moves the facts; the fire that runs next then waits a full period
    // instead of sending a second ping at once. Anything else is dropped.
    if (runs.get(sid) === run && out.kind === 'reply' && cacheWasWarm(out.usage)) {
      await recordGoodPing($, sid, saved.armedUntil, pingAt, facts, out.usage)
    }
    return
  }

  if (out.kind === 'aborted') return // our environment unloaded: the next load re-arms
  // Nothing to fork: a resumed process before its first turn (the engine holds
  // no request yet). The switch stays on; the next real request sets the timer.
  if (out.kind === 'nothing-to-fork') {
    cancel(run)
    return
  }
  if (out.kind === 'fork-failed') return stop($, sid, run, 'fork-failed')

  const runUntil = saved.armedUntil
  if (out.kind === 'api-error') {
    const after = await $.clock.now()
    const failed = { receipt: receiptOf(facts.model, pingAt, false, out.usage), runUntil, ...(out.status === null ? {} : { status: out.status }) }
    if (!isBusy(out.status)) return stop($, sid, run, 'api-error', failed)
    // A used-up 5H window answers busy (429) too: a retry cannot land.
    if (await fiveUsedUp($, after)) return stop($, sid, run, 'used-up', failed)
    // A real request answered while the ping waited (a reply with no response
    // never moves the facts): it refreshed the cache, so no retry is needed.
    const latest = (await readCache($, sid)) ?? facts
    if (latest.lastRequestAt > pingAt) {
      run.attempt = 0
      return schedule($, sid, run, nextFireAt(latest.lastRequestAt, saved.armedUntil, periodMs), after)
    }
    const wait = retryDelay(run.attempt, after, facts.lastRequestAt, saved.armedUntil)
    if (wait === undefined) return stop($, sid, run, 'api-busy', failed)
    run.attempt++
    return schedule($, sid, run, after + wait, after)
  }

  // Answered, or answered with no text: the usage tells whether the cache was warm.
  const usage = out.usage
  if (!cacheWasWarm(usage)) return stop($, sid, run, 'cache-gone', { receipt: receiptOf(facts.model, pingAt, false, usage), runUntil })

  run.attempt = 0
  const anchor = await recordGoodPing($, sid, saved.armedUntil, pingAt, facts, usage)
  schedule($, sid, run, nextFireAt(anchor, saved.armedUntil, periodMs), await $.clock.now())
}

/**
 * Re-reads this session's switch from the store and acts on it: on = start
 * or continue the run (clears an old stop, sets the timer from the last
 * request); off = cancel the timer and, if a run was going, record
 * 'switched-off'. Either way it writes the $.state mirror from the store's
 * decision, so the band and the tools show what the engine does (also when
 * classic.SessionStart never ran). Call after every setSwitch (the band
 * button, the command, the tool) and at session start.
 */
export async function armKeepwarm($: EngineInterface): Promise<void> {
  const sid = await $.session.id()
  const now = await $.clock.now()
  const run = runOf(sid)
  run.gen++
  run.attempt = 0
  const saved = parseSaved(await $.store.get(switchKey(sid)))
  const prev = await readKeepwarm($, sid)
  if (!saved || saved.armedUntil <= now) {
    cancel(run)
    const running = prev !== undefined && prev.runUntil !== undefined && prev.stopReason === undefined
    if (running) await stop($, sid, run, saved ? 'reset' : 'switched-off')
    await mirrorSwitch($, sid, { state: 'off' })
    await syncOwnReserve($)
    return
  }
  await mirrorSwitch($, sid, { state: 'on', ...saved })
  await writeKeepwarm($, runStatus(prev, sid, saved.armedUntil))
  const facts = await factsForArm($, sid, now)
  if (!facts) {
    cancel(run) // the first real request sets the timer
    await syncOwnReserve($)
    return
  }
  if (run.busy) {
    // A fire is in progress (a ping may be out): no timer from facts that
    // reply may move. The fire runs once more when it ends and re-checks.
    cancel(run)
    run.again = true
    await syncOwnReserve($)
    return
  }
  schedule($, sid, run, nextFireAt(facts.lastRequestAt, saved.armedUntil, periodMs), now)
  await syncOwnReserve($)
}

/**
 * The facts armKeepwarm schedules from: $.state's, or, when this process has
 * none for this id (a new process: app restart, the desktop app resuming a
 * session it had stopped, laptop sleep), the store's copy, written back into
 * $.state once. Only a copy for this id, not compacted, and still inside the
 * cache lifetime: an older one would only ping a cold cache. Without this the
 * resumed session waited for a real request and sent no ping.
 */
async function factsForArm($: EngineInterface, sid: string, now: number): Promise<CacheFacts | undefined> {
  if (await readCacheAny($, sid)) return readCache($, sid) // compacted facts in $.state stay "no request yet"
  let stored: CacheFacts | undefined
  try {
    stored = parseCacheFacts(await $.store.get(cacheKey(sid)), sid)
  } catch {
    return undefined
  }
  if (!stored || stored.compacted) return undefined
  if (stored.lastRequestAt > now || now - stored.lastRequestAt >= CACHE_TTL_MS) return undefined
  await writeCache($, stored)
  return stored
}

/**
 * After a main-loop response: writes the cache facts (stamped at the step's
 * start) and restarts the 50-minute timer from this request, whatever the
 * switch says (the fire checks it). Never for subagents.
 */
export async function afterMainRequest($: EngineInterface, at: number, usage: TurnUsage): Promise<void> {
  const sid = await $.session.id()
  const facts: CacheFacts = {
    sid,
    lastRequestAt: at,
    inputTokens: num(usage.input_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    cacheWriteTokens: num(usage.cache_creation_input_tokens),
  }
  if (typeof usage.model === 'string' && usage.model) facts.model = usage.model
  try {
    const win = (await $.session.usage()).context.window
    if (typeof win === 'number' && Number.isFinite(win) && win > 0) facts.contextWindow = win
  } catch {
    // The context size is optional.
  }
  await writeCache($, facts)
  const run = runOf(sid)
  run.attempt = 0
  const saved = parseSaved(await $.store.get(switchKey(sid)))
  const now = await $.clock.now()
  schedule($, sid, run, nextFireAt(at, saved && saved.armedUntil > now ? saved.armedUntil : undefined, periodMs), now)
}

/** turn.step: stamps the main loop's requests. Subagent steps pass straight through. */
export const onStep: Hook<'turn.step'> = async function* ($, e, next) {
  if (e.agentId !== undefined) {
    const sub = yield* next(e)
    if (sub && sub.usage) await recordRequest($, sub.usage) // the reserve's rate counts subagents too; never throws
    return sub
  }
  let at: number | undefined
  try {
    at = await $.clock.now()
  } catch {
    at = undefined
  }
  const res = yield* next(e)
  if (at !== undefined && res && res.usage) {
    try {
      await afterMainRequest($, at, res.usage)
    } catch {
      // Keepwarm bookkeeping never holds up a turn.
    }
  }
  if (res && res.usage) {
    await recordRequest($, res.usage) // the reserve's effective tokens; never throws
    void syncOwnReserve($) // pings ahead moved with this request; not awaited, never throws
  }
  return res
}

/**
 * turn.complete: once per session, on the first main-loop turn that got a
 * response, a process with no five_hour window (API key) turns its switch off.
 * Kept in 8h mode too: a real response from a subscription process always
 * carries a five_hour window, so this only stops a process that has none.
 */
export const onTurnComplete: Hook<'turn.complete'> = async ($, e, next) => {
  const res = await next(e)
  if (e.agentId !== undefined || e.isAborted || !e.usage) return res
  try {
    const sid = await $.session.id()
    const run = runOf(sid)
    if (!run.windowChecked) {
      run.windowChecked = true
      const u = await $.session.usage()
      if (!u.rateLimits.some(w => w.kind === 'five_hour')) {
        const on = parseSaved(await $.store.get(switchKey(sid)))
        if (on) await stop($, sid, run, 'no-5h-window')
      }
    }
  } catch {
    // Best effort.
  }
  return res
}

/** session.start (process start, hot reload): read the test interval, re-arm from stored state. */
export async function onKeepwarmStart($: EngineInterface): Promise<void> {
  try {
    await loadInterval($)
    await armKeepwarm($)
  } catch {
    // Keepwarm never holds up a session start.
  }
}

/**
 * classic.SessionStart (after next): a new id after /clear or /resume drops
 * the other sessions' timers in this process, sets this session's switch
 * (new: the default; resumed: its own record), then arms.
 */
export async function onKeepwarmSessionStart($: EngineInterface, source: string): Promise<void> {
  try {
    const sid = await $.session.id()
    for (const [id, r] of runs) {
      if (id !== sid) {
        r.gen++
        cancel(r)
        runs.delete(id)
      }
    }
    try {
      await initSwitch($, source)
    } catch {
      // armKeepwarm still runs: it mirrors whatever the store holds for this id.
    }
    await armKeepwarm($)
  } catch {
    // Best effort.
  }
}

/** session.end: the ending session's timer stops; a reply still in flight is dropped. */
export function onKeepwarmEnd(sessionId: string): void {
  const r = runs.get(sessionId)
  if (!r) return
  r.gen++
  cancel(r)
  runs.delete(sessionId)
}
