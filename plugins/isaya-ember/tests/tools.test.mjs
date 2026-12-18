// Node tests of the usage and keepwarm tools and the /isaya-ember command.
// Fake engine only (fake store shared by fake sessions, fake clock, fake
// fork): no real model request is ever made, and no test lets a timer fire.
import { forgetReserveSum } from '../hooks/reserve.ts'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { KEEPWARM_TOOL, onKeepwarmCall, onUsageCall, PERSON_ONLY_TEXT, registerTools, SUBAGENT_DENY, USAGE_TOOL } from '../hooks/tools.ts'
import { HELP_TEXT, intervalText, NOT_TYPED_TEXT, onCommand } from '../hooks/command.ts'
import { loadInterval, onKeepwarmStart, resetKeepwarm } from '../hooks/keepwarm.ts'
import { pressKeepwarm } from '../hooks/band.ts'
import { getDefault, getSwitch, readSwitchView, switchKey, writeCache, writeWindows } from '../hooks/state.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60 * 1000
const HOUR = 60 * MIN
const RESET = NOW + 4 * HOUR + 33 * MIN
const iso = ms => new Date(ms).toISOString()
const FIVE = { kind: 'five_hour', percentUsed: 20.4, resetsAt: iso(RESET) }
const SEVEN = { kind: 'seven_day', percentUsed: 40 } // no reset time

beforeEach(() => resetKeepwarm())

function fakeStore() {
  const map = new Map()
  const copy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  return {
    map,
    api: {
      get: async key => copy(map.get(key)),
      set: async (key, value) => void map.set(key, copy(value)),
      delete: async key => void map.delete(key),
      keys: async () => [...map.keys()],
    },
  }
}

/** Records timers; never fires them. */
function fakeClock(now = NOW) {
  const c = {
    now,
    timers: [],
    after(ms, fn) {
      const t = { at: c.now + ms, fn, cancelled: false }
      c.timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    },
    pending: () => c.timers.filter(t => !t.cancelled),
  }
  return c
}

/** One fake session (process): own $.state, the shared store and clock. A fork is recorded and never answered usefully. */
function session(store, clock, sid) {
  forgetReserveSum() // a new world per test: no reserve sum carried over from the last one
  const state = new Map()
  const s = { sid, forkCalls: [], state }
  s.$ = {
    plugin: { root: '/plugin' },
    fs: { read: async () => { throw new Error('missing') } },
    clock: { now: async () => clock.now, after: (ms, fn) => clock.after(ms, fn) },
    store: store.api,
    session: {
      id: async () => s.sid,
      model: async () => 'claude-opus-5-5',
      usage: async () => ({ startedAt: 0, context: { window: 200_000 }, rateLimits: [] }),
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
        s.forkCalls.push(req)
        return { isAnswered: false, reason: 'nothing-to-fork' }
      },
    },
    ui: { invalidate: () => {}, toast: () => {} },
  }
  return s
}

/** A session with windows and a main request 10 minutes ago (warm cache). */
async function withFacts(store, clock, sid, windows = [FIVE, SEVEN]) {
  const s = session(store, clock, sid)
  await writeWindows(s.$, windows)
  await writeCache(s.$, { sid, lastRequestAt: NOW - 10 * MIN, inputTokens: 50, cacheReadTokens: 80_000, cacheWriteTokens: 500, model: 'claude-opus-5-5', contextWindow: 200_000 })
  return s
}

const call = (s, tool, args = {}) => (tool === USAGE_TOOL ? onUsageCall : onKeepwarmCall)(s.$, { tool, tool_use_id: 'u1', ...args })
/** The person typed the command (the engine's origin `composer`); `origin` overrides it, 'none' leaves it out. */
const cmd = async (s, args, origin = { kind: 'composer' }) => (await onCommand(s.$, { command: 'isaya-ember', args, ...(origin === 'none' ? {} : { origin }) })).text

// ---------------------------------------------------------------- usage

test('usage: a new session with no window answers JSON text: fiveHour null, cache none', async () => {
  const s = session(fakeStore(), fakeClock(), 'sid-a')
  const ran = await call(s, USAGE_TOOL)
  assert.equal(typeof ran.result, 'string')
  const r = JSON.parse(ran.result)
  assert.equal(r.fiveHour, null)
  assert.equal(r.sevenDay, null)
  assert.deepEqual(r.cache, { state: 'none', minutesLeft: null, idleMinutes: null, tokens: null, contextPercent: null, model: 'claude-opus-5-5' })
  assert.deepEqual(r.keepwarm, { state: 'no-window', mode: null, until: null, pingsSent: 0, pingsPlanned: null, lastPing: null, stopReason: null })
  assert.equal(r.newSessionDefault, 'off')
})

test('usage: windows, cache and default; a window with no reset time has null reset fields', async () => {
  const store = fakeStore()
  const s = await withFacts(store, fakeClock(), 'sid-a')
  await store.api.set('default', 'on')
  const r = JSON.parse((await call(s, USAGE_TOOL)).result)
  assert.deepEqual(r.fiveHour, { percentUsed: 20, percentLeft: 80, low: false, resetsAt: iso(RESET), resetsIn: '4h 33m' })
  assert.deepEqual(r.sevenDay, { percentUsed: 40, percentLeft: 60, low: false, resetsAt: null, resetsIn: null })
  assert.deepEqual(r.cache, { state: 'warm', minutesLeft: 50, idleMinutes: 10, tokens: 80_500, contextPercent: 40, model: 'claude-opus-5-5' })
  assert.equal(r.keepwarm.state, 'off')
  assert.equal(r.newSessionDefault, 'on')
})

test('usage: a subagent gets the same answer as the main session', async () => {
  const s = await withFacts(fakeStore(), fakeClock(), 'sid-a')
  const main = await call(s, USAGE_TOOL)
  const sub = await call(s, USAGE_TOOL, { agentId: 'agent-1' })
  assert.equal(typeof sub.result, 'string')
  assert.equal(sub.result, main.result)
})

// ---------------------------------------------------------------- keepwarm tool

test('keepwarm tool on / 8h / 12h from main: refused person-only, nothing written, no timer (decision 0005)', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  const before = JSON.stringify([...store.map])
  for (const state of ['on', '8h', '12h']) {
    const ran = await call(s, KEEPWARM_TOOL, { state })
    assert.equal(typeof ran.result, 'string')
    const r = JSON.parse(ran.result)
    assert.equal(r.refused, 'person-only')
    assert.equal(r.message, PERSON_ONLY_TEXT)
    assert.match(r.message, /\/isaya-ember warm/)
    assert.equal(r.state, 'off')
  }
  assert.equal(JSON.stringify([...store.map]), before)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(clock.pending().length, 0)
  assert.equal(s.forkCalls.length, 0)
})

test("keepwarm tool on while the person's keepwarm runs: refused person-only, the switch stays as it was", async () => {
  const store = fakeStore()
  const s = await withFacts(store, fakeClock(), 'sid-a')
  await cmd(s, 'warm 8h')
  const record = JSON.stringify(store.map.get(switchKey('sid-a')))
  const r = JSON.parse((await call(s, KEEPWARM_TOOL, { state: 'on' })).result)
  assert.equal(r.refused, 'person-only')
  assert.equal(r.mode, '8h')
  assert.equal(JSON.stringify(store.map.get(switchKey('sid-a'))), record)
})

test('keepwarm from a subagent: deny, nothing changed', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  const before = JSON.stringify([...store.map])
  for (const state of ['on', 'off']) {
    assert.deepEqual(await call(s, KEEPWARM_TOOL, { state, agentId: 'agent-1' }), { deny: SUBAGENT_DENY })
  }
  assert.equal(JSON.stringify([...store.map]), before)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(clock.pending().length, 0)
})

test('keepwarm with a bad state: refused bad-value, nothing changed', async () => {
  const store = fakeStore()
  const s = await withFacts(store, fakeClock(), 'sid-a')
  for (const args of [{ state: 'maybe' }, {}, { state: true }, { state: 'OFF' }]) {
    const ran = await call(s, KEEPWARM_TOOL, args)
    assert.equal(typeof ran.result, 'string')
    const r = JSON.parse(ran.result)
    assert.equal(r.refused, 'bad-value')
    assert.equal(r.state, 'off')
  }
  assert.equal(store.map.has(switchKey('sid-a')), false)
})

test('keepwarm off: this switch off, timer cancelled, the other session untouched', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const a = await withFacts(store, clock, 'sid-a')
  const b = await withFacts(store, clock, 'sid-b')
  await cmd(a, 'warm')
  await cmd(b, 'warm')
  const bRecord = JSON.stringify(store.map.get(switchKey('sid-b')))
  assert.equal(clock.pending().length, 2)

  const r = JSON.parse((await call(a, KEEPWARM_TOOL, { state: 'off' })).result)
  assert.equal(r.state, 'off')
  assert.equal(r.stopReason, 'switched-off')
  assert.deepEqual(await getSwitch(a.$), { state: 'off' })
  assert.equal(JSON.stringify(store.map.get(switchKey('sid-b'))), bRecord)
  assert.deepEqual(await getSwitch(b.$), { state: 'on', armedUntil: RESET })
  assert.equal(clock.pending().length, 1)
  assert.equal(a.forkCalls.length + b.forkCalls.length, 0)
})

// ---------------------------------------------------------------- /isaya-ember

test('/isaya-ember warm: on until the reset, timer armed; warm off: off, other session untouched', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const a = await withFacts(store, clock, 'sid-a')
  const b = await withFacts(store, clock, 'sid-b')
  await cmd(b, 'warm')

  assert.match(await cmd(a, '  WARM '), /^Keepwarm on for this session until \d\d:\d\d\./)
  assert.deepEqual(await getSwitch(a.$), { state: 'on', armedUntil: RESET })
  assert.equal(clock.pending().length, 2)

  assert.equal(await cmd(a, 'warm off'), 'Keepwarm off for this session.')
  assert.deepEqual(await getSwitch(a.$), { state: 'off' })
  assert.deepEqual(await getSwitch(b.$), { state: 'on', armedUntil: RESET })
  assert.equal(clock.pending().length, 1)
  assert.equal(a.forkCalls.length + b.forkCalls.length, 0)
})

test('/isaya-ember warm with no 5H window: refused, stays off', async () => {
  const s = session(fakeStore(), fakeClock(), 'sid-a')
  assert.equal(await cmd(s, 'warm'), 'Keepwarm needs a running 5H window: it stays off.')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
})

test('/isaya-ember status: windows, cache, keepwarm and the default', async () => {
  const s = await withFacts(fakeStore(), fakeClock(), 'sid-a')
  await cmd(s, 'warm')
  const lines = (await cmd(s, 'status')).split('\n')
  assert.equal(lines.length, 6) // the reserve line (task 3) shows while keepwarm is on
  assert.match(lines[0], /^5H 80% left · resets in 4h 33m \(\d\d:\d\d\)$/)
  assert.equal(lines[1], '7D 60% left')
  assert.equal(lines[2], 'Cache warm · 50m left · idle 10m (est.)')
  assert.match(lines[3], /^Keepwarm on until \d\d:\d\d · pings 0 of \d+$/)
  assert.equal(lines[4], '5% reserve · learning · all sessions 5%')
  assert.equal(lines[5], 'New sessions: keepwarm off')

  await cmd(s, 'warm off')
  assert.match(await cmd(s, 'status'), /\nKeepwarm off · stopped: switched-off\n/)

  const fresh = session(fakeStore(), fakeClock(), 'sid-n')
  assert.equal(await cmd(fresh, 'status'), '5H no window\n7D no window\nCache none yet (no request in this session)\nKeepwarm off (no 5H window)\nNew sessions: keepwarm off')
})

test('/isaya-ember default on|off: new sessions only; running switches unchanged', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const on = await withFacts(store, clock, 'sid-on')
  const off = await withFacts(store, clock, 'sid-off')
  await cmd(on, 'warm')
  const records = () => JSON.stringify([store.map.get(switchKey('sid-on')), store.map.get(switchKey('sid-off'))])
  const before = records()

  assert.equal(await cmd(off, 'default on'), 'New sessions now start with keepwarm on. Running sessions keep their own switch.')
  assert.equal(await getDefault(off.$), 'on')
  assert.equal(records(), before)
  assert.deepEqual(await getSwitch(off.$), { state: 'off' })
  assert.deepEqual(await getSwitch(on.$), { state: 'on', armedUntil: RESET })

  assert.equal(await cmd(on, 'default off'), 'New sessions now start with keepwarm off. Running sessions keep their own switch.')
  assert.equal(await getDefault(on.$), 'off')
  assert.equal(records(), before)
  assert.deepEqual(await getSwitch(on.$), { state: 'on', armedUntil: RESET })
})

test('/isaya-ember with no option or an unknown one: the help', async () => {
  const s = session(fakeStore(), fakeClock(), 'sid-a')
  assert.equal(await cmd(s, ''), HELP_TEXT)
  assert.equal(await cmd(s, 'warm please'), `Unknown option: warm please\n${HELP_TEXT}`)
  for (const opt of ['warm', 'warm off', 'status', 'default on', 'default off']) assert.ok(HELP_TEXT.includes(opt))
})

// ---------------------------------------------------------------- review fixes (task 7b)

test('the keepwarm tool description: on only by the person, cost grows with the context, account-wide 5H, stopReason', async () => {
  const specs = []
  await registerTools({ tool: { register: async spec => void specs.push(spec) } })
  const kw = specs.find(sp => sp.name === 'keepwarm')
  assert.ok(kw)
  assert.match(kw.description, /Only the person can turn keepwarm on/)
  assert.match(kw.description, /re-reading the whole conversation from the cache/)
  assert.match(kw.description, /cost grows with the context, estimate/)
  assert.match(kw.description, /account-wide 5H window/)
  assert.match(kw.description, /switch itself off/)
  assert.match(kw.description, /stopReason/)
  assert.doesNotMatch(kw.description, /about one cache read/)
})

test('resume with no classic.SessionStart: the mirror matches the store; one press of the band button turns it off', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  // The store holds this id's record from the earlier process; $.state has no switch mirror.
  await store.api.set(switchKey('sid-a'), { armedUntil: RESET })
  assert.equal(await readSwitchView(s.$), undefined)
  await onKeepwarmStart(s.$) // session.start only
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'on', armedUntil: RESET })
  assert.equal(JSON.parse((await call(s, USAGE_TOOL)).result).keepwarm.state, 'on')
  await pressKeepwarm(s.$)
  assert.equal(store.map.has(switchKey('sid-a')), false)
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.deepEqual(await readSwitchView(s.$), { sid: 'sid-a', state: 'off' })
  assert.equal(clock.pending().length, 0)
})

test('/isaya-ember warm, warm off, default on|off: refused unless the person typed it; status and help answer anyone', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  await cmd(s, 'warm') // the person turns it on
  const before = JSON.stringify([...store.map])
  const timers = clock.pending().length
  for (const origin of [{ kind: 'plugin', name: 'other' }, { kind: 'sdk' }, { kind: 'bridge' }, 'none']) {
    for (const opt of ['warm', 'warm off', ' Default  ON ', 'default off']) {
      assert.equal(await cmd(s, opt, origin), NOT_TYPED_TEXT, `${JSON.stringify(origin)} ${opt}`)
    }
    assert.match(await cmd(s, 'status', origin), /^5H /)
    assert.equal(await cmd(s, '', origin), HELP_TEXT)
  }
  assert.equal(JSON.stringify([...store.map]), before)
  assert.equal(clock.pending().length, timers)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: RESET })
  assert.equal(await getDefault(s.$), 'off')
})

test('/isaya-ember warm names the real ping interval', async () => {
  assert.equal(intervalText(50 * MIN), '50 min')
  assert.equal(intervalText(3 * MIN), '3 min')
  assert.equal(intervalText(30_000), '30 s')
  const clock = fakeClock()
  const s = await withFacts(fakeStore(), clock, 'sid-a')
  assert.match(await cmd(s, 'warm'), /A ping about every 50 min,/)
  s.$.fs.read = async () => '{"keepwarmTestMinutes": 3}'
  await loadInterval(s.$)
  assert.match(await cmd(s, 'warm'), /A ping about every 3 min,/)
})

// ---------------------------------------------------------------- 8h mode (task 9)

test('keepwarm tool off stops a timed run the person started (8h)', async () => {
  const clock = fakeClock()
  const s = await withFacts(fakeStore(), clock, 'sid-a')
  await cmd(s, 'warm 8h')
  assert.equal(clock.pending().length, 1)
  assert.equal(JSON.parse((await call(s, KEEPWARM_TOOL, { state: 'off' })).result).state, 'off')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(clock.pending().length, 0)
})

test('keepwarm tool state 8h from a subagent: deny, nothing changed', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  const before = JSON.stringify([...store.map])
  assert.deepEqual(await call(s, KEEPWARM_TOOL, { state: '8h', agentId: 'agent-1' }), { deny: SUBAGENT_DENY })
  assert.equal(JSON.stringify([...store.map]), before)
  assert.equal(clock.pending().length, 0)
})

test('the keepwarm tool takes only "off" in its schema and names the command for turning on', async () => {
  const specs = []
  await registerTools({ tool: { register: async spec => void specs.push(spec) } })
  const kw = specs.find(sp => sp.name === 'keepwarm')
  assert.deepEqual(kw.inputSchema.properties.state.enum, ['off'])
  assert.match(kw.description, /Only the person can turn keepwarm on/)
  assert.match(kw.description, /\/isaya-ember warm/)
  assert.match(specs.find(sp => sp.name === 'usage').description, /mode "reset" \| "8h"/)
})

test('/isaya-ember warm 8h: on for 8 hours; status names 8h; warm goes back to the reset; warm off stops it', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  assert.match(await cmd(s, ' warm  8H '), /^Keepwarm on for this session for 8 hours, until \d\d:\d\d, across the 5H reset\. A ping about every 50 min,/)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: NOW + 8 * HOUR, mode: '8h' })
  assert.match((await cmd(s, 'status')).split('\n')[3], /^Keepwarm 8h until \d\d:\d\d · pings 0 of \d+$/)
  assert.match(await cmd(s, 'warm'), /^Keepwarm on for this session until \d\d:\d\d\./)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: RESET })
  await cmd(s, 'warm 8h')
  assert.equal(await cmd(s, 'warm off'), 'Keepwarm off for this session.')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  assert.equal(s.forkCalls.length, 0)
  // no window
  const fresh = session(fakeStore(), fakeClock(), 'sid-n')
  assert.equal(await cmd(fresh, 'warm 8h'), 'Keepwarm needs a running 5H window: it stays off.')
  // only the person may run it
  const before = JSON.stringify([...store.map])
  for (const origin of [{ kind: 'plugin', name: 'other' }, { kind: 'sdk' }, 'none']) assert.equal(await cmd(s, 'warm 8h', origin), NOT_TYPED_TEXT)
  assert.equal(JSON.stringify([...store.map]), before)
  assert.ok(HELP_TEXT.includes('warm 8h'))
})

test('/isaya-ember warm 12h: on for 12 hours; status names 12h; warm goes back to the reset; typed by the person only', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock, 'sid-a')
  assert.match(await cmd(s, 'warm 12h'), /^Keepwarm on for this session for 12 hours, until \d\d:\d\d, across the 5H reset\. A ping about every 50 min,/)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: NOW + 12 * HOUR, mode: '12h' })
  assert.match((await cmd(s, 'status')).split('\n')[3], /^Keepwarm 12h until \d\d:\d\d · pings 0 of \d+$/)
  assert.match(await cmd(s, 'warm'), /^Keepwarm on for this session until \d\d:\d\d\./)
  assert.deepEqual(await getSwitch(s.$), { state: 'on', armedUntil: RESET })
  await cmd(s, 'warm 12h')
  assert.equal(await cmd(s, 'warm off'), 'Keepwarm off for this session.')
  assert.deepEqual(await getSwitch(s.$), { state: 'off' })
  const fresh = session(fakeStore(), fakeClock(), 'sid-n')
  assert.equal(await cmd(fresh, 'warm 12h'), 'Keepwarm needs a running 5H window: it stays off.')
  const before = JSON.stringify([...store.map])
  for (const origin of [{ kind: 'plugin', name: 'other' }, { kind: 'sdk' }, 'none']) assert.equal(await cmd(s, 'warm 12h', origin), NOT_TYPED_TEXT)
  assert.equal(JSON.stringify([...store.map]), before)
  assert.ok(HELP_TEXT.includes('warm 12h'))
})

test('the keepwarm tool does not take "12h" (command only)', async () => {
  const specs = []
  await registerTools({ tool: { register: async spec => void specs.push(spec) } })
  assert.ok(!specs.find(sp => sp.name === 'keepwarm').inputSchema.properties.state.enum.includes('12h'))
})
