// Node tests of the core: keepwarm switch and default (state), windows
// (usage), cache, cost and the band view model. No engine and no model
// calls: a fake `$` per session shares one fake store, as several Claude
// Code processes share the plugin's store file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'

import {
  armDecision,
  DEFAULT_KEY,
  effectiveSwitch,
  FIVE_KEY,
  getDefault,
  getSwitch,
  initSwitch,
  parseDefault,
  readCache,
  readSwitchView,
  resolveStartSwitch,
  setDefault,
  setSwitch,
  SHIPPED_DEFAULT,
  switchKey,
  writeCache,
  writeWindows,
} from '../hooks/state.ts'
import { isLow, LOW_BELOW, onMeasure, percentLeft, runningFiveHourReset, windowView } from '../hooks/usage.ts'
import { CACHE_TTL_MS, cacheStatus } from '../hooks/cache.ts'
import { allModelCosts, COST_LABEL, familyOf, formatUsd, nextMessageCost, PRICE_TABLE, PRICES_AS_OF } from '../hooks/cost.ts'
import { bandModel, DOTS, formatClock, formatSpan, formatTokens } from '../hooks/view.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60 * 1000
const HOUR = 60 * MIN
const RESET = NOW + 4 * HOUR + 33 * MIN // 20:33Z
const iso = ms => new Date(ms).toISOString()
const five = (percentUsed, resetsAt = RESET) => ({ kind: 'five_hour', percentUsed, resetsAt: iso(resetsAt) })
const seven = (percentUsed, resetsAt = NOW + 3 * 24 * HOUR + 9 * HOUR + 20 * MIN) => ({ kind: 'seven_day', percentUsed, resetsAt: iso(resetsAt) })

/** One store shared by every fake session. Each op yields first, so concurrent calls interleave. */
function fakeStore() {
  const map = new Map()
  return {
    map,
    api: {
      get: async key => {
        await tick()
        const v = map.get(key)
        return v === undefined ? undefined : JSON.parse(JSON.stringify(v))
      },
      set: async (key, value) => {
        await tick()
        map.set(key, JSON.parse(JSON.stringify(value)))
      },
      delete: async key => {
        await tick()
        map.delete(key)
      },
      keys: async () => [...map.keys()],
    },
  }
}

/** A fake engine for one session: its own $.state, the shared store, a settable clock. */
function session(store, sid, { now = NOW, windows = [] } = {}) {
  const state = new Map()
  const clock = { now }
  const $ = {
    clock: { now: async () => clock.now },
    store: store.api,
    session: { id: async () => sid, usage: async () => ({ startedAt: 0, context: { window: 200000 }, rateLimits: windows }) },
    state: {
      get: async ref => ({ value: state.get(ref.key), version: 0 }),
      set: async (ref, value) => {
        state.set(ref.key, JSON.parse(JSON.stringify(value)))
        return { isSet: true, version: 1 }
      },
    },
  }
  return { $, state, clock, windows: list => writeWindows($, list) }
}

// ------------------------------------------------------------ switch and default

test('two sessions: setting one switch leaves the other unchanged', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  const b = session(store, 'sid-b')
  await a.windows([five(20)])
  await b.windows([five(20)])

  assert.deepEqual(await setSwitch(a.$, 'on'), { ok: true, state: 'on', armedUntil: RESET })
  assert.deepEqual(await getSwitch(a.$), { state: 'on', armedUntil: RESET })
  assert.deepEqual(await getSwitch(b.$), { state: 'off' })

  await setSwitch(b.$, 'on')
  await setSwitch(a.$, 'off')
  assert.deepEqual(await getSwitch(a.$), { state: 'off' })
  assert.deepEqual(await getSwitch(b.$), { state: 'on', armedUntil: RESET })
  assert.equal(store.map.has(switchKey('sid-a')), false)
  assert.deepEqual(await readSwitchView(a.$), { sid: 'sid-a', state: 'off' })
  assert.deepEqual(await readSwitchView(b.$), { sid: 'sid-b', state: 'on', armedUntil: RESET })
})

test('the default ships off; a new session starts off', async () => {
  assert.equal(SHIPPED_DEFAULT, 'off')
  const store = fakeStore()
  const a = session(store, 'sid-a')
  await a.windows([five(20)])
  assert.equal(await getDefault(a.$), 'off')
  assert.deepEqual(await initSwitch(a.$, 'startup'), { state: 'off' })
})

test('default on: a new session starts on; changing the default later leaves running sessions alone', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  await a.windows([five(20)])
  assert.deepEqual(await setDefault(a.$, 'on'), { ok: true, value: 'on' })
  assert.deepEqual(await initSwitch(a.$, 'startup'), { state: 'on', armedUntil: RESET })

  const b = session(store, 'sid-b')
  await setDefault(b.$, 'off')
  assert.deepEqual(await getSwitch(a.$), { state: 'on', armedUntil: RESET })
  assert.deepEqual(await initSwitch(b.$, 'startup'), { state: 'off' })
  assert.deepEqual(await setDefault(b.$, 'maybe'), { ok: false, reason: 'bad-value' })
  assert.equal(await getDefault(b.$), 'off')
})

test('default on but no 5H window: a new session starts off', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  await setDefault(a.$, 'on')
  assert.deepEqual(await initSwitch(a.$, 'startup'), { state: 'off' })
  // A window whose reset has passed is no window either.
  const b = session(store, 'sid-b')
  await b.windows([five(20, NOW - MIN)])
  assert.deepEqual(await initSwitch(b.$, 'clear'), { state: 'off' })
})

test('default on, first response not in yet: the 5H reset another session saw counts', async () => {
  const store = fakeStore()
  const seen = session(store, 'sid-a')
  const next = async e => ({ changed: e.changed })
  await onMeasure(seen.$, { changed: ['rateLimits'], rateLimits: [five(20)], context: { window: 1 } }, next)
  assert.deepEqual(store.map.get(FIVE_KEY), { resetsAt: RESET })

  const fresh = session(store, 'sid-b') // no windows of its own yet
  await setDefault(fresh.$, 'on')
  assert.deepEqual(await initSwitch(fresh.$, 'startup'), { state: 'on', armedUntil: RESET })

  // Once that reset has passed, it no longer counts.
  const late = session(store, 'sid-c', { now: RESET + 1 })
  assert.deepEqual(await initSwitch(late.$, 'startup'), { state: 'off' })
})

test('resume: keeps the switch before armedUntil, off after it; unknown id or fork: off', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  await a.windows([five(20)])
  await setSwitch(a.$, 'on')
  await setDefault(a.$, 'on')

  const before = session(store, 'sid-a', { now: RESET - MIN })
  assert.deepEqual(await initSwitch(before.$, 'resume'), { state: 'on', armedUntil: RESET })

  const after = session(store, 'sid-a', { now: RESET })
  assert.deepEqual(await initSwitch(after.$, 'resume'), { state: 'off' })
  assert.equal(store.map.has(switchKey('sid-a')), false)

  // A resume under an id we have no record of is off, whatever the default.
  const unknown = session(store, 'sid-new', { windows: [five(20)] })
  await unknown.windows([five(20)])
  assert.deepEqual(await initSwitch(unknown.$, 'resume'), { state: 'off' })
  assert.deepEqual(await initSwitch(unknown.$, 'fork'), { state: 'off' })
})

test('arming with no 5H window is refused (no-window) and stays off', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  assert.deepEqual(await setSwitch(a.$, 'on'), { ok: false, reason: 'no-window' })
  assert.deepEqual(await getSwitch(a.$), { state: 'off' })
  assert.equal(store.map.has(switchKey('sid-a')), false)

  await a.windows([five(20, NOW)]) // reset exactly now: already past
  assert.deepEqual(await setSwitch(a.$, 'on'), { ok: false, reason: 'no-window' })
  await a.windows([{ kind: 'five_hour', percentUsed: 20 }]) // no reset time
  assert.deepEqual(await setSwitch(a.$, 'on'), { ok: false, reason: 'no-window' })
  assert.deepEqual(await setSwitch(a.$, 'yes'), { ok: false, reason: 'bad-value' })
  assert.deepEqual(armDecision(undefined, NOW), { ok: false, reason: 'no-window' })
})

test('pure start rules: compact keeps, unknown sources fall back to the saved record', () => {
  const saved = { armedUntil: RESET }
  assert.deepEqual(resolveStartSwitch({ source: 'compact', def: 'off', saved, fiveResetAt: RESET, now: NOW }), { state: 'on', armedUntil: RESET })
  assert.deepEqual(resolveStartSwitch({ source: 'something-new', def: 'on', saved: undefined, fiveResetAt: RESET, now: NOW }), { state: 'off' })
  assert.deepEqual(resolveStartSwitch({ source: 'startup', def: 'on', saved, fiveResetAt: undefined, now: NOW }), { state: 'off' })
})

test('the switch mirror only counts for its own session and until armedUntil', () => {
  const view = { sid: 'sid-a', state: 'on', armedUntil: RESET }
  assert.deepEqual(effectiveSwitch(view, 'sid-a', NOW), { state: 'on', armedUntil: RESET })
  assert.deepEqual(effectiveSwitch(view, 'sid-b', NOW), { state: 'off' })
  assert.deepEqual(effectiveSwitch(view, 'sid-a', RESET), { state: 'off' })
  assert.deepEqual(effectiveSwitch(undefined, 'sid-a', NOW), { state: 'off' })
})

test('atomic default: concurrent writers never leave a half value', async () => {
  const store = fakeStore()
  const writers = Array.from({ length: 6 }, (_, i) => session(store, `sid-${i}`))
  const reads = []
  const ops = []
  for (let round = 0; round < 20; round++) {
    writers.forEach((w, i) => ops.push(setDefault(w.$, (round + i) % 2 ? 'on' : 'off')))
    // A foreign or torn write: never a valid value.
    ops.push(store.api.set(DEFAULT_KEY, ['o', '{"', null, 42, 'ON', { v: 'on' }][round % 6]))
    writers.forEach(w => ops.push(getDefault(w.$).then(v => reads.push(v))))
  }
  await Promise.all(ops)
  assert.ok(reads.length > 0)
  for (const v of reads) assert.ok(v === 'on' || v === 'off', `read ${JSON.stringify(v)}`)
  // The key holds one whole value; garbage reads as the shipped default.
  for (const raw of ['o', '{"', null, 42, 'ON', { v: 'on' }, undefined]) assert.equal(parseDefault(raw), SHIPPED_DEFAULT)
  await setDefault(writers[0].$, 'on')
  assert.equal(store.map.get(DEFAULT_KEY), 'on')
  assert.equal(await getDefault(writers[5].$), 'on')
})

test('cache facts: plain copies, only for their own session', async () => {
  const store = fakeStore()
  const a = session(store, 'sid-a')
  assert.equal(await readCache(a.$, 'sid-a'), undefined)
  await writeCache(a.$, { sid: 'sid-a', lastRequestAt: NOW, cacheReadTokens: 10, cacheWriteTokens: 5, model: 'claude-opus-5-5', extra: 1 })
  assert.deepEqual(await readCache(a.$, 'sid-a'), { sid: 'sid-a', lastRequestAt: NOW, cacheReadTokens: 10, cacheWriteTokens: 5, model: 'claude-opus-5-5' })
  assert.equal(await readCache(a.$, 'sid-other'), undefined)
})

// ------------------------------------------------------------ usage windows

test('5H: 15% left is not low, 14% is; the shown (rounded) figure decides', () => {
  assert.equal(LOW_BELOW, 15)
  assert.equal(isLow(five(85)), false)
  assert.equal(isLow(five(86)), true)
  assert.equal(isLow(five(85.4)), false) // shows 15% left
  assert.equal(isLow(five(85.6)), true) // shows 14% left
  const v = windowView([five(86)], 'five_hour', NOW)
  assert.deepEqual(v, { state: 'open', percentUsed: 86, percentLeft: 14, low: true, resetsAt: RESET, msLeft: RESET - NOW })
  assert.equal(percentLeft(five(-5)), 100)
})

test('windows: missing, reset passed, or no reset time', () => {
  assert.deepEqual(windowView([], 'five_hour', NOW), { state: 'none' })
  assert.deepEqual(windowView([five(40, NOW - 1)], 'five_hour', NOW), { state: 'none' })
  assert.deepEqual(windowView([five(40, NOW)], 'five_hour', NOW), { state: 'none' })
  assert.deepEqual(windowView([{ kind: 'seven_day', percentUsed: 40 }], 'seven_day', NOW), { state: 'open', percentUsed: 40, percentLeft: 60, low: false })
  assert.deepEqual(windowView([{ kind: 'five_hour', percentUsed: 1, resetsAt: 'not a date' }], 'five_hour', NOW), { state: 'open', percentUsed: 1, percentLeft: 99, low: false })
  assert.equal(runningFiveHourReset([five(40)], NOW), RESET)
  assert.equal(runningFiveHourReset([five(40, NOW - 1)], NOW), undefined)
  assert.equal(runningFiveHourReset([seven(40)], NOW), undefined)
})

// ------------------------------------------------------------ cache

test('cache: warm just before the TTL, cold from it; none before the first request', () => {
  assert.equal(CACHE_TTL_MS, 60 * MIN)
  const facts = { sid: 's', lastRequestAt: NOW, inputTokens: 500, cacheReadTokens: 80_000, cacheWriteTokens: 4_000, contextWindow: 200_000 }
  const warm = cacheStatus(facts, NOW + CACHE_TTL_MS - 1)
  assert.equal(warm.state, 'warm')
  assert.equal(warm.minutesLeft, 1)
  assert.equal(warm.idleMinutes, 59)
  assert.equal(warm.tokens, 84_000)
  assert.equal(warm.prefixTokens, 84_500)
  assert.equal(warm.contextShare, 0.42)

  const cold = cacheStatus(facts, NOW + CACHE_TTL_MS)
  assert.equal(cold.state, 'cold')
  assert.equal(cold.warm, false)
  assert.equal(cold.minutesLeft, 0)
  assert.equal(cold.msLeft, 0)

  assert.deepEqual(cacheStatus(undefined, NOW), { state: 'none' })
  // A clock that runs behind the stamp never gives negative idle time.
  assert.equal(cacheStatus(facts, NOW - 5000).idleMs, 0)
  assert.equal(cacheStatus({ sid: 's', lastRequestAt: NOW, cacheReadTokens: 1, cacheWriteTokens: 0 }, NOW).contextShare, undefined)
})

// ------------------------------------------------------------ cost

test('cost: cold costs more than warm for every model; every figure says est.', () => {
  assert.equal(COST_LABEL, 'est.')
  assert.equal(PRICES_AS_OF, '2026-11-03')
  const rows = allModelCosts('claude-opus-5-5', 100_000)
  assert.deepEqual(rows.map(r => [r.family, r.you]), [['fable', false], ['opus', true], ['sonnet', false], ['haiku', false]])
  for (const r of rows) {
    assert.ok(r.cold > r.warm, r.family)
    assert.equal(r.label, 'est.')
  }
  const opus = nextMessageCost('claude-opus-5-5', 100_000)
  assert.equal(opus.known, true)
  assert.equal(opus.exact, true)
  assert.ok(Math.abs(opus.cold - 0.8) < 1e-9) // 100k x $8 (1 h write)
  assert.ok(Math.abs(opus.warm - 0.02) < 1e-9) // 100k x $0.20 (read)
  assert.equal(opus.label, 'est.')
})

test('cost: model names in any form; unknown model falls back to known: false', () => {
  assert.equal(familyOf('us.anthropic.claude-sonnet-5-5[1m]'), 'sonnet')
  assert.equal(familyOf('Opus 5.5'), 'opus')
  assert.equal(familyOf('haiku'), 'haiku')
  assert.equal(familyOf('claude-mythos-5-2'), 'fable')
  assert.equal(familyOf('gpt-x'), undefined)
  assert.equal(familyOf(undefined), undefined)
  assert.equal(nextMessageCost('claude-opus-5', 1000).exact, false)
  assert.deepEqual(nextMessageCost('gpt-x', 1000), { known: false, model: 'gpt-x', label: 'est.' })
  assert.deepEqual(allModelCosts('gpt-x', 1000).map(r => r.you), [false, false, false, false])
})

test('cost: Haiku has a second rate card above 100k prompt tokens', () => {
  const small = nextMessageCost('claude-haiku-5-5', 100_000)
  const big = nextMessageCost('claude-haiku-5-5', 100_001)
  assert.ok(Math.abs(small.cold - 100_000 * PRICE_TABLE.haiku.rate.write1h / 1e6) < 1e-12)
  assert.ok(Math.abs(big.cold - 100_001 * PRICE_TABLE.haiku.above.rate.write1h / 1e6) < 1e-12)
  assert.equal(formatUsd(1.8449), '$1.84')
  assert.equal(formatUsd(0.004), '<$0.01')
  assert.equal(formatUsd(0), '$0.00')
})

// ------------------------------------------------------------ band view model

test('formatting: spans, clock, tokens', () => {
  assert.equal(formatSpan(3 * 24 * HOUR + 9 * HOUR + 59 * MIN), '3d 9h')
  assert.equal(formatSpan(4 * HOUR + 33 * MIN + 59_000), '4h 33m')
  assert.equal(formatSpan(33 * MIN), '33m')
  assert.equal(formatSpan(59_000), '<1m')
  assert.equal(formatSpan(0), '0m')
  assert.equal(formatSpan(-5 * MIN), '0m')
  assert.equal(formatClock(Date.parse('2026-11-11T17:40:00Z'), 60), '18:40')
  assert.equal(formatClock(Date.parse('2026-11-11T23:30:00Z'), 60), '00:30')
  assert.equal(formatTokens(950), '950')
  assert.equal(formatTokens(84_200), '84.2k')
  assert.equal(formatTokens(84_000), '84k')
  assert.equal(formatTokens(1_200_000), '1.2M')
})

test('band model: warm session with keepwarm on', () => {
  const m = bandModel(
    {
      sid: 'sid-a',
      windows: [seven(59), five(86)],
      cache: { sid: 'sid-a', lastRequestAt: NOW - 12 * MIN, cacheReadTokens: 80_000, cacheWriteTokens: 4_200, model: 'claude-opus-5-5', contextWindow: 200_000 },
      switch: { sid: 'sid-a', state: 'on', armedUntil: RESET },
      receipts: [{ at: NOW - 30 * MIN, ok: true, usd: 0.0168, cacheReadTokens: 84_200 }],
      pingsPlanned: 5,
      utcOffsetMin: 60,
    },
    NOW,
  )
  assert.deepEqual(m.sevenDay, { name: '7D', state: 'open', percentLeft: 41, leftText: '41% left', low: false, dots: 4, dotsOf: DOTS.usage, resetsAt: Date.parse(seven(59).resetsAt), resetText: '3d 9h', resetClock: '02:20' })
  assert.equal(m.fiveHour.leftText, '14% left')
  assert.equal(m.fiveHour.low, true)
  assert.equal(m.fiveHour.resetText, '4h 33m')
  assert.equal(m.fiveHour.resetClock, '21:33')
  assert.equal(m.cache.state, 'warm')
  assert.equal(m.cache.minutesLeft, 48)
  assert.equal(m.cache.idleText, '12m')
  assert.equal(m.cache.tokensText, '84.2k')
  assert.equal(m.cache.contextPct, 42)
  assert.equal(m.cache.nextSendText, undefined)
  assert.equal(m.costs.mode, 'warm')
  assert.equal(m.costs.label, 'est.')
  assert.deepEqual(m.costs.rows.filter(r => r.you).map(r => r.name), ['Opus'])
  assert.equal(Math.max(...m.costs.rows.map(r => r.dots)), DOTS.price)
  assert.deepEqual(
    { state: m.keepwarm.state, pill: m.keepwarm.pillText, until: m.keepwarm.untilText, sent: m.keepwarm.pingsSent, planned: m.keepwarm.pingsPlanned, dots: m.keepwarm.pingDots },
    { state: 'on', pill: 'KEEPWARM → 21:33', until: '21:33', sent: 1, planned: 5, dots: 1 },
  )
  assert.deepEqual(m.keepwarm.lastReceipt, { at: NOW - 30 * MIN, atText: '16:30', ok: true, usd: 0.0168, usdText: '$0.02', cacheReadTokens: 84_200 })
  assert.equal(m.label, 'est.')
})

test('band model: cold session shows the next send; no window; new session', () => {
  const cold = bandModel(
    { sid: 'sid-a', windows: [five(40)], cache: { sid: 'sid-a', lastRequestAt: NOW - 2 * HOUR, cacheReadTokens: 100_000, cacheWriteTokens: 0, model: 'claude-opus-5-5' }, utcOffsetMin: 0 },
    NOW,
  )
  assert.equal(cold.cache.state, 'cold')
  assert.equal(cold.cache.nextSendUsd, 0.8)
  assert.equal(cold.cache.nextSendText, 'next send ≈ $0.80 est.')
  assert.equal(cold.costs.mode, 'cold')
  assert.equal(cold.keepwarm.state, 'off')
  assert.equal(cold.keepwarm.pillText, 'KEEPWARM')
  assert.equal(cold.sevenDay.state, 'none')

  const unknown = bandModel({ sid: 'sid-a', windows: [], cache: { sid: 'sid-a', lastRequestAt: NOW - 2 * HOUR, cacheReadTokens: 1000, cacheWriteTokens: 0, model: 'mystery' } }, NOW)
  assert.equal(unknown.cache.nextSendText, 'next send ≈ ? est.')
  assert.equal(unknown.costs.modelKnown, false)
  assert.equal(unknown.keepwarm.state, 'no-window')
  assert.equal(unknown.keepwarm.pillText, 'KEEPWARM · NO WINDOW')

  const fresh = bandModel({ sid: 'sid-a', windows: [], model: 'claude-sonnet-5-5' }, NOW)
  assert.deepEqual(fresh.cache, { state: 'none' })
  assert.deepEqual(fresh.costs.rows, [])
  assert.deepEqual(fresh.fiveHour, { name: '5H', state: 'none', low: false, dots: 0, dotsOf: DOTS.usage })

  // Facts or a switch of another session id are ignored.
  const other = bandModel({ sid: 'sid-b', windows: [five(40)], cache: { sid: 'sid-a', lastRequestAt: NOW, cacheReadTokens: 1, cacheWriteTokens: 0 }, switch: { sid: 'sid-a', state: 'on', armedUntil: RESET } }, NOW)
  assert.deepEqual(other.cache, { state: 'none' })
  assert.equal(other.keepwarm.state, 'off')
})

test('band model: before the first reply, a 5H reset another session saw makes keepwarm armable', () => {
  const ahead = bandModel({ sid: 'sid-a', windows: [], fiveResetAt: RESET }, NOW)
  assert.equal(ahead.keepwarm.state, 'off')
  assert.equal(ahead.keepwarm.pillText, 'KEEPWARM')
  const past = bandModel({ sid: 'sid-a', windows: [], fiveResetAt: NOW }, NOW)
  assert.equal(past.keepwarm.state, 'no-window')
})
