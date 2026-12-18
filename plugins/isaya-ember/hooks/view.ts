// view: the band's view model. Pure: everything the band draws,
// already computed and formatted. The band only draws it; the
// keepwarm engine only feeds it (cache facts, switch, ping receipts).
//
// Dot counts come from the chosen band design.

import type { CacheFacts, SwitchMode, SwitchView, UsageWindow } from '../types'
import { CACHE_TTL_MS, cacheStatus } from './cache.ts'
import { allModelCosts, COST_LABEL, formatUsd, nextMessageCost, PRICES_AS_OF } from './cost.ts'
import type { ModelFamily } from './cost.ts'
import { effectiveSwitch, modeOf } from './state.ts'
import { runningFiveHourReset, windowView } from './windows.ts'
import type { WindowKind } from './windows.ts'

/** Dots per meter, from the band design: usage meters, idle track (last reply to cold), cache share, price stack, keepwarm pings. */
export const DOTS = { usage: 10, idle: 24, cache: 40, price: 12, pings: 5 } as const

/** One keepwarm ping as the keepwarm engine records it. `at`: ms since epoch; `ok`: the ping found or kept the cache. */
export type PingReceipt = { at: number; ok: boolean; cacheReadTokens?: number; usd?: number }

export type BandInput = {
  /** This session's id. */
  sid: string
  windows: readonly UsageWindow[]
  /** Facts of the last main-loop request; undefined before the first one. */
  cache?: CacheFacts
  /** The current main-loop model (from $.session.model()); falls back to cache.model. */
  model?: string
  /** Mirror of this session's switch ($.state `switch`). */
  switch?: SwitchView
  /** Keepwarm pings sent while the switch is on, oldest first. */
  receipts?: readonly PingReceipt[]
  /** The running 5H reset from state's fiveResetAt($, now): also counts the one another session saw, so the pill agrees with setSwitch before the first reply. */
  fiveResetAt?: number
  /** Pings the engine plans before the 5H reset, when it knows. */
  pingsPlanned?: number
  /** While keepwarm is on: when the cache goes cold if nobody comes back (ms; keepwarm's warmUntil). */
  warmUntil?: number
  /** Minutes east of UTC for clock texts ("18:40"); defaults to this machine's offset at `now`. */
  utcOffsetMin?: number
  /** This session's keepwarm reserve (reserve.ts readOwnReserve): effective tokens; `measured: false` = the flat start value. */
  reserve?: { tokens: number; measured: boolean; percent: number }
  /** The 5H guard is active in this session (reserve.ts checkGuard): the 5H meter shows RESERVED. */
  guardActive?: boolean
}

/** The reserve as the band shows it. */
export type ReserveModel = {
  measured: boolean
  /** Effective tokens; only meaningful when measured. */
  tokens: number
  percent: number
  /** "~75k reserve" (measured) or "5% reserve · learning" (flat start value). */
  label: string
}

export type MeterModel =
  | { name: '7D' | '5H'; state: 'none'; low: false; dots: 0; dotsOf: number }
  | {
      name: '7D' | '5H'
      state: 'open'
      percentLeft: number
      /** "60% left" */
      leftText: string
      low: boolean
      /** 5H only, while the guard is active in this session: the band shows RESERVED instead of the left text (and no LOW). */
      reserved?: boolean
      dots: number
      dotsOf: number
      resetsAt?: number
      /** Time to reset: "3d 9h", "4h 33m", "33m", "<1m". */
      resetText?: string
      /** Reset clock time: "18:40". */
      resetClock?: string
    }

export type CacheModel =
  | { state: 'none' }
  | {
      state: 'warm' | 'cold'
      minutesLeft: number
      idleMinutes: number
      /** Idle time: "12m", "1h 5m". */
      idleText: string
      tokens: number
      /** "84.2k" */
      tokensText: string
      /** Whole percent of the context window, when known. */
      contextPct?: number
      idleDots: number
      idleDotsOf: number
      cacheDots: number
      cacheDotsOf: number
      /** Cold only, model known: cost of the next send with a full cache write. */
      nextSendUsd?: number
      /** Cold only: "next send ≈ $1.84 est." (or "next send ≈ ? est." for an unknown model). */
      nextSendText?: string
    }

export type CostRow = {
  family: ModelFamily
  name: string
  usd: number
  /** "$1.84" */
  text: string
  you: boolean
  /** Bar height relative to the dearest row. */
  dots: number
  dotsOf: number
}

export type CostsModel = {
  /** warm: cached prices; cold: full cache write. Rows are empty before the first request. */
  mode: 'warm' | 'cold'
  label: typeof COST_LABEL
  asOf: string
  /** False when the current model is not in the table: no row is marked you. */
  modelKnown: boolean
  rows: CostRow[]
}

export type KeepwarmModel = {
  state: 'off' | 'on' | 'no-window'
  /** On only: 'reset' (until the 5H reset), '8h' or '12h' (8 / 12 hours from the click). */
  mode?: SwitchMode
  until?: number
  /** "18:40" */
  untilText?: string
  /** On only: time left until `until`, "h:mm" ("7:50", "0:45"); rounded down. */
  countdownText?: string
  /** On, after a request: the clock time the cache goes cold if nobody comes back ("21:16"). */
  warmUntilText?: string
  /** Same moment as a span from now ("5h 10m", "56m"): the top row's WARM time while keepwarm is on. */
  warmLeftText?: string
  /** "KEEPWARM → 18:40", "KEEPWARM", "KEEPWARM · NO WINDOW" */
  pillText: string
  pingsSent: number
  pingsPlanned?: number
  pingDots: number
  pingDotsOf: number
  lastReceipt?: { at: number; atText: string; ok: boolean; usd?: number; usdText?: string; cacheReadTokens?: number }
}

export type BandModel = {
  sevenDay: MeterModel
  fiveHour: MeterModel
  cache: CacheModel
  costs: CostsModel
  keepwarm: KeepwarmModel
  /** This session's reserve, when it has one. */
  reserve?: ReserveModel
  label: typeof COST_LABEL
}

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A span as the band shows it: "3d 9h" from a day, "4h 33m" from an hour, else "33m"; "<1m" under a minute; "0m" when none. Rounded down, never negative. */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m'
  if (ms < MINUTE) return '<1m'
  if (ms >= DAY) return `${Math.floor(ms / DAY)}d ${Math.floor((ms % DAY) / HOUR)}h`
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h ${Math.floor((ms % HOUR) / MINUTE)}m`
  return `${Math.floor(ms / MINUTE)}m`
}

/** A countdown "h:mm": "7:50", "0:45", "12:05"; rounded down to the minute, never negative. */
export function formatHm(ms: number): string {
  const m = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / MINUTE) : 0
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`
}

/** The local clock time "HH:MM" of `ms`, at `utcOffsetMin` minutes east of UTC. */
export function formatClock(ms: number, utcOffsetMin: number): string {
  const d = new Date(ms + utcOffsetMin * MINUTE)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

/** A token count: "950", "84.2k", "1.2M". */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(Math.round(n))
  if (n < 1e6) return `${trim1(n / 1000)}k`
  return `${trim1(n / 1e6)}M`
}

function trim1(x: number): string {
  return x.toFixed(1).replace(/\.0$/, '')
}

function dotsFor(share: number, of: number): number {
  if (!Number.isFinite(share) || share <= 0) return 0
  return Math.max(0, Math.min(of, Math.round(share * of)))
}

function meter(name: '7D' | '5H', list: readonly UsageWindow[], kind: WindowKind, now: number, off: number): MeterModel {
  const w = windowView(list, kind, now)
  if (w.state === 'none') return { name, state: 'none', low: false, dots: 0, dotsOf: DOTS.usage }
  const m: MeterModel = {
    name,
    state: 'open',
    percentLeft: w.percentLeft,
    leftText: `${w.percentLeft}% left`,
    low: w.low,
    dots: dotsFor(w.percentLeft / 100, DOTS.usage),
    dotsOf: DOTS.usage,
  }
  if (w.resetsAt !== undefined && w.msLeft !== undefined) {
    m.resetsAt = w.resetsAt
    m.resetText = formatSpan(w.msLeft)
    m.resetClock = formatClock(w.resetsAt, off)
  }
  return m
}

/** True while a 5H window runs: from this session's windows, or the reset given in input.fiveResetAt. */
function windowAhead(input: BandInput, now: number): boolean {
  if (runningFiveHourReset(input.windows, now) !== undefined) return true
  return typeof input.fiveResetAt === 'number' && input.fiveResetAt > now
}

/**
 * Everything the band draws, at `now`. The result depends on `now` (minutes
 * left, warm turning cold, the switch running out at armedUntil): only
 * $.state writes redraw the band, so the band needs its own redraw tick.
 */
export function bandModel(input: BandInput, now: number): BandModel {
  const off = typeof input.utcOffsetMin === 'number' ? input.utcOffsetMin : -new Date(now).getTimezoneOffset()
  const facts = input.cache && input.cache.sid === input.sid ? input.cache : undefined
  const model = input.model ?? facts?.model
  const c = cacheStatus(facts, now)

  // Cache pill and the idle / in-cache columns.
  let cache: CacheModel = { state: 'none' }
  let costs: CostsModel = { mode: 'cold', label: COST_LABEL, asOf: PRICES_AS_OF, modelKnown: nextMessageCost(model, 0).known, rows: [] }
  if (c.state !== 'none') {
    const cm: CacheModel = {
      state: c.state,
      minutesLeft: c.minutesLeft,
      idleMinutes: c.idleMinutes,
      idleText: formatSpan(c.idleMs),
      tokens: c.tokens,
      tokensText: formatTokens(c.tokens),
      idleDots: dotsFor(c.idleMs / CACHE_TTL_MS, DOTS.idle),
      idleDotsOf: DOTS.idle,
      cacheDots: dotsFor(c.contextShare ?? 0, DOTS.cache),
      cacheDotsOf: DOTS.cache,
    }
    if (c.contextShare !== undefined) cm.contextPct = Math.round(c.contextShare * 100)
    const mine = nextMessageCost(model, c.prefixTokens)
    if (!c.warm) {
      if (mine.known) {
        cm.nextSendUsd = mine.cold
        cm.nextSendText = `next send ≈ ${formatUsd(mine.cold)} ${COST_LABEL}`
      } else {
        cm.nextSendText = `next send ≈ ? ${COST_LABEL}`
      }
    }
    cache = cm

    const mode = c.warm ? 'warm' : 'cold'
    const all = allModelCosts(model, c.prefixTokens)
    const top = Math.max(0, ...all.map(r => r[mode]))
    costs = {
      mode,
      label: COST_LABEL,
      asOf: PRICES_AS_OF,
      modelKnown: mine.known,
      rows: all.map(r => ({
        family: r.family,
        name: r.name,
        usd: r[mode],
        text: formatUsd(r[mode]),
        you: r.you,
        dots: top > 0 ? Math.max(r[mode] > 0 ? 1 : 0, dotsFor(r[mode] / top, DOTS.price)) : 0,
        dotsOf: DOTS.price,
      })),
    }
  }

  // Keepwarm pill and column.
  const sw = effectiveSwitch(input.switch, input.sid, now)
  const receipts = input.receipts ?? []
  const kw: KeepwarmModel =
    sw.state === 'on'
      ? {
          state: 'on',
          mode: modeOf(sw),
          until: sw.armedUntil,
          untilText: formatClock(sw.armedUntil, off),
          countdownText: formatHm(sw.armedUntil - now),
          pillText: `KEEPWARM → ${formatClock(sw.armedUntil, off)}`,
          pingsSent: 0,
          pingDots: 0,
          pingDotsOf: DOTS.pings,
        }
      : !windowAhead(input, now)
        ? { state: 'no-window', pillText: 'KEEPWARM · NO WINDOW', pingsSent: 0, pingDots: 0, pingDotsOf: DOTS.pings }
        : { state: 'off', pillText: 'KEEPWARM', pingsSent: 0, pingDots: 0, pingDotsOf: DOTS.pings }
  kw.pingsSent = receipts.length
  kw.pingDots = Math.min(DOTS.pings, receipts.length)
  if (typeof input.pingsPlanned === 'number') kw.pingsPlanned = input.pingsPlanned
  if (kw.state === 'on' && typeof input.warmUntil === 'number' && input.warmUntil > now) {
    kw.warmUntilText = formatClock(input.warmUntil, off)
    kw.warmLeftText = formatSpan(input.warmUntil - now)
  }
  const last = receipts[receipts.length - 1]
  if (last) {
    const r: NonNullable<KeepwarmModel['lastReceipt']> = { at: last.at, atText: formatClock(last.at, off), ok: last.ok }
    if (typeof last.usd === 'number') {
      r.usd = last.usd
      r.usdText = formatUsd(last.usd)
    }
    if (typeof last.cacheReadTokens === 'number') r.cacheReadTokens = last.cacheReadTokens
    kw.lastReceipt = r
  }

  const fiveHour = meter('5H', input.windows, 'five_hour', now, off)
  if (input.guardActive === true && fiveHour.state === 'open') fiveHour.reserved = true
  const out: BandModel = {
    sevenDay: meter('7D', input.windows, 'seven_day', now, off),
    fiveHour,
    cache,
    costs,
    keepwarm: kw,
    label: COST_LABEL,
  }
  const r = input.reserve
  if (r && Number.isFinite(r.tokens) && Number.isFinite(r.percent)) {
    out.reserve = {
      measured: r.measured,
      tokens: r.tokens,
      percent: r.percent,
      label: r.measured ? `~${formatTokens(r.tokens)} reserve` : `${r.percent}% reserve · learning`,
    }
  }
  return out
}
