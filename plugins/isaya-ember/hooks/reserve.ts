// reserve: the keepwarm reserve (decision 0003). Pure math first, tested
// alone; then a thin store layer.
//
// While keepwarm is on, a session holds back enough of the 5H window for its
// pings still ahead. Its reserve is in "effective tokens" (one weighting for
// every request: input x 1, cache write, cache read and output x their price
// relative to input), turned into percent by a learned rate: effective tokens
// per 1% of the 5H window, measured from every request of every session.
//
// Store keys (one key per value; a session writes only its own keys):
//   eff:<sid>          number, this session's effective tokens, cumulative
//   reserve:<sid>      ReserveEntry, this session's reserve while keepwarm is on
//   reserve-off:<sid>  true while this session's `reserve off` switch is set
//   rate:last          Baseline, shared: the last 5H step seen
//   rate:samples       Sample[], shared: the last SAMPLES_KEPT samples
// The two `rate:` keys are shared and may race; a sample is keyed by
// (resetsAt, percent), so a double write is harmless. Store values are read
// at the moment of use, never kept in module variables, with one exception:
// the guard's sum of all sessions' reserves is kept for SUM_MEMO_MS (it runs
// on every tool call and band redraw), and dropped at once when this process
// writes or drops a reserve or flips a reserve switch.

import type { EngineInterface, ModelUsage } from 'claude-code'
import type { CacheFacts, PingReceiptValue, UsageWindow } from '../types'
import { familyOf, num, PRICE_TABLE } from './cost.ts'
import type { ModelFamily } from './cost.ts'
import { parseSaved, readWindows, savedDecision, switchKey } from './state.ts'
import type { SwitchDecision } from './state.ts'
import { findWindow, percentLeft, resetAtMs } from './windows.ts'

// ---------------------------------------------------------------- constants

/** Output price relative to input (est.; cost.ts prices the input side only). Anthropic's list prices: output = 5x input. */
export const OUTPUT_PER_INPUT = 5
/** The family whose ratios weigh a model cost.ts does not know. */
export const DEFAULT_FAMILY: ModelFamily = 'opus'
/** A ping's own small parts besides the cache read (est.): the prompt and the one-word reply. */
export const PING_INPUT_TOKENS = 100
export const PING_OUTPUT_TOKENS = 20
/** Samples kept across windows; the rate is their median once MIN_SAMPLES exist. */
export const SAMPLES_KEPT = 12
export const MIN_SAMPLES = 3
/** Reserve per keepwarm session before the rate is measured. */
export const FLAT_RESERVE_PERCENT = 5
/** Added to a measured reserve (rounded up first). */
export const MARGIN_PERCENT = 1
/** Two 5H reset times this close are the same window (readings can differ a little). */
export const RESET_TOLERANCE_MS = 10 * 60 * 1000

export const EFF_PREFIX = 'eff:'
export const RESERVE_PREFIX = 'reserve:'
export const RATE_LAST_KEY = 'rate:last'
export const RATE_SAMPLES_KEY = 'rate:samples'

export function effKey(sid: string): string {
  return `${EFF_PREFIX}${sid}`
}
export function reserveKey(sid: string): string {
  return `${RESERVE_PREFIX}${sid}`
}
/** Not under RESERVE_PREFIX, so the reserve scan never picks it up. */
export function reserveOffKey(sid: string): string {
  return `reserve-off:${sid}`
}

// ---------------------------------------------------------------- effective tokens

export type TokenCounts = Partial<Pick<ModelUsage, 'input_tokens' | 'output_tokens' | 'cache_read_input_tokens' | 'cache_creation_input_tokens'>>
/** Multipliers per token kind, input = 1. */
export type Weights = { input: number; write: number; read: number; output: number }

/**
 * The weights for a model: price relative to input from cost.ts's table
 * (cache write at the 1 h price, as cost.ts assumes), output x OUTPUT_PER_INPUT.
 * An unknown model weighs as DEFAULT_FAMILY.
 */
export function weightsFor(model: string | undefined): Weights {
  const r = PRICE_TABLE[familyOf(model) ?? DEFAULT_FAMILY].rate
  return { input: 1, write: r.write1h / r.input, read: r.read / r.input, output: OUTPUT_PER_INPUT }
}

/** One request's effective tokens: the one weighting used for everything. */
export function effectiveTokens(model: string | undefined, u: TokenCounts): number {
  const w = weightsFor(model)
  return num(u.input_tokens) * w.input + num(u.cache_creation_input_tokens) * w.write + num(u.cache_read_input_tokens) * w.read + num(u.output_tokens) * w.output
}

/** The last ping that found the cache warm and read something, or undefined. */
export function lastGoodReceipt(receipts: readonly PingReceiptValue[] | undefined): PingReceiptValue | undefined {
  if (!receipts) return undefined
  for (let i = receipts.length - 1; i >= 0; i--) {
    const r = receipts[i]
    if (r && r.ok && num(r.cacheReadTokens) > 0) return r
  }
  return undefined
}

/**
 * Effective tokens of one ping: the cache read of the last good receipt, else
 * of the whole cache (`cacheTokens`), plus the ping's small input and output.
 * Undefined when neither is known.
 */
export function pingCost(model: string | undefined, from: { receipts?: readonly PingReceiptValue[]; cacheTokens?: number }): number | undefined {
  const read = num(lastGoodReceipt(from.receipts)?.cacheReadTokens) || num(from.cacheTokens)
  if (read <= 0) return undefined
  return effectiveTokens(model, { cache_read_input_tokens: read, input_tokens: PING_INPUT_TOKENS, output_tokens: PING_OUTPUT_TOKENS })
}

// ---------------------------------------------------------------- learned rate

/** One measured step: effective tokens per 1% of the 5H window. */
export type Sample = { resetsAt: number; percent: number; tokensPerPercent: number }
/** The last step seen. `partial`: set from scratch, so the next step lacks tokens from before it and is dropped. */
export type Baseline = { resetsAt: number; percent: number; effSum: number; partial: boolean }
/** A running 5H reading and the effective-token sum of all sessions at that moment. */
export type Reading = { resetsAt: number; percentUsed: number; effSum: number }

/** Whole percent: steps are whole points (readings may carry one decimal). */
export function wholePercent(p: number): number {
  return Number.isFinite(p) ? Math.floor(p + 1e-9) : 0
}

/** True when two reset times name the same 5H window. */
export function sameReset(a: number, b: number): boolean {
  return Math.abs(a - b) <= RESET_TOLERANCE_MS
}

/**
 * One reading against the last baseline. A new baseline (none yet, a new
 * reset time, a downward move, or a smaller token sum) is partial and gives
 * no sample; the first step after a partial baseline gives none either. A
 * step up from a full baseline gives one sample: tokens since / points moved
 * (a jump of 2 splits the tokens). A step with no tokens since gives none.
 * `changed`: the baseline must be written.
 */
export function learnStep(prev: Baseline | undefined, r: Reading): { baseline: Baseline; changed: boolean; sample?: Sample } {
  const percent = wholePercent(r.percentUsed)
  const fresh: Baseline = { resetsAt: r.resetsAt, percent, effSum: r.effSum, partial: true }
  if (!prev || !sameReset(prev.resetsAt, r.resetsAt) || r.effSum < prev.effSum) {
    return { baseline: fresh, changed: true }
  }
  // Same window: % used never goes down, so a lower reading is stale or racing: keep the baseline.
  if (percent <= prev.percent) return { baseline: prev, changed: false }
  const baseline: Baseline = { resetsAt: prev.resetsAt, percent, effSum: r.effSum, partial: false }
  const tokens = r.effSum - prev.effSum
  if (prev.partial || tokens <= 0) return { baseline, changed: true }
  return { baseline, changed: true, sample: { resetsAt: prev.resetsAt, percent, tokensPerPercent: tokens / (percent - prev.percent) } }
}

/** The list with `s` added at the end, unless a sample for the same (window, percent) is there; the last SAMPLES_KEPT kept. */
export function addSample(samples: readonly Sample[], s: Sample): Sample[] {
  if (samples.some(x => x.percent === s.percent && sameReset(x.resetsAt, s.resetsAt))) return [...samples]
  return [...samples, s].slice(-SAMPLES_KEPT)
}

/**
 * Effective tokens per 1%, once MIN_SAMPLES exist: the median, so one odd
 * step (usage from elsewhere that no session recorded, a burst split badly
 * across a step) does not move the rate.
 */
export function rateOf(samples: readonly Sample[]): number | undefined {
  const v = samples.map(s => s.tokensPerPercent).filter(x => Number.isFinite(x) && x > 0).sort((a, b) => a - b)
  if (v.length < MIN_SAMPLES) return undefined
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2
}

export function parseBaseline(raw: unknown): Baseline | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const b = raw as Record<string, unknown>
  if (![b.resetsAt, b.percent, b.effSum].every(x => typeof x === 'number' && Number.isFinite(x))) return undefined
  return { resetsAt: b.resetsAt as number, percent: b.percent as number, effSum: b.effSum as number, partial: b.partial !== false }
}

export function parseSamples(raw: unknown): Sample[] {
  if (!Array.isArray(raw)) return []
  const out: Sample[] = []
  for (const x of raw) {
    if (typeof x !== 'object' || x === null) continue
    const s = x as Record<string, unknown>
    if ([s.resetsAt, s.percent, s.tokensPerPercent].every(v => typeof v === 'number' && Number.isFinite(v))) {
      out.push({ resetsAt: s.resetsAt as number, percent: s.percent as number, tokensPerPercent: s.tokensPerPercent as number })
    }
  }
  return out
}

// ---------------------------------------------------------------- reserve

/** A session's reserve. `measured`: from the learned rate (false = the flat start value). */
export type Reserve = { percent: number; tokens: number; measured: boolean }
/** A reserve as stored, with its keepwarm end time and when it was written. */
export type ReserveEntry = Reserve & { until: number; at: number }

/** Reserve tokens = cost per ping x pings left (0 when either is unknown or none). */
export function reserveTokens(costPerPing: number | undefined, pingsLeft: number): number {
  const n = Number.isFinite(pingsLeft) && pingsLeft > 0 ? Math.floor(pingsLeft) : 0
  return n > 0 ? num(costPerPing) * n : 0
}

/**
 * The reserve for `pingsLeft` pings. No pings left → 0%. Rate or cost
 * unknown → FLAT_RESERVE_PERCENT, not measured. Else tokens / rate rounded up
 * (a float hair over a whole number does not round up) + MARGIN_PERCENT.
 */
export function reserveFor(input: { pingsLeft: number; costPerPing?: number; rate?: number }): Reserve {
  const tokens = reserveTokens(input.costPerPing, input.pingsLeft)
  if (!(input.pingsLeft > 0)) return { percent: 0, tokens: 0, measured: input.rate !== undefined }
  const rate = input.rate
  if (rate === undefined || !(rate > 0) || tokens <= 0) return { percent: FLAT_RESERVE_PERCENT, tokens, measured: false }
  return { percent: Math.ceil(tokens / rate - 1e-9) + MARGIN_PERCENT, tokens, measured: true }
}

export function parseEntry(raw: unknown): ReserveEntry | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const e = raw as Record<string, unknown>
  if (![e.percent, e.tokens, e.until, e.at].every(x => typeof x === 'number' && Number.isFinite(x))) return undefined
  return { percent: e.percent as number, tokens: e.tokens as number, measured: e.measured === true, until: e.until as number, at: e.at as number }
}

/**
 * The sum of live reserve percents. An entry counts while `until` is ahead
 * and its session's keepwarm switch record is still on (keepwarm stops on
 * its own, cache gone or used up, without removing the entry).
 */
export function liveReserveSum(list: readonly { entry: ReserveEntry | undefined; switchOn: boolean }[], now: number): number {
  let sum = 0
  for (const x of list) if (x.entry && x.switchOn && x.entry.until > now) sum += Math.max(0, x.entry.percent)
  return sum
}

/** What the guard decided. Inactive carries why; active carries the figures and the reset that lifts it. */
export type Guard =
  | { active: false; reason: 'keepwarm-off' | 'reserve-off' | 'no-window' | 'no-reserve' | 'above' }
  | { active: true; percentLeft: number; reserveSum: number; resetsAt: number }

/**
 * Active when this session has keepwarm on, its reserve switch on, a running
 * 5H window with a known reset (`now < resetsAt`: lifts by the clock), a
 * reserve to protect (sum > 0) and 5H percent left ≤ the sum.
 */
export function guardDecision(input: { keepwarmOn: boolean; reserveOn: boolean; five: UsageWindow | undefined; reserveSum: number; now: number }): Guard {
  if (!input.keepwarmOn) return { active: false, reason: 'keepwarm-off' }
  if (!input.reserveOn) return { active: false, reason: 'reserve-off' }
  const at = resetAtMs(input.five)
  if (!input.five || at === undefined || !(input.now < at)) return { active: false, reason: 'no-window' }
  if (!(input.reserveSum > 0)) return { active: false, reason: 'no-reserve' }
  const left = percentLeft(input.five)
  if (left > input.reserveSum) return { active: false, reason: 'above' }
  return { active: true, percentLeft: left, reserveSum: input.reserveSum, resetsAt: at }
}

/** What this session's reserve is computed from. */
export type ReserveFacts = { on: boolean; until?: number; pingsLeft: number; receipts: readonly PingReceiptValue[]; cacheTokens?: number; model?: string; testPercent?: number }

/**
 * Gathers ReserveFacts from what keepwarm and state already give:
 * `decision` (state.getSwitch), `pingsPlanned` (keepwarm.keepwarmBand: pings
 * still ahead, the next included, so it IS pings left: sent pings are not in
 * it), `receipts` (this run's), `cache` (state.readCache).
 */
export function reserveFacts(input: { decision: SwitchDecision; pingsPlanned?: number; receipts?: readonly PingReceiptValue[]; cache?: CacheFacts }): ReserveFacts {
  const d = input.decision
  const facts: ReserveFacts = { on: d.state === 'on', pingsLeft: d.state === 'on' ? num(input.pingsPlanned) : 0, receipts: input.receipts ?? [] }
  if (d.state === 'on') facts.until = d.armedUntil
  const c = input.cache
  if (c) {
    facts.cacheTokens = num(c.inputTokens) + num(c.cacheReadTokens) + num(c.cacheWriteTokens)
    if (c.model) facts.model = c.model
  }
  return facts
}

// ---------------------------------------------------------------- store layer

/** Records on this process run one after another (parallel subagent steps would lose increments). Holds no store values. */
let queue: Promise<void> = Promise.resolve()

/** Test helper: resolves when every queued record has finished. */
export function reserveIdle(): Promise<void> {
  return queue
}

/**
 * Adds one request's effective tokens to this session's `eff:` key, then
 * (unless `learn: false`) checks the 5H reading for a step. Main loop,
 * subagents and pings all call it; a ping passes `learn: false` (its reading
 * may be the main loop's old one). Never throws.
 */
export async function recordRequest($: EngineInterface, usage: TokenCounts & { model?: string }, opts: { model?: string; learn?: boolean } = {}): Promise<void> {
  const before = queue
  let release: () => void = () => {}
  queue = new Promise<void>(resolve => {
    release = resolve
  })
  try {
    await before
    await recordNow($, usage, opts)
  } catch {
    // Bookkeeping never holds up a request.
  } finally {
    release()
  }
}

async function recordNow($: EngineInterface, usage: TokenCounts & { model?: string }, opts: { model?: string; learn?: boolean }): Promise<void> {
  const sid = await $.session.id()
  const eff = effectiveTokens(opts.model ?? usage.model, usage)
  if (eff > 0) await $.store.set(effKey(sid), num(await $.store.get(effKey(sid))) + eff)
  if (opts.learn !== false) await observeRate($)
}

/** The sum of every session's `eff:` key. */
export async function readEffSum($: EngineInterface): Promise<number> {
  let sum = 0
  for (const k of await $.store.keys()) if (k.startsWith(EFF_PREFIX)) sum += num(await $.store.get(k))
  return sum
}

/** Reads the live 5H window (free) and learns from a step. Skips without a running window. Returns the step, for tests. */
export async function observeRate($: EngineInterface): Promise<ReturnType<typeof learnStep> | undefined> {
  const now = await $.clock.now()
  const five = findWindow((await $.session.usage()).rateLimits, 'five_hour')
  const at = resetAtMs(five)
  if (!five || at === undefined || at <= now) return undefined
  const effSum = await readEffSum($)
  const step = learnStep(parseBaseline(await $.store.get(RATE_LAST_KEY)), { resetsAt: at, percentUsed: five.percentUsed, effSum })
  if (step.changed) await $.store.set(RATE_LAST_KEY, step.baseline)
  if (step.sample) {
    const samples = parseSamples(await $.store.get(RATE_SAMPLES_KEY))
    const next = addSample(samples, step.sample)
    if (next.length !== samples.length || next[next.length - 1] !== samples[samples.length - 1]) await $.store.set(RATE_SAMPLES_KEY, next)
  }
  return step
}

export async function readSamples($: EngineInterface): Promise<Sample[]> {
  return parseSamples(await $.store.get(RATE_SAMPLES_KEY))
}

/** The learned rate (effective tokens per 1%), or undefined before MIN_SAMPLES. */
export async function readRate($: EngineInterface): Promise<number | undefined> {
  return rateOf(await readSamples($))
}

/** This session's `reserve on|off` switch (default on). */
export async function getReserveSwitch($: EngineInterface): Promise<'on' | 'off'> {
  return (await $.store.get(reserveOffKey(await $.session.id()))) === true ? 'off' : 'on'
}

/** Sets this session's switch. Off also drops this session's reserve entry: it then neither guards nor holds a reserve. */
export async function setReserveSwitch($: EngineInterface, v: unknown): Promise<{ ok: true; value: 'on' | 'off' } | { ok: false; reason: 'bad-value' }> {
  if (v !== 'on' && v !== 'off') return { ok: false, reason: 'bad-value' }
  forgetReserveSum()
  const sid = await $.session.id()
  if (v === 'off') {
    await $.store.set(reserveOffKey(sid), true)
    await $.store.delete(reserveKey(sid))
  } else {
    await $.store.delete(reserveOffKey(sid))
  }
  return { ok: true, value: v }
}

/** Removes this session's reserve entry (only its own key). */
export async function dropReserve($: EngineInterface): Promise<void> {
  forgetReserveSum()
  await $.store.delete(reserveKey(await $.session.id()))
}

/**
 * Writes this session's reserve from `facts`, or removes it when keepwarm is
 * off, the reserve switch is off or no pings are left. Returns what it wrote.
 */
export async function syncReserve($: EngineInterface, facts: ReserveFacts): Promise<ReserveEntry | undefined> {
  const now = await $.clock.now()
  if (!facts.on || facts.until === undefined || !(facts.until > now) || (await getReserveSwitch($)) === 'off') {
    await dropReserve($)
    return undefined
  }
  const computed = reserveFor({ pingsLeft: facts.pingsLeft, costPerPing: pingCost(facts.model, facts), rate: await readRate($) })
  // local.json's reserveTestPercent (live guard test) replaces the percent while pings are left.
  const r = computed.percent > 0 && facts.testPercent !== undefined ? { ...computed, percent: facts.testPercent } : computed
  if (r.percent <= 0) {
    await dropReserve($)
    return undefined
  }
  const entry: ReserveEntry = { ...r, until: facts.until, at: now }
  forgetReserveSum()
  await $.store.set(reserveKey(await $.session.id()), entry)
  return entry
}

/** This session's stored reserve entry, or undefined (none, unreadable, or past its `until`). */
export async function readOwnReserve($: EngineInterface, now: number): Promise<ReserveEntry | undefined> {
  const e = parseEntry(await $.store.get(reserveKey(await $.session.id())))
  return e && e.until > now ? e : undefined
}

/** How long checkGuard reuses the sum of all sessions' reserves (another session's change shows within this time). */
export const SUM_MEMO_MS = 5000

/** The last sum checkGuard read, per session id. Holds no value used for a write. */
let sumMemo: { sid: string; at: number; sum: number } | undefined

/** Drops the remembered sum: this process changed a reserve or a reserve switch (also for tests). */
export function forgetReserveSum(): void {
  sumMemo = undefined
}

/** readReserveSum, reused for SUM_MEMO_MS per session id (a clock that goes back reads again). */
async function memoReserveSum($: EngineInterface, sid: string, now: number): Promise<number> {
  const m = sumMemo
  if (m && m.sid === sid && now >= m.at && now - m.at < SUM_MEMO_MS) return m.sum
  const sum = await readReserveSum($, now)
  sumMemo = { sid, at: now, sum }
  return sum
}

/** The sum of live reserve percents of all sessions (this one included). */
export async function readReserveSum($: EngineInterface, now: number): Promise<number> {
  const list: { entry: ReserveEntry | undefined; switchOn: boolean }[] = []
  for (const k of await $.store.keys()) {
    if (!k.startsWith(RESERVE_PREFIX)) continue
    const sid = k.slice(RESERVE_PREFIX.length)
    const entry = parseEntry(await $.store.get(k))
    const switchOn = savedDecision(parseSaved(await $.store.get(switchKey(sid))), now).state === 'on'
    list.push({ entry, switchOn })
  }
  return liveReserveSum(list, now)
}

/** The guard for this session now: its switches, the held 5H window and the live reserve sum. */
export async function checkGuard($: EngineInterface, now?: number): Promise<Guard> {
  const at = now ?? (await $.clock.now())
  const sid = await $.session.id()
  const keepwarmOn = savedDecision(parseSaved(await $.store.get(switchKey(sid))), at).state === 'on'
  const reserveOn = (await getReserveSwitch($)) === 'on'
  const five = findWindow(await readWindows($), 'five_hour')
  const reserveSum = keepwarmOn && reserveOn ? await memoReserveSum($, sid, at) : 0
  return guardDecision({ keepwarmOn, reserveOn, five, reserveSum, now: at })
}
