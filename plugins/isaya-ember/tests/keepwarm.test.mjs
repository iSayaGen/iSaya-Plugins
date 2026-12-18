// Node tests of the keepwarm engine. No engine and NEVER a real model
// request: a fake clock (timers fire only when the test advances it) and a
// fake fork (scripted results). Each fake session stands for one Claude Code
// process; they share one fake store, as processes share the plugin's store.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'

import {
  armKeepwarm,
  cacheWasWarm,
  currentPeriodMs,
  isBusy,
  keepwarmBand,
  keepwarmIdle,
  LARGE_WRITE_SHARE,
  loadInterval,
  onKeepwarmEnd,
  onKeepwarmSessionStart,
  onKeepwarmStart,
  onStep,
  onTurnComplete,
  PING_AFTER_MS,
  PING_PROMPT,
  pingIntervalFrom,
  pingsPlanned,
  pingUsd,
  readKeepwarm,
  RECEIPTS_KEPT,
  resetKeepwarm,
  RETRY_DELAYS_MS,
  retryDelay,
  withReceipt,
} from '../hooks/keepwarm.ts'
import { CACHE_TTL_MS } from '../hooks/cache.ts'
import { EIGHT_HOURS_MS, TWELVE_HOURS_MS, getSwitch, modeOf, parseSaved, readCache, readSwitchView, resolveStartSwitch, setSwitch, switchKey, toggleEightHours, writeWindows } from '../hooks/state.ts'
import { bandModel } from '../hooks/view.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60 * 1000
const HOUR = 60 * MIN
const RESET = NOW + 4 * HOUR + 33 * MIN
const iso = ms => new Date(ms).toISOString()
const five = (percentUsed, resetsAt = RESET) => ({ kind: 'five_hour', percentUsed, resetsAt: iso(resetsAt) })

const usageOf = (read, write, input = 30) => ({ input_tokens: input, output_tokens: 2, cache_read_input_tokens: read, cache_creation_input_tokens: write })
const WARM = { isAnswered: true, text: 'ok', usage: usageOf(84_000, 40) }
const COLD = { isAnswered: true, text: 'ok', usage: usageOf(0, 84_000) }
const LARGE = { isAnswered: true, text: 'ok', usage: usageOf(20_000, 70_000) }
const apiError = (status, error = 'overloaded') => ({ isAnswered: false, reason: 'api-error', status, error, usage: usageOf(0, 0, 0) })

beforeEach(() => resetKeepwarm())

/** One store shared by every fake session. Each op yields first, so concurrent calls interleave. */
function fakeStore() {
  const map = new Map()
  const copy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  return {
    map,
    api: {
      get: async key => (await tick(), copy(map.get(key))),
      set: async (key, value) => void (await tick(), map.set(key, copy(value))),
      delete: async key => void (await tick(), map.delete(key)),
      keys: async () => [...map.keys()],
    },
  }
}

/** A fake clock: `after` records timers; `advance` moves time and fires due timers in order, waiting for each fire. */
function fakeClock(start = NOW) {
  const c = {
    now: start,
    timers: [],
    after(ms, fn) {
      const t = { at: c.now + ms, fn, cancelled: false, fired: false }
      c.timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    },
    pending() {
      return c.timers.filter(t => !t.cancelled && !t.fired)
    },
    async advance(ms) {
      const target = c.now + ms
      for (;;) {
        await keepwarmIdle()
        const due = c.pending().filter(t => t.at <= target).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        c.now = Math.max(c.now, due.at)
        due.fired = true
        due.fn()
        await keepwarmIdle()
      }
      c.now = target
    },
    /** Fires the next due timer without waiting for its fire (for a fork left pending). */
    fireNext() {
      const due = c.pending().sort((a, b) => a.at - b.at)[0]
      c.now = Math.max(c.now, due.at)
      due.fired = true
      due.fn()
    },
  }
  return c
}

/** A fake engine for one session (one process): own $.state, the shared store and clock, a scripted fork. */
function session(store, clock, sid, { windows = [five(20)], files = {} } = {}) {
  const state = new Map()
  const s = {
    sid,
    rateLimits: windows,
    forks: [],
    forkCalls: [],
    /** Next fork answers; default WARM. A function result is awaited (lets a test hold a fork open). */
    script: [],
  }
  s.$ = {
    plugin: { root: '/plugin' },
    fs: {
      read: async path => {
        if (Object.hasOwn(files, path)) return files[path]
        throw new Error('missing')
      },
    },
    clock: { now: async () => clock.now, after: (ms, fn) => clock.after(ms, fn) },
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
    model: {
      fork: async req => {
        s.forkCalls.push({ at: clock.now, prompt: req.prompt, effort: req.effort })
        const next = s.script.length ? s.script.shift() : WARM
        return typeof next === 'function' ? next() : next
      },
    },
  }
  s.state = state
  s.windows = list => writeWindows(s.$, list)
  return s
}

/** One main-loop (or subagent) request through the turn.step hook, at the clock's now. */
async function request(s, { read = 80_000, write = 500, input = 50, model = 'claude-opus-5-5', agentId } = {}) {
  const e = { turnId: 't', index: 0, model, messageCount: 3, ...(agentId ? { agentId } : {}) }
  const usage = { ...usageOf(read, write, input), model }
  const next = async function* () {
    return { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  }
  const gen = onStep(s.$, e, next)
  let r
  do r = await gen.next()
  while (!r.done)
  return r.value
}

/** A session with windows and the switch on until RESET. */
async function armed(store, clock, sid, opts) {
  const s = session(store, clock, sid, opts)
  await s.windows(s.rateLimits)
  assert.deepEqual(await setSwitch(s.$, 'on'), { ok: true, state: 'on', armedUntil: RESET })
  await armKeepwarm(s.$)
  return s
}

const forkTimes = s => s.forkCalls.map(c => c.at - NOW)

// ------------------------------------------------------------ pure rules

test('pingsPlanned counts the last ping before the reset, not one at the reset', () => {
  assert.equal(pingsPlanned(NOW, NOW, RESET), 5) // 50, 100, 150, 200, 250 min < 273 min
  assert.equal(pingsPlanned(NOW, NOW, NOW + 50 * MIN + 1), 1) // one ms before the reset counts
  assert.equal(pingsPlanned(NOW, NOW, NOW + 50 * MIN), 0) // exactly at the reset does not
  assert.equal(pingsPlanned(NOW, NOW, NOW + 100 * MIN + 1), 2)
  assert.equal(pingsPlanned(NOW + 70 * MIN, NOW, NOW + 100 * MIN), 1) // overdue ping counts as now
  assert.equal(pingsPlanned(RESET, NOW, RESET), 0)
  assert.equal(pingsPlanned(NOW, NOW, RESET, 3 * MIN), 90) // test interval: 3 ... 270 min; 273 is the reset itself
  assert.equal(pingsPlanned(NOW, NaN, RESET), 0)
})

test('the cache rule: warm = some read and a write of at most half of it', () => {
  assert.equal(LARGE_WRITE_SHARE, 0.5)
  assert.equal(cacheWasWarm(WARM.usage), true)
  assert.equal(cacheWasWarm(COLD.usage), false) // no cache read
  assert.equal(cacheWasWarm(LARGE.usage), false) // large write
  assert.equal(cacheWasWarm(usageOf(10_000, 5_000)), true)
  assert.equal(cacheWasWarm(usageOf(10_000, 5_001)), false)
})

test('busy statuses and the retry window', () => {
  for (const s of [429, 529, 500, 503, null]) assert.equal(isBusy(s), true, String(s))
  for (const s of [400, 401, 403, 404, 413]) assert.equal(isBusy(s), false, String(s))
  const anchor = NOW
  const fire = NOW + 50 * MIN
  assert.equal(retryDelay(0, fire, anchor, RESET), RETRY_DELAYS_MS[0])
  // Must start by anchor + TTL - 2 min (58 min): 55:15 + 6 min is too late.
  assert.equal(retryDelay(3, NOW + 55 * MIN + 15_000, anchor, RESET), undefined)
  assert.equal(retryDelay(RETRY_DELAYS_MS.length, fire, anchor, RESET), undefined)
  // Never at or after the reset.
  assert.equal(retryDelay(0, fire, anchor, fire + RETRY_DELAYS_MS[0]), undefined)
  assert.ok(CACHE_TTL_MS > PING_AFTER_MS)
})

test('local.json test interval: valid shortens, invalid or missing gives 50 minutes', () => {
  assert.equal(PING_AFTER_MS, 50 * MIN)
  assert.equal(pingIntervalFrom('{"keepwarmTestMinutes": 3}'), 3 * MIN)
  assert.equal(pingIntervalFrom('{"keepwarmTestMinutes": 0.5, "leakWords": []}'), 30_000)
  for (const bad of [undefined, '', 'not json', '[]', 'null', '{}', '{"keepwarmTestMinutes": "3"}', '{"keepwarmTestMinutes": 0}', '{"keepwarmTestMinutes": -2}', '{"keepwarmTestMinutes": 50}', '{"keepwarmTestMinutes": 90}', '{"keepwarmTestMinutes": 1e999}']) {
    assert.equal(pingIntervalFrom(bad), PING_AFTER_MS, String(bad))
  }
})

test('receipts: oldest first, capped; usd from the price table', () => {
  let s = { sid: 's', receipts: [] }
  for (let i = 0; i < RECEIPTS_KEPT + 5; i++) s = withReceipt(s, { at: i, ok: true })
  assert.equal(s.receipts.length, RECEIPTS_KEPT)
  assert.equal(s.receipts[0].at, 5)
  assert.equal(s.receipts.at(-1).at, RECEIPTS_KEPT + 4)
  // Opus: 100k read x $0.20 + 1k write x $8 + 100 input x $4, per million.
  assert.ok(Math.abs(pingUsd('claude-opus-5-5', usageOf(100_000, 1_000, 100)) - (0.02 + 0.008 + 0.0004)) < 1e-12)
  assert.equal(pingUsd('mystery', WARM.usage), undefined)
})

// ------------------------------------------------------------ engine with fake clock and fork

test('switch off: no ping ever, timers or not', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-a')
  await s.windows(s.rateLimits)
  await armKeepwarm(s.$)
  await request(s)
  assert.equal(clock.pending().length, 1) // the timer runs whatever the switch says...
  await clock.advance(6 * HOUR)
  assert.equal(s.forkCalls.length, 0) // ...and the fire never pings while off
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('switch on: ping at last request + 50 min; a real request in between reschedules', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(50 * MIN - 1)
  assert.equal(s.forkCalls.length, 0)
  await clock.advance(1)
  assert.deepEqual(forkTimes(s), [50 * MIN])
  assert.equal(s.forkCalls[0].prompt, PING_PROMPT)
  assert.equal(s.forkCalls[0].effort, undefined) // never an effort level (cache rule)

  // A good ping is the new anchor: the cache facts move to the ping time.
  assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW + 50 * MIN)

  // A real request 30 min later restarts the timer from it.
  await clock.advance(30 * MIN)
  await request(s)
  await clock.advance(49 * MIN)
  assert.equal(s.forkCalls.length, 1)
  await clock.advance(1 * MIN)
  assert.deepEqual(forkTimes(s), [50 * MIN, 130 * MIN])
})

test('pings in a row up to the reset: the last one before the reset is sent, none after', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  assert.deepEqual(await keepwarmBand(s.$, 'sid-a', clock.now), { receipts: [], pingsPlanned: 5, warmUntil: clock.now + 310 * MIN }) // last ping 250 min + 60
  await clock.advance(6 * HOUR)
  assert.deepEqual(forkTimes(s), [50, 100, 150, 200, 250].map(m => m * MIN))
  const status = await readKeepwarm(s.$, 'sid-a')
  assert.equal(status.receipts.length, 5)
  assert.ok(status.receipts.every(r => r.ok && r.cacheReadTokens === 84_000 && r.usd > 0))
  // Reset reached: switch off, reason recorded.
  assert.equal(status.stopReason, 'reset')
  assert.equal(status.stoppedAt, RESET)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(store.map.has(switchKey('sid-a')), false)
  assert.equal(clock.pending().length, 0)
})

test('a ping due one ms before the reset is sent; one due at the reset is not', async () => {
  const store = fakeStore()
  const clock = fakeClock(RESET - 50 * MIN - 1)
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(HOUR)
  assert.deepEqual(s.forkCalls.map(c => c.at), [RESET - 1])
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'reset')

  resetKeepwarm()
  const clock2 = fakeClock(RESET - 50 * MIN)
  const t = await armed(fakeStore(), clock2, 'sid-b')
  await request(t)
  await clock2.advance(HOUR)
  assert.equal(t.forkCalls.length, 0)
  assert.equal((await readKeepwarm(t.$, 'sid-b')).stopReason, 'reset')
  assert.deepEqual(await getSwitch(t.$), { state: 'off' })
})

for (const [name, result] of [
  ['no cache read', COLD],
  ['a large cache write', LARGE],
]) {
  test(`ping with ${name}: stop, reason cache-gone`, async () => {
    const store = fakeStore()
    const clock = fakeClock()
    const s = await armed(store, clock, 'sid-a')
    s.script.push(result)
    await request(s)
    await clock.advance(5 * HOUR)
    assert.equal(s.forkCalls.length, 1)
    const status = await readKeepwarm(s.$, 'sid-a')
    assert.equal(status.stopReason, 'cache-gone')
    assert.deepEqual(status.receipts.map(r => r.ok), [false])
    assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  })
}

test('the clock says the cache expired (a laptop that slept): stop without pinging', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  // The timer is delivered late, after the cache's est. lifetime.
  clock.now = NOW + CACHE_TTL_MS + MIN
  await clock.advance(0)
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'cache-gone')
})

test('5H window used up: stop, no ping', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await s.windows([five(99.6)]) // shows 0% left
  await clock.advance(HOUR)
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'used-up')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

for (const status of [429, 529, 503]) {
  test(`busy ${status}: retried with backoff, then a good ping`, async () => {
    const store = fakeStore()
    const clock = fakeClock()
    const s = await armed(store, clock, 'sid-a')
    s.script.push(apiError(status))
    await request(s)
    await clock.advance(51 * MIN)
    assert.deepEqual(forkTimes(s), [50 * MIN, 50 * MIN + RETRY_DELAYS_MS[0]])
    const st = await readKeepwarm(s.$, 'sid-a')
    assert.deepEqual(st.receipts.map(r => r.ok), [true])
    assert.equal(st.stopReason, undefined)
    // The next ping counts from the good retry.
    await clock.advance(50 * MIN)
    assert.equal(s.forkCalls.at(-1).at, NOW + 100 * MIN + RETRY_DELAYS_MS[0])
  })
}

test('busy past the point where a retry can land before the cache expires: stop', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  for (let i = 0; i < 10; i++) s.script.push(apiError(429, 'rate_limit'))
  await request(s)
  await clock.advance(2 * HOUR)
  // 50:00, 50:45, 52:15, 55:15; the next (61:15) would land after the 58-minute mark.
  assert.deepEqual(forkTimes(s), [50 * MIN, 50 * MIN + 45_000, 52 * MIN + 15_000, 55 * MIN + 15_000])
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.stopReason, 'api-busy')
  assert.equal(st.stopStatus, 429)
  assert.deepEqual(st.receipts.map(r => r.ok), [false])
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('400: stop at once, reason api-error', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  s.script.push(apiError(400, 'invalid_request'))
  await request(s)
  await clock.advance(3 * HOUR)
  assert.equal(s.forkCalls.length, 1)
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.stopReason, 'api-error')
  assert.equal(st.stopStatus, 400)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('fork rejects: stop with a reason; nothing to fork or aborted: no stop, no receipt, no retry', async () => {
  for (const [result, reason] of [
    [() => Promise.reject(new Error('bad shape')), 'fork-failed'],
  ]) {
    resetKeepwarm()
    const clock = fakeClock()
    const s = await armed(fakeStore(), clock, 'sid-a')
    s.script.push(result)
    await request(s)
    await clock.advance(2 * HOUR)
    assert.equal(s.forkCalls.length, 1)
    assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, reason)
  }
  // Nothing to fork (a resumed process before its first turn): the switch stays on and waits for a real request.
  for (const result of [{ isAnswered: false, reason: 'aborted', usage: usageOf(0, 0, 0) }, { isAnswered: false, reason: 'nothing-to-fork' }]) {
    resetKeepwarm()
    const clock = fakeClock()
    const s = await armed(fakeStore(), clock, 'sid-a')
    s.script.push(result)
    await request(s)
    await clock.advance(2 * HOUR)
    assert.equal(s.forkCalls.length, 1)
    const st = await readKeepwarm(s.$, 'sid-a')
    assert.equal(st.stopReason, undefined)
    assert.deepEqual(st.receipts, [])
    assert.equal((await getSwitch(s.$)).state, 'on')
  }
})

for (const withArm of [true, false]) {
  test(`stale reply after the switch went off (${withArm ? 'with' : 'without'} armKeepwarm): ignored, no receipt`, async () => {
    const store = fakeStore()
    const clock = fakeClock()
    const s = await armed(store, clock, 'sid-a')
    let answer
    s.script.push(() => new Promise(res => (answer = res)))
    await request(s)
    await clock.advance(50 * MIN - 1)
    clock.fireNext() // the ping goes out and stays open
    for (let i = 0; i < 20 && !answer; i++) await tick()
    assert.equal(s.forkCalls.length, 1)

    await setSwitch(s.$, 'off')
    if (withArm) await armKeepwarm(s.$)
    answer(WARM)
    await keepwarmIdle()

    const st = await readKeepwarm(s.$, 'sid-a')
    assert.equal((st?.receipts ?? []).filter(r => r.ok).length, 0)
    assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW) // the reply moved nothing
    await clock.advance(5 * HOUR)
    assert.equal(s.forkCalls.length, 1)
    if (withArm) assert.equal(st.stopReason, 'switched-off')
  })
}

// Corrected behaviour (was: two forks). Off then on again for the same reset
// while ping 1 is out used to drop ping 1's good reply (gen moved) and set a
// delay-0 timer from the old facts, so a second ping went out at once. Now
// the warm reply still counts (receipt, facts moved to the ping time), arming
// while a fire is in progress sets no timer, and the fire that runs again
// afterwards waits a full period: one fork now, the next 50 minutes later.
test('switch off and on again while a ping is out: one ping, the reply counts, keepwarm goes on', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  let answer
  s.script.push(() => new Promise(res => (answer = res)))
  await request(s)
  await clock.advance(50 * MIN - 1)
  clock.fireNext() // ping 1 goes out and stays open
  for (let i = 0; i < 20 && !answer; i++) await tick()
  await setSwitch(s.$, 'off')
  await armKeepwarm(s.$)
  await setSwitch(s.$, 'on')
  await armKeepwarm(s.$) // a fire is in progress: no delay-0 timer
  assert.equal(clock.pending().length, 0)
  answer(WARM)
  await keepwarmIdle()
  assert.equal(s.forkCalls.length, 1)
  assert.deepEqual((await readKeepwarm(s.$, 'sid-a')).receipts.map(r => r.ok), [true])
  assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW + 50 * MIN)
  assert.deepEqual(clock.pending().map(t => t.at - NOW), [100 * MIN])
  await clock.advance(50 * MIN)
  assert.deepEqual(forkTimes(s), [50 * MIN, 100 * MIN])
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: RESET })
})

test('warm twice (same reset) while a ping is out: exactly one fork, the next a full period later', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  let answer
  s.script.push(() => new Promise(res => (answer = res)))
  await request(s)
  await clock.advance(50 * MIN - 1)
  clock.fireNext() // the ping goes out and stays open
  for (let i = 0; i < 20 && !answer; i++) await tick()
  for (let i = 0; i < 2; i++) {
    // What /isaya-ember warm and the tool's "on" do.
    assert.deepEqual(await setSwitch(s.$, 'on'), { ok: true, state: 'on', armedUntil: RESET })
    await armKeepwarm(s.$)
  }
  answer(WARM)
  await keepwarmIdle()
  assert.equal(s.forkCalls.length, 1)
  assert.deepEqual((await readKeepwarm(s.$, 'sid-a')).receipts.map(r => r.ok), [true])
  assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW + 50 * MIN)
  await clock.advance(50 * MIN - 1)
  assert.equal(s.forkCalls.length, 1)
  await clock.advance(1)
  assert.deepEqual(forkTimes(s), [50 * MIN, 100 * MIN])
})

/** Runs `fn` once, inside the fire, when it reads the windows (after it read the switch record, before the fork). */
function duringFireReads(s, fn) {
  const get = s.$.state.get
  let pending = true
  s.$.state.get = async ref => {
    if (pending && ref.key === 'windows') {
      pending = false
      await fn()
    }
    return get(ref)
  }
}

for (const withArm of [false, true]) {
  test(`switch off during the fire's reads (${withArm ? 'with' : 'without'} armKeepwarm): no fork`, async () => {
    const store = fakeStore()
    const clock = fakeClock()
    const s = await armed(store, clock, 'sid-a')
    await request(s)
    duringFireReads(s, async () => {
      await setSwitch(s.$, 'off')
      if (withArm) await armKeepwarm(s.$)
    })
    await clock.advance(5 * HOUR)
    assert.equal(s.forkCalls.length, 0)
    assert.deepEqual(await getSwitch(s.$), { state: 'off' })
    assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'off' })
  })
}

test('switch off and on again during the fire\'s reads: the stale fire sends nothing, the new arm pings once', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  duringFireReads(s, async () => {
    await setSwitch(s.$, 'off')
    await armKeepwarm(s.$)
    await setSwitch(s.$, 'on')
    await armKeepwarm(s.$)
  })
  await clock.advance(50 * MIN)
  assert.deepEqual(forkTimes(s), [50 * MIN])
  assert.deepEqual((await readKeepwarm(s.$, 'sid-a')).receipts.map(r => r.ok), [true])
  assert.deepEqual(clock.pending().map(t => t.at - NOW), [100 * MIN])
})

for (const [name, result] of [
  ['an answer with no usage', { isAnswered: true, text: 'ok' }],
  ['an unknown reason', { isAnswered: false, reason: 'something-new', usage: usageOf(0, 0, 0) }],
  ['an empty reply with no usage', { isAnswered: false, reason: 'empty-reply' }],
  ['no result at all', null],
]) {
  test(`fork result with ${name}: stop fork-failed (switch off, reason recorded), never a silent death`, async () => {
    const clock = fakeClock()
    const s = await armed(fakeStore(), clock, 'sid-a')
    s.script.push(result)
    await request(s)
    await clock.advance(2 * HOUR)
    assert.equal(s.forkCalls.length, 1)
    assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'fork-failed')
    assert.deepEqual(await getSwitch(s.$), { state: 'off' })
    assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'off' })
  })
}

test('an API error with no usage still stops with its reason and status', async () => {
  const clock = fakeClock()
  const s = await armed(fakeStore(), clock, 'sid-a')
  s.script.push({ isAnswered: false, reason: 'api-error', status: 401, error: 'authentication_failed' })
  await request(s)
  await clock.advance(2 * HOUR)
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.stopReason, 'api-error')
  assert.equal(st.stopStatus, 401)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('429 with the 5H window used up (in $.state): no retry, stop used-up at once', async () => {
  const clock = fakeClock()
  const s = await armed(fakeStore(), clock, 'sid-a')
  s.script.push(async () => {
    await s.windows([five(99.6)]) // the window filled while the ping was out
    return apiError(429, 'rate_limit')
  })
  await request(s)
  await clock.advance(50 * MIN) // exactly the ping time: no retry delay passes
  assert.equal(s.forkCalls.length, 1)
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.stopReason, 'used-up')
  assert.equal(st.stopStatus, 429)
  assert.equal(st.stoppedAt, NOW + 50 * MIN)
  assert.deepEqual(st.receipts.map(r => r.ok), [false])
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(clock.pending().length, 0)
})

test('429 with the 5H window used up in the engine\'s live reading only: no retry ping', async () => {
  const clock = fakeClock()
  const s = await armed(fakeStore(), clock, 'sid-a')
  s.script.push(() => {
    s.rateLimits = [five(100)] // $.state still shows 20% used (no session.measure yet)
    return apiError(429, 'rate_limit')
  })
  await request(s)
  await clock.advance(2 * HOUR)
  assert.equal(s.forkCalls.length, 1)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'used-up')
})

test('/resume in the same process with initSwitch throwing: armKeepwarm still runs and mirrors the store', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-old')
  await s.windows(s.rateLimits)
  await store.api.set(switchKey('sid-new'), { armedUntil: RESET })
  const get = s.$.store.get
  s.$.store.get = async key => {
    if (key === 'default') throw new Error('store unreadable')
    return get(key)
  }
  s.sid = 'sid-new' // same process, resumed id (no session.start)
  await onKeepwarmSessionStart(s.$, 'resume')
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-new', state: 'on', armedUntil: RESET })
})

test('armKeepwarm writes the mirror from the store: on with armedUntil, or off', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-a')
  // A resumed process: the store has this id's record, $.state has nothing, no classic.SessionStart.
  await store.api.set(switchKey('sid-a'), { armedUntil: RESET })
  await onKeepwarmStart(s.$)
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: RESET })
  // The record goes (another path deleted it): the next arm mirrors off.
  await store.api.delete(switchKey('sid-a'))
  await armKeepwarm(s.$)
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'off' })
})

test('two sessions: only the one switched on pings; turning one off never touches the other', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const a = await armed(store, clock, 'sid-a')
  const b = session(store, clock, 'sid-b')
  await b.windows(b.rateLimits)
  await request(a)
  await request(b)
  await clock.advance(51 * MIN)
  assert.equal(a.forkCalls.length, 1)
  assert.equal(b.forkCalls.length, 0)

  // Both on; then a goes off: b keeps its switch and its pings.
  await setSwitch(b.$, 'on')
  await armKeepwarm(b.$)
  await setSwitch(a.$, 'off')
  await armKeepwarm(a.$)
  assert.deepEqual(await getSwitch(b.$), { state: 'on', armedUntil: RESET })
  assert.equal(store.map.has(switchKey('sid-b')), true)
  await clock.advance(60 * MIN)
  assert.deepEqual(forkTimes(a), [50 * MIN], 'a')
  // b was due already (last request + 50 min passed while off): pings at once, then 50 min later.
  assert.deepEqual(forkTimes(b), [51 * MIN, 101 * MIN], 'b')
  assert.equal((await readKeepwarm(a.$, 'sid-a')).stopReason, 'switched-off')
  assert.equal((await readKeepwarm(b.$, 'sid-b')).stopReason, undefined)
})

test('subagent turns never write cache facts and never reschedule', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s, { agentId: 'agent-1' })
  assert.equal(await readCache(s.$, 'sid-a'), undefined)
  assert.equal(clock.pending().length, 0)

  await request(s) // main request at NOW
  await clock.advance(40 * MIN)
  await request(s, { agentId: 'agent-1' }) // a subagent 40 min later does not move the timer
  assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW)
  await clock.advance(10 * MIN)
  assert.deepEqual(forkTimes(s), [50 * MIN])
})

test('main request: cache facts stamped at the step start with tokens, model and context window', async () => {
  const clock = fakeClock()
  const s = session(fakeStore(), clock, 'sid-a')
  await request(s, { read: 70_000, write: 1_200, input: 90, model: 'claude-sonnet-5-5' })
  assert.deepEqual(await readCache(s.$, 'sid-a'), {
    sid: 'sid-a',
    lastRequestAt: NOW,
    inputTokens: 90,
    cacheReadTokens: 70_000,
    cacheWriteTokens: 1_200,
    model: 'claude-sonnet-5-5',
    contextWindow: 200_000,
  })
  // A step with no response (failed request) writes nothing.
  const gen = onStep(s.$, { turnId: 't', index: 1, model: 'x', messageCount: 3 }, async function* () {
    return { turnId: 't', index: 1, answer: '', toolUses: [], stopReason: null, usage: null }
  })
  clock.now += MIN
  while (!(await gen.next()).done);
  assert.equal((await readCache(s.$, 'sid-a')).lastRequestAt, NOW)
})

test('API-key process: no five_hour window on the first response turns the switch off', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  // The switch was armed from the 5H reset another session saw (store fallback).
  const s = await armed(store, clock, 'sid-a')
  s.rateLimits = []
  const next = async e => ({ answer: e.answer })
  await onTurnComplete(s.$, { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', usage: { ...usageOf(1, 1), model: 'm' } }, next)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'no-5h-window')

  // A subscription process keeps its switch.
  resetKeepwarm()
  const t = await armed(fakeStore(), fakeClock(), 'sid-b')
  await onTurnComplete(t.$, { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', usage: { ...usageOf(1, 1), model: 'm' } }, next)
  assert.deepEqual(await getSwitch(t.$), { state: 'on', armedUntil: RESET })
  // A subagent's turn is not checked.
  t.rateLimits = []
  resetKeepwarm()
  await onTurnComplete(t.$, { answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId: 'x', usage: { ...usageOf(1, 1), model: 'm' } }, next)
  assert.deepEqual(await getSwitch(t.$), { state: 'on', armedUntil: RESET })
})

test('no five_hour window at fire time: stop, no ping', async () => {
  const clock = fakeClock()
  const s = await armed(fakeStore(), clock, 'sid-a')
  await request(s)
  await s.windows([])
  await clock.advance(HOUR)
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'no-5h-window')
})

test('local.json test interval drives the engine; missing or invalid keeps 50 minutes', async () => {
  const clock = fakeClock()
  const s = session(fakeStore(), clock, 'sid-a', { files: { '/plugin/local.json': '{"keepwarmTestMinutes": 3}' } })
  await s.windows(s.rateLimits)
  await setSwitch(s.$, 'on')
  await onKeepwarmStart(s.$)
  assert.equal(currentPeriodMs(), 3 * MIN)
  await request(s)
  await clock.advance(10 * MIN)
  assert.deepEqual(forkTimes(s), [3, 6, 9].map(m => m * MIN))

  const none = session(fakeStore(), clock, 'sid-b')
  assert.equal(await loadInterval(none.$), PING_AFTER_MS)
  const bad = session(fakeStore(), clock, 'sid-c', { files: { '/plugin/local.json': '{"keepwarmTestMinutes": "soon"}' } })
  assert.equal(await loadInterval(bad.$), PING_AFTER_MS)
})

test('hot reload: session.start re-arms from stored state', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(20 * MIN)
  // The module reloads: its timers and runtime are gone; $.state and the store stay.
  clock.timers.forEach(t => (t.cancelled = true))
  resetKeepwarm()
  await onKeepwarmStart(s.$)
  await clock.advance(30 * MIN)
  assert.deepEqual(forkTimes(s), [50 * MIN])

  // Reloaded after the cache's est. lifetime: stop, no ping.
  clock.timers.forEach(t => (t.cancelled = true))
  resetKeepwarm()
  clock.now += 2 * HOUR
  await onKeepwarmStart(s.$)
  await clock.advance(0)
  assert.equal(s.forkCalls.length, 1)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'cache-gone')
})

test('/clear: the new session drops the old timer; a stale timer never pings or touches the new switch', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  // Same process, new id (no session.start after /clear).
  s.sid = 'sid-new'
  await onKeepwarmSessionStart(s.$, 'clear')
  await clock.advance(2 * HOUR)
  assert.equal(s.forkCalls.length, 0)
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-new', state: 'off' })
  // The old session's record is its own; nothing here deleted it.
  assert.equal(store.map.has(switchKey('sid-a')), true)

  // session.end for an id stops its timer.
  resetKeepwarm()
  const t = await armed(fakeStore(), clock, 'sid-t')
  await request(t)
  onKeepwarmEnd('sid-t')
  await clock.advance(2 * HOUR)
  assert.equal(t.forkCalls.length, 0)
})

test('receipts and pingsPlanned reach the band view model', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(51 * MIN)
  const now = clock.now
  const kw = await keepwarmBand(s.$, 'sid-a', now)
  assert.equal(kw.receipts.length, 1)
  assert.equal(kw.pingsPlanned, 4) // 100, 150, 200, 250 min
  const m = bandModel(
    { sid: 'sid-a', windows: s.rateLimits, cache: await readCache(s.$, 'sid-a'), switch: await readSwitchView(s.$), ...kw, utcOffsetMin: 0 },
    now,
  )
  assert.equal(m.keepwarm.state, 'on')
  assert.equal(m.keepwarm.pingsSent, 1)
  assert.equal(m.keepwarm.pingsPlanned, 4)
  assert.equal(m.keepwarm.lastReceipt.ok, true)
  assert.equal(m.keepwarm.lastReceipt.atText, '16:50')
  assert.equal(m.keepwarm.lastReceipt.cacheReadTokens, 84_000)
  assert.equal(m.keepwarm.warmUntilText, '21:10') // last planned ping 250 min + 60 min

  // Off: receipts stay for the band, nothing planned.
  await setSwitch(s.$, 'off')
  await armKeepwarm(s.$)
  assert.deepEqual(Object.keys(await keepwarmBand(s.$, 'sid-a', now)), ['receipts'])
})

test('a new run (switch armed for another reset) starts with no receipts', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(51 * MIN)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).receipts.length, 1)
  // Same window, on again: the run continues.
  await setSwitch(s.$, 'off')
  await armKeepwarm(s.$)
  await setSwitch(s.$, 'on')
  await armKeepwarm(s.$)
  const again = await readKeepwarm(s.$, 'sid-a')
  assert.equal(again.receipts.length, 1)
  assert.equal(again.stopReason, undefined)
  // A later window: a new run.
  const later = RESET + 5 * HOUR
  clock.now = RESET + MIN
  await s.windows([five(10, later)])
  await setSwitch(s.$, 'on')
  await armKeepwarm(s.$)
  assert.deepEqual((await readKeepwarm(s.$, 'sid-a')).receipts, [])
})

// ------------------------------------------------------------ 8h mode (task 9)

const EIGHT = NOW + 8 * HOUR

test('12h (command only): armedUntil = click + 12 h, stored with mode 12h, pings go on across the 5H reset until then', async () => {
  assert.equal(TWELVE_HOURS_MS, 12 * HOUR)
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-a')
  await s.windows(s.rateLimits)
  assert.deepEqual(await setSwitch(s.$, '12h'), { ok: true, state: 'on', armedUntil: NOW + 12 * HOUR, mode: '12h' })
  await armKeepwarm(s.$)
  assert.deepEqual(store.map.get(switchKey('sid-a')), { armedUntil: NOW + 12 * HOUR, mode: '12h' })
  assert.deepEqual(parseSaved({ armedUntil: 5, mode: '12h' }), { armedUntil: 5, mode: '12h' })
  await request(s)
  await clock.advance(RESET - NOW + 1)
  await s.windows([])
  s.rateLimits = []
  await clock.advance(12 * HOUR)
  assert.equal(s.forkCalls.length, 14) // 50 ... 700 min; 750 is past the 12 h
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.stopReason, 'reset')
  assert.equal(st.stoppedAt, NOW + 12 * HOUR)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  // "on" from 12h with no window: off, like 8h; toggleEightHours from 12h → 8h from now
  resetKeepwarm()
  const t = session(fakeStore(), fakeClock(), 'sid-b')
  await t.windows(t.rateLimits)
  await setSwitch(t.$, '12h')
  assert.deepEqual(await toggleEightHours(t.$), { left8h: false, result: { ok: true, state: 'on', armedUntil: EIGHT, mode: '8h' } })
})

/** A session with windows and the switch in 8h mode from the clock's now. */
async function armed8h(store, clock, sid, opts) {
  const s = session(store, clock, sid, opts)
  await s.windows(s.rateLimits)
  assert.deepEqual(await setSwitch(s.$, '8h'), { ok: true, state: 'on', armedUntil: clock.now + EIGHT_HOURS_MS, mode: '8h' })
  await armKeepwarm(s.$)
  return s
}

test('8h from off: armedUntil = click + 8 h, stored and mirrored with mode 8h', async () => {
  assert.equal(EIGHT_HOURS_MS, 8 * HOUR)
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  assert.deepEqual(store.map.get(switchKey('sid-a')), { armedUntil: EIGHT, mode: '8h' })
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: EIGHT, mode: '8h' })
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: EIGHT, mode: '8h' })
  assert.equal(s.forkCalls.length, 0)
})

test('8h from on: the reset cap is replaced by 8 h from the click (a new run)', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s)
  await clock.advance(51 * MIN)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).receipts.length, 1)
  const click = clock.now
  assert.deepEqual(await setSwitch(s.$, '8h'), { ok: true, state: 'on', armedUntil: click + 8 * HOUR, mode: '8h' })
  await armKeepwarm(s.$)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: click + 8 * HOUR, mode: '8h' })
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.runUntil, click + 8 * HOUR)
  assert.deepEqual(st.receipts, [])
})

test('8h: pings go on across the 5H reset (no window right after it) and stop at armedUntil, the last one before it included', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  await request(s)
  assert.deepEqual(await keepwarmBand(s.$, 'sid-a', clock.now), { receipts: [], pingsPlanned: 9, warmUntil: clock.now + 510 * MIN }) // last ping 450 min + 60
  await clock.advance(RESET - NOW + 1) // pings at 50 ... 250 min, then the 5H reset
  // Right after the reset no window runs: none in $.state, none in the live reading.
  await s.windows([])
  s.rateLimits = []
  await clock.advance(8 * HOUR)
  assert.deepEqual(forkTimes(s), [50, 100, 150, 200, 250, 300, 350, 400, 450].map(m => m * MIN))
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.equal(st.receipts.length, 9)
  assert.ok(st.receipts.every(r => r.ok))
  assert.equal(st.stopReason, 'reset') // armedUntil reached (the end of the 8 hours)
  assert.equal(st.stoppedAt, EIGHT)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(store.map.has(switchKey('sid-a')), false)
  assert.equal(clock.pending().length, 0)
})

test('8h: a ping due one ms before armedUntil is sent; one due at it is not', async () => {
  const clock = fakeClock()
  const s = await armed8h(fakeStore(), clock, 'sid-a')
  await s.windows([])
  clock.now = EIGHT - 50 * MIN - 1
  await request(s)
  await clock.advance(HOUR)
  assert.deepEqual(s.forkCalls.map(c => c.at), [EIGHT - 1])

  resetKeepwarm()
  const clock2 = fakeClock()
  const t = await armed8h(fakeStore(), clock2, 'sid-b')
  await t.windows([])
  clock2.now = EIGHT - 50 * MIN
  await request(t)
  await clock2.advance(HOUR)
  assert.equal(t.forkCalls.length, 0)
  assert.equal((await readKeepwarm(t.$, 'sid-b')).stopReason, 'reset')
})

test('8h: a stale window after the reset (still 99.6% used) is not used-up; a busy ping then retries', async () => {
  const clock = fakeClock()
  const s = await armed8h(fakeStore(), clock, 'sid-a')
  await request(s)
  await clock.advance(RESET - NOW + 1)
  // The engine keeps the last reading until the next response: reset passed, figures stale.
  await s.windows([five(99.6, RESET)])
  s.rateLimits = [five(100, RESET)]
  s.script.push(apiError(429, 'rate_limit'))
  await clock.advance(30 * MIN)
  assert.deepEqual(forkTimes(s), [50, 100, 150, 200, 250, 300].map(m => m * MIN).concat([300 * MIN + RETRY_DELAYS_MS[0]]))
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, undefined)
  assert.equal(modeOf(await getSwitch(s.$)), '8h')
})

test('8h: a running 5H window showing 0% left still stops it (used-up)', async () => {
  const clock = fakeClock()
  const s = await armed8h(fakeStore(), clock, 'sid-a')
  await request(s)
  await s.windows([five(99.6)]) // the running window, reset ahead
  await clock.advance(HOUR)
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'used-up')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('8h needs a running 5H window to start: refused, nothing stored', async () => {
  const store = fakeStore()
  const s = session(store, fakeClock(), 'sid-a')
  assert.deepEqual(await setSwitch(s.$, '8h'), { ok: false, reason: 'no-window' })
  assert.equal(store.map.has(switchKey('sid-a')), false)
})

test('8h pressed again: back to on until the running 5H reset (mode reset), pings stop at the reset', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  await request(s)
  assert.deepEqual(await toggleEightHours(s.$), { left8h: true, result: { ok: true, state: 'on', armedUntil: RESET } })
  await armKeepwarm(s.$)
  assert.deepEqual(store.map.get(switchKey('sid-a')), { armedUntil: RESET })
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: RESET })
  await clock.advance(9 * HOUR)
  assert.deepEqual(forkTimes(s), [50, 100, 150, 200, 250].map(m => m * MIN))
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'reset')
  // From off or on, the toggle goes to 8h.
  resetKeepwarm()
  const t = await armed(fakeStore(), fakeClock(), 'sid-b')
  assert.deepEqual(await toggleEightHours(t.$), { left8h: false, result: { ok: true, state: 'on', armedUntil: EIGHT, mode: '8h' } })
  const u = session(fakeStore(), fakeClock(), 'sid-c')
  await u.windows(u.rateLimits)
  assert.deepEqual(await toggleEightHours(u.$), { left8h: false, result: { ok: true, state: 'on', armedUntil: EIGHT, mode: '8h' } })
})

test('8h pressed again with no running 5H window: off (switched-off), no ping afterwards', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  await request(s)
  await clock.advance(RESET - NOW + 1)
  await s.windows([])
  s.rateLimits = []
  const sent = s.forkCalls.length
  assert.deepEqual(await toggleEightHours(s.$), { left8h: true, result: { ok: false, reason: 'no-window' } })
  await armKeepwarm(s.$)
  assert.equal(store.map.has(switchKey('sid-a')), false)
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'off' })
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'switched-off')
  await clock.advance(9 * HOUR)
  assert.equal(s.forkCalls.length, sent)
})

for (const withArm of [false, true]) {
  test(`Turn off in 8h mode during the fire's reads (${withArm ? 'with' : 'without'} armKeepwarm): off, no fork ever`, async () => {
    const store = fakeStore()
    const clock = fakeClock()
    const s = await armed8h(store, clock, 'sid-a')
    await request(s)
    duringFireReads(s, async () => {
      await setSwitch(s.$, 'off')
      if (withArm) await armKeepwarm(s.$)
    })
    await clock.advance(9 * HOUR)
    assert.equal(s.forkCalls.length, 0)
    assert.deepEqual(await getSwitch(s.$), { state: 'off' })
    assert.equal(store.map.has(switchKey('sid-a')), false)
  })
}

test('Turn off in 8h mode while a ping is out: the reply is dropped, nothing after', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  let answer
  s.script.push(() => new Promise(res => (answer = res)))
  await request(s)
  await clock.advance(50 * MIN - 1)
  clock.fireNext()
  for (let i = 0; i < 20 && !answer; i++) await tick()
  await setSwitch(s.$, 'off')
  await armKeepwarm(s.$)
  answer(WARM)
  await keepwarmIdle()
  const st = await readKeepwarm(s.$, 'sid-a')
  assert.deepEqual(st.receipts, [])
  assert.equal(st.stopReason, 'switched-off')
  await clock.advance(9 * HOUR)
  assert.equal(s.forkCalls.length, 1)
})

test('a record that changes mode with the same armedUntil while a ping is out: the reply is dropped', async () => {
  // armedUntil can match in both modes only by coincidence; the guard compares the mode too.
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed8h(store, clock, 'sid-a')
  let answer
  s.script.push(() => new Promise(res => (answer = res)))
  await request(s)
  await clock.advance(50 * MIN - 1)
  clock.fireNext()
  for (let i = 0; i < 20 && !answer; i++) await tick()
  await store.api.set(switchKey('sid-a'), { armedUntil: EIGHT }) // same time, mode reset
  answer(WARM)
  await keepwarmIdle()
  assert.deepEqual((await readKeepwarm(s.$, 'sid-a')).receipts, [])
})

test('an old record without mode reads as reset mode (stops with no 5H window, as before)', async () => {
  assert.deepEqual(parseSaved({ armedUntil: RESET }), { armedUntil: RESET })
  assert.deepEqual(parseSaved({ armedUntil: RESET, mode: 'reset' }), { armedUntil: RESET })
  assert.deepEqual(parseSaved({ armedUntil: RESET, mode: 'weird' }), { armedUntil: RESET })
  assert.deepEqual(parseSaved({ armedUntil: RESET, mode: '8h' }), { armedUntil: RESET, mode: '8h' })
  assert.equal(modeOf({ armedUntil: RESET }), 'reset')
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-a')
  await s.windows(s.rateLimits)
  await store.api.set(switchKey('sid-a'), { armedUntil: RESET })
  await onKeepwarmStart(s.$)
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: RESET })
  await request(s)
  await s.windows([])
  await clock.advance(HOUR)
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readKeepwarm(s.$, 'sid-a')).stopReason, 'no-5h-window')
})

test('resume after the reset with no window: an 8h record stays on and stays 8h; a new session never starts in 8h', async () => {
  const store = fakeStore()
  const clock = fakeClock(RESET + 10 * MIN)
  const s = session(store, clock, 'sid-a', { windows: [] })
  await store.api.set(switchKey('sid-a'), { armedUntil: EIGHT, mode: '8h' })
  await onKeepwarmSessionStart(s.$, 'resume')
  assert.deepEqual(store.map.get(switchKey('sid-a')), { armedUntil: EIGHT, mode: '8h' })
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: EIGHT, mode: '8h' })
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: EIGHT, mode: '8h' })
  // Past armedUntil it is gone, as any record.
  assert.deepEqual(resolveStartSwitch({ source: 'resume', def: 'off', saved: { armedUntil: EIGHT, mode: '8h' }, fiveResetAt: undefined, now: EIGHT }), { state: 'off' })
  // A new session never starts in 8h, whatever the default.
  assert.deepEqual(resolveStartSwitch({ source: 'startup', def: 'on', saved: { armedUntil: EIGHT, mode: '8h' }, fiveResetAt: RESET, now: NOW }), { state: 'on', armedUntil: RESET })
})

test('warmUntil: last planned ping + cache lifetime; no pings left = last request + lifetime; cold = none', async () => {
  const { warmUntil } = await import('../hooks/keepwarm.ts')
  const P = 50 * MIN
  assert.equal(warmUntil(NOW, NOW, 3, P), NOW + 150 * MIN + 60 * MIN)
  assert.equal(warmUntil(NOW + 10 * MIN, NOW, 0, P), NOW + 60 * MIN)
  assert.equal(warmUntil(NOW + 55 * MIN, NOW, 2, P), NOW + 105 * MIN + 60 * MIN) // overdue: the first ping counts as now
  assert.equal(warmUntil(NOW + 60 * MIN, NOW, 2, P), undefined)
})

test('reserve recorder: a request and a ping add their effective tokens to this session; the ping learns nothing', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await armed(store, clock, 'sid-a')
  await request(s) // 50 + 500 x 2 + 80_000 x 0.05 + 2 x 5 (opus weights)
  assert.equal(store.map.get('eff:sid-a'), 5060)
  assert.ok(store.map.has('rate:last')) // the request learned (a baseline)
  const baseline = JSON.stringify(store.map.get('rate:last'))
  await clock.advance(50 * MIN)
  assert.equal(s.forkCalls.length, 1)
  assert.equal(store.map.get('eff:sid-a'), 5060 + 30 + 40 * 2 + 84_000 * 0.05 + 2 * 5)
  assert.equal(JSON.stringify(store.map.get('rate:last')), baseline)
})
