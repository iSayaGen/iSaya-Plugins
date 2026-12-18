// Node tests of the reserve (decision 0003): the pure math alone, then the
// store layer with a fake `$` (one shared store, several sessions).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  addSample,
  checkGuard,
  DEFAULT_FAMILY,
  effectiveTokens,
  effKey,
  FLAT_RESERVE_PERCENT,
  forgetReserveSum,
  getReserveSwitch,
  guardDecision,
  learnStep,
  liveReserveSum,
  observeRate,
  pingCost,
  PING_INPUT_TOKENS,
  PING_OUTPUT_TOKENS,
  RATE_LAST_KEY,
  RATE_SAMPLES_KEY,
  rateOf,
  readEffSum,
  readRate,
  readReserveSum,
  recordRequest,
  reserveFacts,
  reserveFor,
  reserveIdle,
  reserveKey,
  reserveOffKey,
  reserveTokens,
  SAMPLES_KEPT,
  SUM_MEMO_MS,
  setReserveSwitch,
  syncReserve,
  weightsFor,
  wholePercent,
} from '../hooks/reserve.ts'
import { onStep } from '../hooks/keepwarm.ts'
import { switchKey, writeWindows } from '../hooks/state.ts'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const RESET = Date.parse('2026-11-12T13:00:00Z')
const RESET_ISO = new Date(RESET).toISOString()
const NEXT_RESET = RESET + 5 * 3_600_000
const HOUR = 3_600_000

const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} != ${b}`)

// ---------------------------------------------------------------- fakes

function fakeStore(initial = {}) {
  const m = new Map(Object.entries(initial))
  return {
    map: m,
    api: {
      get: async k => m.get(k),
      set: async (k, v) => void m.set(k, JSON.parse(JSON.stringify(v))),
      delete: async k => void m.delete(k),
      keys: async () => [...m.keys()],
    },
  }
}

/** One session's `$` over a shared store. `s.five` sets the live 5H reading. */
function session(store, sid, { now = NOW } = {}) {
  const state = new Map()
  const s = { sid, now, rateLimits: [] }
  s.five = (percentUsed, resetsAt = RESET_ISO) => {
    s.rateLimits = [{ kind: 'five_hour', percentUsed, resetsAt }]
  }
  s.$ = {
    clock: { now: async () => s.now, after: () => ({ cancel: () => {} }) },
    store: store.api,
    session: {
      id: async () => s.sid,
      usage: async () => ({ startedAt: 0, context: { window: 200_000 }, rateLimits: s.rateLimits }),
    },
    state: {
      get: async ref => ({ value: state.get(ref.key), version: 0 }),
      set: async (ref, value) => {
        state.set(ref.key, JSON.parse(JSON.stringify(value)))
        return { isSet: true, version: 1 }
      },
    },
    ui: { invalidate: () => {} },
  }
  return s
}

/** A usage worth `eff` effective tokens: plain input (weight 1). */
const plain = eff => ({ input_tokens: eff, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' })

// ---------------------------------------------------------------- effective tokens

test('weights per model, from cost.ts; unknown model weighs as the default family', () => {
  assert.deepEqual(weightsFor('claude-opus-5-5'), { input: 1, write: 2, read: 0.05, output: 5 })
  assert.deepEqual(weightsFor('claude-fable-5-2'), { input: 1, write: 2, read: 0.025, output: 5 })
  assert.deepEqual(weightsFor('claude-sonnet-5-5[1m]'), { input: 1, write: 2, read: 0.05, output: 5 })
  close(weightsFor('claude-haiku-5-5').read, 0.1)
  assert.equal(DEFAULT_FAMILY, 'opus')
  assert.deepEqual(weightsFor('some-other-model'), weightsFor('claude-opus-5-5'))
  assert.deepEqual(weightsFor(undefined), weightsFor('claude-opus-5-5'))
  const u = { input_tokens: 100, cache_creation_input_tokens: 10, cache_read_input_tokens: 1000, output_tokens: 20 }
  close(effectiveTokens('claude-opus-5-5', u), 100 + 20 + 50 + 100)
  close(effectiveTokens('claude-fable-5-2', u), 100 + 20 + 25 + 100)
  close(effectiveTokens('claude-haiku-5-5', u), 100 + 20 + 100 + 100)
  assert.equal(effectiveTokens('claude-opus-5-5', {}), 0)
  assert.equal(effectiveTokens('claude-opus-5-5', { input_tokens: -5, output_tokens: NaN }), 0)
})

test('cost per ping: the last good receipt first, else the cache size, else unknown', () => {
  const extra = PING_INPUT_TOKENS + PING_OUTPUT_TOKENS * 5
  const receipts = [
    { at: 1, ok: true, cacheReadTokens: 100_000 },
    { at: 2, ok: true, cacheReadTokens: 80_000 },
    { at: 3, ok: false, cacheReadTokens: 10 },
  ]
  close(pingCost('claude-opus-5-5', { receipts, cacheTokens: 200_000 }), 80_000 * 0.05 + extra)
  close(pingCost('claude-opus-5-5', { receipts: [], cacheTokens: 200_000 }), 200_000 * 0.05 + extra)
  close(pingCost('claude-opus-5-5', { receipts: [{ at: 1, ok: false, cacheReadTokens: 5 }], cacheTokens: 60_000 }), 60_000 * 0.05 + extra)
  assert.equal(pingCost('claude-opus-5-5', {}), undefined)
})

// ---------------------------------------------------------------- reserve percent

test('reserve tokens: cost x pings left; no pings left gives a 0% reserve', () => {
  assert.equal(reserveTokens(5000, 3), 15000)
  assert.equal(reserveTokens(5000, 0), 0)
  assert.equal(reserveTokens(undefined, 3), 0)
  assert.deepEqual(reserveFor({ pingsLeft: 0, costPerPing: 5000, rate: 1000 }), { percent: 0, tokens: 0, measured: true })
  assert.deepEqual(reserveFor({ pingsLeft: 0, costPerPing: 5000 }), { percent: 0, tokens: 0, measured: false })
})

test('rounding: up, plus the 1% margin; a float hair over a whole number stays', () => {
  assert.equal(reserveFor({ pingsLeft: 2, costPerPing: 10_000, rate: 10_000 }).percent, 3) // exactly 2.0%
  assert.equal(reserveFor({ pingsLeft: 1, costPerPing: 20_100, rate: 10_000 }).percent, 4) // 2.01%
  const tokens = 0.1 * 3 * 1e5 // 30000.000000000004
  assert.equal(reserveFor({ pingsLeft: 1, costPerPing: tokens, rate: 10_000 }).percent, 4) // 3.0% → 4
  const rate = rateOf([1, 2, 3].map(p => ({ resetsAt: RESET, percent: p, tokensPerPercent: 0.7 * 1e4 / 0.7 })))
  assert.equal(reserveFor({ pingsLeft: 2, costPerPing: 10_000, rate }).percent, 3)
})

test('flat 5% before 3 samples (not measured); measured from the median after', () => {
  const two = [
    { resetsAt: RESET, percent: 3, tokensPerPercent: 1000 },
    { resetsAt: RESET, percent: 4, tokensPerPercent: 1200 },
  ]
  assert.equal(rateOf(two), undefined)
  assert.deepEqual(reserveFor({ pingsLeft: 3, costPerPing: 2000, rate: rateOf(two) }), { percent: FLAT_RESERVE_PERCENT, tokens: 6000, measured: false })
  // cost unknown with pings left: flat too
  assert.deepEqual(reserveFor({ pingsLeft: 3, rate: 1000 }), { percent: FLAT_RESERVE_PERCENT, tokens: 0, measured: false })
  const three = [...two, { resetsAt: RESET, percent: 5, tokensPerPercent: 900_000 }]
  assert.equal(rateOf(three), 1200) // the median ignores the odd one
  assert.deepEqual(reserveFor({ pingsLeft: 3, costPerPing: 2000, rate: rateOf(three) }), { percent: 6, tokens: 6000, measured: true })
  assert.equal(rateOf([...three, { resetsAt: RESET, percent: 6, tokensPerPercent: 1100 }]), 1150) // even: mean of the middle two
})

// ---------------------------------------------------------------- learning

test('learning: the first baseline is partial and the first step after it is dropped', () => {
  const a = learnStep(undefined, { resetsAt: RESET, percentUsed: 10.4, effSum: 500 })
  assert.deepEqual(a, { baseline: { resetsAt: RESET, percent: 10, effSum: 500, partial: true }, changed: true })
  const same = learnStep(a.baseline, { resetsAt: RESET, percentUsed: 10.9, effSum: 900 })
  assert.equal(same.changed, false)
  assert.equal(same.sample, undefined)
  const b = learnStep(a.baseline, { resetsAt: RESET, percentUsed: 11, effSum: 1500 })
  assert.equal(b.sample, undefined) // partial: dropped
  assert.deepEqual(b.baseline, { resetsAt: RESET, percent: 11, effSum: 1500, partial: false })
  const c = learnStep(b.baseline, { resetsAt: RESET + 30_000, percentUsed: 12.2, effSum: 4500 })
  assert.deepEqual(c.sample, { resetsAt: RESET, percent: 12, tokensPerPercent: 3000 })
  assert.equal(wholePercent(12.99), 12)
  assert.equal(wholePercent(13), 13)
})

test('learning: a jump of 2 splits the tokens; a step with no tokens gives no sample', () => {
  const base = { resetsAt: RESET, percent: 20, effSum: 1000, partial: false }
  assert.deepEqual(learnStep(base, { resetsAt: RESET, percentUsed: 22, effSum: 7000 }).sample, { resetsAt: RESET, percent: 22, tokensPerPercent: 3000 })
  const none = learnStep(base, { resetsAt: RESET, percentUsed: 21, effSum: 1000 })
  assert.equal(none.sample, undefined)
  assert.equal(none.baseline.percent, 21)
})

test('learning: a lower % in the same window is a stale reading: baseline kept, no sample', () => {
  const base = { resetsAt: RESET, percent: 40, effSum: 9000, partial: false }
  const s = learnStep(base, { resetsAt: RESET, percentUsed: 2, effSum: 9500 })
  assert.equal(s.sample, undefined)
  assert.equal(s.changed, false)
  assert.deepEqual(s.baseline, base)
})

test('learning: a new resetsAt or a smaller token sum is a reset: new partial baseline, no sample', () => {
  const base = { resetsAt: RESET, percent: 40, effSum: 9000, partial: false }
  for (const r of [
    { resetsAt: NEXT_RESET, percentUsed: 45, effSum: 20000 },
    { resetsAt: RESET, percentUsed: 41, effSum: 100 },
  ]) {
    const s = learnStep(base, r)
    assert.equal(s.sample, undefined)
    assert.equal(s.changed, true)
    assert.equal(s.baseline.partial, true)
    assert.equal(s.baseline.percent, wholePercent(r.percentUsed))
  }
})

test('reserveTestFrom: local.json reserveTestPercent 1-100 forces the reserve percent; else normal', async () => {
  const { reserveTestFrom } = await import('../hooks/keepwarm.ts')
  assert.equal(reserveTestFrom('{"reserveTestPercent":99}'), 99)
  assert.equal(reserveTestFrom('{"reserveTestPercent":0}'), undefined)
  assert.equal(reserveTestFrom('{"reserveTestPercent":"99"}'), undefined)
  assert.equal(reserveTestFrom('{"keepwarmTestMinutes":3}'), undefined)
  assert.equal(reserveTestFrom('not json'), undefined)
  assert.equal(reserveTestFrom(undefined), undefined)
})

test('samples: the same (window, percent) counts once; the last SAMPLES_KEPT kept', () => {
  const s1 = { resetsAt: RESET, percent: 5, tokensPerPercent: 1000 }
  const list = addSample([], s1)
  assert.equal(addSample(list, { resetsAt: RESET + 60_000, percent: 5, tokensPerPercent: 1300 }).length, 1)
  assert.equal(addSample(list, { resetsAt: NEXT_RESET, percent: 5, tokensPerPercent: 1300 }).length, 2)
  let many = []
  for (let p = 1; p <= SAMPLES_KEPT + 3; p++) many = addSample(many, { resetsAt: RESET, percent: p, tokensPerPercent: p })
  assert.equal(many.length, SAMPLES_KEPT)
  assert.equal(many[0].percent, 4)
})

// ---------------------------------------------------------------- several sessions, guard

test('live reserve sum: several sessions add up; expired or switched-off entries count 0', () => {
  const e = (percent, until) => ({ percent, tokens: 1, measured: true, until, at: NOW })
  assert.equal(
    liveReserveSum(
      [
        { entry: e(3, NOW + HOUR), switchOn: true },
        { entry: e(5, NOW + HOUR), switchOn: true },
        { entry: e(7, NOW), switchOn: true }, // expired
        { entry: e(9, NOW + HOUR), switchOn: false }, // keepwarm stopped
        { entry: undefined, switchOn: true },
      ],
      NOW,
    ),
    8,
  )
})

test('guard: on at equal, off above; off when keepwarm off, reserve off, no window or no reserve; lifts at resetsAt by the clock', () => {
  const five = { kind: 'five_hour', percentUsed: 92, resetsAt: RESET_ISO } // 8% left
  const base = { keepwarmOn: true, reserveOn: true, five, reserveSum: 8, now: NOW }
  assert.deepEqual(guardDecision(base), { active: true, percentLeft: 8, reserveSum: 8, resetsAt: RESET })
  assert.equal(guardDecision({ ...base, reserveSum: 9 }).active, true)
  assert.deepEqual(guardDecision({ ...base, reserveSum: 7 }), { active: false, reason: 'above' })
  assert.deepEqual(guardDecision({ ...base, keepwarmOn: false }), { active: false, reason: 'keepwarm-off' })
  assert.deepEqual(guardDecision({ ...base, reserveOn: false }), { active: false, reason: 'reserve-off' })
  assert.deepEqual(guardDecision({ ...base, five: undefined }), { active: false, reason: 'no-window' })
  assert.deepEqual(guardDecision({ ...base, five: { kind: 'five_hour', percentUsed: 92 } }), { active: false, reason: 'no-window' })
  assert.deepEqual(guardDecision({ ...base, now: RESET }), { active: false, reason: 'no-window' })
  assert.deepEqual(guardDecision({ ...base, reserveSum: 0, five: { ...five, percentUsed: 100 } }), { active: false, reason: 'no-reserve' })
})

test('reserveFacts: pingsPlanned is pings left; cache size from the facts; off has none', () => {
  const cache = { sid: 'a', lastRequestAt: NOW, inputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 90, model: 'claude-opus-5-5' }
  assert.deepEqual(reserveFacts({ decision: { state: 'on', armedUntil: RESET }, pingsPlanned: 3, receipts: [], cache }), {
    on: true,
    until: RESET,
    pingsLeft: 3,
    receipts: [],
    cacheTokens: 1100,
    model: 'claude-opus-5-5',
  })
  assert.deepEqual(reserveFacts({ decision: { state: 'off' }, pingsPlanned: 3 }), { on: false, pingsLeft: 0, receipts: [] })
})

// ---------------------------------------------------------------- store layer

test('recordRequest: each session adds to its own eff: key; parallel records lose nothing', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const b = session(store, 'b')
  await Promise.all([1, 2, 3, 4, 5].map(() => recordRequest(a.$, plain(100))))
  await recordRequest(b.$, plain(50))
  await recordRequest(b.$, { input_tokens: 0, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, { model: 'claude-opus-5-5', learn: false })
  assert.equal(store.map.get(effKey('a')), 500)
  assert.equal(store.map.get(effKey('b')), 100)
  assert.equal(await readEffSum(a.$), 600)
  assert.equal(store.map.has(RATE_LAST_KEY), false) // no 5H window: no learning
})

test('recordRequest never throws, even when the engine does', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  a.$.session.usage = async () => {
    throw new Error('not answered')
  }
  await recordRequest(a.$, plain(10))
  assert.equal(store.map.get(effKey('a')), 10)
  a.$.store = { ...store.api, set: async () => { throw new Error('full') } }
  await recordRequest(a.$, plain(10))
  await reserveIdle()
})

test('the rate is learned across sessions; a second session seeing the same step adds nothing', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const b = session(store, 'b')
  a.five(10.3)
  await recordRequest(a.$, plain(1000)) // baseline, partial
  a.five(11)
  await recordRequest(a.$, plain(1000)) // first step: dropped
  for (let p = 12; p <= 14; p++) {
    await recordRequest(b.$, plain(2000)) // b's tokens, before the step
    a.five(p)
    await recordRequest(a.$, plain(1000)) // a sees the step
    b.five(p)
    await recordRequest(b.$, { ...plain(0) }) // b sees the same step later: no sample
  }
  const samples = store.map.get(RATE_SAMPLES_KEY)
  assert.deepEqual(samples.map(s => [s.percent, s.tokensPerPercent]), [[12, 3000], [13, 3000], [14, 3000]])
  assert.equal(await readRate(a.$), 3000)

  // A race: b read the old baseline and writes the same sample again: still one.
  await a.$.store.set(RATE_LAST_KEY, { resetsAt: RESET, percent: 13, effSum: store.map.get(RATE_LAST_KEY).effSum - 3000, partial: false })
  b.five(14)
  const step = await observeRate(b.$)
  assert.equal(step.sample.percent, 14)
  assert.equal(store.map.get(RATE_SAMPLES_KEY).length, 3)

  // A new window: new partial baseline, no sample.
  a.five(1, new Date(NEXT_RESET).toISOString())
  await recordRequest(a.$, plain(500))
  assert.equal(store.map.get(RATE_LAST_KEY).partial, true)
  assert.equal(store.map.get(RATE_SAMPLES_KEY).length, 3)

  // A stale reading (its reset passed) teaches nothing.
  a.now = NEXT_RESET + 1
  const before = JSON.stringify(store.map.get(RATE_LAST_KEY))
  a.five(50, new Date(NEXT_RESET).toISOString())
  assert.equal(await observeRate(a.$), undefined)
  assert.equal(JSON.stringify(store.map.get(RATE_LAST_KEY)), before)
})

test('syncReserve: publishes this session only; keepwarm off removes only its own entry', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const b = session(store, 'b')
  await a.$.store.set(switchKey('a'), { armedUntil: RESET })
  await b.$.store.set(switchKey('b'), { armedUntil: RESET })
  const facts = { on: true, until: RESET, pingsLeft: 3, receipts: [], cacheTokens: 100_000, model: 'claude-opus-5-5' }
  const ea = await syncReserve(a.$, facts)
  assert.deepEqual(ea, { percent: 5, tokens: 3 * (5000 + PING_INPUT_TOKENS + PING_OUTPUT_TOKENS * 5), measured: false, until: RESET, at: NOW })
  await syncReserve(b.$, facts)
  assert.equal(await readReserveSum(a.$, NOW), 10)

  // measured once 3 samples exist
  await a.$.store.set(RATE_SAMPLES_KEY, [3, 4, 5].map(p => ({ resetsAt: RESET, percent: p, tokensPerPercent: 10_000 })))
  const measured = await syncReserve(a.$, facts) // 15_600 tokens / 10_000 → 2 + 1
  assert.equal(measured.percent, 3)
  assert.equal(measured.measured, true)
  assert.equal(await readReserveSum(b.$, NOW), 8)

  // keepwarm off in a: only a's entry goes
  await syncReserve(a.$, { on: false, pingsLeft: 0, receipts: [] })
  assert.equal(store.map.has(reserveKey('a')), false)
  assert.equal(store.map.has(reserveKey('b')), true)
  assert.equal(await readReserveSum(a.$, NOW), 5)

  // no pings left: no entry
  await syncReserve(a.$, { ...facts, pingsLeft: 0 })
  assert.equal(store.map.has(reserveKey('a')), false)

  // b's keepwarm stopped on its own (record gone, entry left): counts 0; past until: counts 0
  await b.$.store.delete(switchKey('b'))
  assert.equal(await readReserveSum(a.$, NOW), 0)
  await b.$.store.set(switchKey('b'), { armedUntil: RESET + HOUR })
  assert.equal(await readReserveSum(a.$, RESET + 1), 0)
})

test('reserve off: this session neither holds a reserve nor guards; on again restores', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const b = session(store, 'b')
  await a.$.store.set(switchKey('a'), { armedUntil: RESET })
  const facts = { on: true, until: RESET, pingsLeft: 2, receipts: [], cacheTokens: 100_000 }
  await syncReserve(a.$, facts)
  assert.equal(await getReserveSwitch(a.$), 'on')
  assert.deepEqual(await setReserveSwitch(a.$, 'maybe'), { ok: false, reason: 'bad-value' })
  assert.deepEqual(await setReserveSwitch(a.$, 'off'), { ok: true, value: 'off' })
  assert.equal(store.map.has(reserveKey('a')), false)
  assert.equal(store.map.get(reserveOffKey('a')), true)
  assert.equal(await getReserveSwitch(b.$), 'on') // per session
  assert.equal(await syncReserve(a.$, facts), undefined)
  assert.equal(store.map.has(reserveKey('a')), false)
  assert.equal(await readReserveSum(a.$, NOW), 0) // the switch key is not read as a reserve
  await setReserveSwitch(a.$, 'on')
  assert.equal(store.map.has(reserveOffKey('a')), false)
  assert.equal((await syncReserve(a.$, facts)).percent, 5)
})

test('checkGuard: this session with keepwarm on, 5H left at the sum of all live reserves', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const b = session(store, 'b')
  const c = session(store, 'c')
  for (const s of [a, b]) {
    await s.$.store.set(switchKey(s.sid), { armedUntil: RESET })
    await syncReserve(s.$, { on: true, until: RESET, pingsLeft: 2, receipts: [], cacheTokens: 50_000 })
  }
  await writeWindows(a.$, [{ kind: 'five_hour', percentUsed: 90, resetsAt: RESET_ISO }])
  await writeWindows(c.$, [{ kind: 'five_hour', percentUsed: 90, resetsAt: RESET_ISO }])
  assert.deepEqual(await checkGuard(a.$), { active: true, percentLeft: 10, reserveSum: 10, resetsAt: RESET })
  assert.deepEqual(await checkGuard(c.$), { active: false, reason: 'keepwarm-off' }) // only keepwarm sessions
  await writeWindows(a.$, [{ kind: 'five_hour', percentUsed: 89, resetsAt: RESET_ISO }])
  assert.deepEqual(await checkGuard(a.$), { active: false, reason: 'above' })
  await writeWindows(a.$, [{ kind: 'five_hour', percentUsed: 99, resetsAt: RESET_ISO }])
  assert.deepEqual(await checkGuard(a.$, RESET - 1), { active: true, percentLeft: 1, reserveSum: 10, resetsAt: RESET })
  assert.deepEqual(await checkGuard(a.$, RESET), { active: false, reason: 'keepwarm-off' }) // switch ends at the reset too
  await a.$.store.set(switchKey('a'), { armedUntil: RESET + HOUR, mode: '8h' }) // 8h runs past the 5H reset
  assert.equal((await checkGuard(a.$, RESET - 1)).active, true)
  assert.deepEqual(await checkGuard(a.$, RESET), { active: false, reason: 'no-window' }) // lifts by the clock, no new reading
  await setReserveSwitch(a.$, 'off')
  assert.deepEqual(await checkGuard(a.$), { active: false, reason: 'reserve-off' })
  await writeWindows(b.$, [])
  assert.deepEqual(await checkGuard(b.$), { active: false, reason: 'no-window' })
})

test("checkGuard reuses the reserve sum for SUM_MEMO_MS; this process's own reserve writes drop it at once", async () => {
  forgetReserveSum()
  const store = fakeStore()
  const a = session(store, 'a')
  await a.$.store.set(switchKey('a'), { armedUntil: RESET })
  await writeWindows(a.$, [{ kind: 'five_hour', percentUsed: 92, resetsAt: RESET_ISO }])
  await syncReserve(a.$, { on: true, until: RESET, pingsLeft: 2, receipts: [], cacheTokens: 50_000 }) // flat 5%
  assert.deepEqual(await checkGuard(a.$), { active: false, reason: 'above' })
  // Another process writes its reserve straight into the store: seen only after SUM_MEMO_MS.
  await store.api.set('switch:b', { armedUntil: RESET })
  await store.api.set(reserveKey('b'), { percent: 5, tokens: 0, measured: false, until: RESET, at: NOW })
  assert.deepEqual(await checkGuard(a.$, NOW + SUM_MEMO_MS - 1), { active: false, reason: 'above' })
  assert.equal((await checkGuard(a.$, NOW + SUM_MEMO_MS)).active, true)
  // This process's own change is seen at once.
  await store.api.delete(reserveKey('b'))
  await syncReserve(a.$, { on: true, until: RESET, pingsLeft: 2, receipts: [], cacheTokens: 50_000 })
  assert.deepEqual(await checkGuard(a.$, NOW + SUM_MEMO_MS + 1), { active: false, reason: 'above' })
  forgetReserveSum()
})

test('turn.step records main-loop and subagent requests for the rate', async () => {
  const store = fakeStore()
  const a = session(store, 'a')
  const run = async agentId => {
    const e = { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 3, ...(agentId ? { agentId } : {}) }
    const next = async function* () {
      return { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: plain(700) }
    }
    const gen = onStep(a.$, e, next)
    let r
    do r = await gen.next()
    while (!r.done)
    return r.value
  }
  await run('agent-1')
  assert.equal(store.map.get(effKey('a')), 700)
  const res = await run(undefined)
  assert.equal(res.usage.input_tokens, 700)
  assert.equal(store.map.get(effKey('a')), 1400)
})
