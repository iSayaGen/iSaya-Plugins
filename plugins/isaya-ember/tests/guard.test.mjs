// Node tests of the keepwarm reserve's guard, continue-after-reset, the
// reserve sync points, `/isaya-ember reserve` and the reserve report.
// Fake engine only: no real model request; timers fire only when a test fires them.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  CONTINUE_PROMPT,
  CONTINUE_TOAST,
  EXEMPT_TOOLS,
  guardIdle,
  guardStopKey,
  mainGuardText,
  onGuardCall,
  onGuardSpawn,
  onGuardStart,
  resetGuard,
  SUBAGENT_GUARD_TEXT,
} from '../hooks/guard.ts'
import { NOT_TYPED_TEXT, onCommand, RESERVE_USAGE } from '../hooks/command.ts'
import { keepwarmIdle, onStep, reserveSyncIdle, resetKeepwarm, armKeepwarm } from '../hooks/keepwarm.ts'
import { reserveIdle, reserveKey, reserveOffKey, forgetReserveSum } from '../hooks/reserve.ts'
import { setSwitch, switchKey, writeCache, writeWindows } from '../hooks/state.ts'
import { onUsageCall, USAGE_TOOL } from '../hooks/tools.ts'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const RESET = Date.parse('2026-11-12T13:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const iso = ms => new Date(ms).toISOString()
const five = percentUsed => ({ kind: 'five_hour', percentUsed, resetsAt: iso(RESET) })
const ENTRY = { percent: 5, tokens: 0, measured: false, until: RESET, at: NOW }
const WARM = { isAnswered: true, text: 'ok', usage: { input_tokens: 30, output_tokens: 2, cache_read_input_tokens: 84_000, cache_creation_input_tokens: 40 } }

beforeEach(() => {
  resetKeepwarm()
  resetGuard()
})

function fakeStore() {
  const map = new Map()
  const copy = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  const s = {
    map,
    sets: [],
    failGet: false,
    api: {
      get: async key => {
        if (s.failGet) throw new Error('store down')
        return copy(map.get(key))
      },
      set: async (key, value) => {
        s.sets.push(key)
        map.set(key, copy(value))
      },
      delete: async key => void map.delete(key),
      keys: async () => [...map.keys()],
    },
  }
  return s
}

function fakeClock(now = NOW) {
  const c = {
    now,
    timers: [],
    after(ms, fn) {
      const t = { at: c.now + ms, fn, cancelled: false, fired: false }
      c.timers.push(t)
      return { cancel: () => void (t.cancelled = true) }
    },
    pending: () => c.timers.filter(t => !t.cancelled && !t.fired),
    /** Pending timers due at `at`. */
    at: at => c.timers.filter(t => !t.cancelled && !t.fired && t.at === at),
    async fire(t) {
      c.now = Math.max(c.now, t.at)
      t.fired = true
      t.fn()
      await guardIdle()
      await keepwarmIdle()
      await reserveSyncIdle()
      await new Promise(r => setImmediate(r))
    },
  }
  return c
}

function session(store, clock, sid) {
  forgetReserveSum() // a new world per test: no reserve sum carried over from the last one
  const state = new Map()
  const s = { sid, toasts: [], submits: [], forkAnswer: WARM, state }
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
    model: { fork: async () => s.forkAnswer },
    ui: { invalidate: () => {}, toast: text => void s.toasts.push(text) },
    prompt: { submit: async req => void s.submits.push(req) },
  }
  return s
}

const CONTINUE_AT = RESET + MIN
const continueTimers = clock => clock.at(CONTINUE_AT)

/** A session whose guard is active: keepwarm on, a 5% reserve, 3% of the 5H window left. */
async function activeSession(store, clock, sid = 'sid-a') {
  const s = session(store, clock, sid)
  await writeWindows(s.$, [five(97)])
  await store.api.set(switchKey(sid), { armedUntil: RESET })
  await store.api.set(reserveKey(sid), ENTRY)
  // A request was made, so pings are ahead: a sync (armKeepwarm) keeps a 5% reserve.
  await writeCache(s.$, { sid, lastRequestAt: clock.now - 10 * MIN, cacheReadTokens: 80_000, cacheWriteTokens: 500, model: 'claude-opus-5-5' })
  return s
}

/** A session with windows and a main request 10 minutes ago (warm cache), keepwarm off. */
async function withFacts(store, clock, sid = 'sid-a', windows = [five(20)]) {
  const s = session(store, clock, sid)
  await writeWindows(s.$, windows)
  await writeCache(s.$, { sid, lastRequestAt: clock.now - 10 * MIN, inputTokens: 50, cacheReadTokens: 80_000, cacheWriteTokens: 500, model: 'claude-opus-5-5', contextWindow: 200_000 })
  return s
}

function recorder(result = { result: 'ran' }) {
  const calls = []
  const next = async e => {
    calls.push(e)
    return result
  }
  return { calls, next }
}

const call = (s, tool, extra = {}) => {
  const r = recorder()
  return onGuardCall(s.$, { tool, tool_use_id: 'u1', ...extra }, r.next).then(out => ({ out, calls: r.calls }))
}
const cmd = async (s, args, origin = { kind: 'composer' }) => (await onCommand(s.$, { command: 'isaya-ember', args, ...(origin === 'none' ? {} : { origin }) })).text

async function mainStep(s, usage = { input_tokens: 700, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' }) {
  const e = { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 3 }
  const next = async function* () {
    return { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  }
  const gen = onStep(s.$, e, next)
  let r
  do r = await gen.next()
  while (!r.done)
  await reserveIdle()
  await reserveSyncIdle()
  return r.value
}

// ---------------------------------------------------------------- the guard

test('deny texts: exact wording, HH:MM is the 5H reset in local time', () => {
  assert.equal(
    mainGuardText(RESET, 0),
    'iSaya Ember reserve: the 5H window is down to what keepwarm needs. Stop here, do not retry, tell the user. Work goes on after the 5H reset at 13:00: Ember will send "continue" then.',
  )
  assert.match(mainGuardText(RESET, 90), /reset at 14:30:/)
  assert.equal(
    SUBAGENT_GUARD_TEXT,
    'iSaya Ember reserve: the 5H window is down to what keepwarm needs. Stop here, do not retry: report what you have done and what is left to the session that started you.',
  )
})

test('guard active: exempt tools pass (next once); any other tool is denied with the main text, nothing beneath runs', async () => {
  const s = await activeSession(fakeStore(), fakeClock())
  for (const tool of EXEMPT_TOOLS) {
    const { out, calls } = await call(s, tool)
    assert.deepEqual(out, { result: 'ran' }, tool)
    assert.equal(calls.length, 1, tool)
  }
  assert.deepEqual(EXEMPT_TOOLS, ['mcp__isaya-ember__usage', 'ToolSearch', 'AskUserQuestion', 'SubagentHandback'])
  assert.equal(EXEMPT_TOOLS.includes('mcp__isaya-ember__keepwarm'), false) // a refused model must not lift the guard itself
  for (const tool of ['Bash', 'Read', 'mcp__other__thing', 'Agent', 'SendMessage']) {
    const { out, calls } = await call(s, tool, { command: 'ls' })
    assert.deepEqual(out, { deny: mainGuardText(RESET) }, tool)
    assert.equal(calls.length, 0, tool)
  }
})

test('guard active: a subagent call gets the subagent text', async () => {
  const s = await activeSession(fakeStore(), fakeClock())
  const { out, calls } = await call(s, 'Read', { agentId: 'sub-1', file_path: '/x' })
  assert.deepEqual(out, { deny: SUBAGENT_GUARD_TEXT })
  assert.equal(calls.length, 0)
})

test('guard inactive (above the reserve): next called once, its result returned', async () => {
  const store = fakeStore()
  const s = await activeSession(store, fakeClock())
  await writeWindows(s.$, [five(50)])
  const { out, calls } = await call(s, 'Bash', { command: 'ls' })
  assert.deepEqual(out, { result: 'ran' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, 'ls')
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
})

test('our own check throws: the call runs (next once), nothing stored', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  store.failGet = true
  const { out, calls } = await call(s, 'Bash')
  assert.deepEqual(out, { result: 'ran' })
  assert.equal(calls.length, 1)
  const spawn = recorder({ model: 'x' })
  assert.deepEqual(await onGuardSpawn(s.$, { tool_use_id: 'u', prompt: 'p', description: 'd', subagentType: 'Explore' }, spawn.next), { model: 'x' })
  assert.equal(spawn.calls.length, 1)
  assert.equal(clock.pending().length, 0)
})

test('agent.spawn: denied only while active; inside a subagent the subagent text', async () => {
  const s = await activeSession(fakeStore(), fakeClock())
  const ev = { tool_use_id: 'u', prompt: 'p', description: 'd', subagentType: 'Explore' }
  const a = recorder({ model: 'm' })
  assert.deepEqual(await onGuardSpawn(s.$, ev, a.next), { deny: mainGuardText(RESET) })
  assert.equal(a.calls.length, 0)
  assert.deepEqual(await onGuardSpawn(s.$, { ...ev, parentAgentId: 'sub-1' }, a.next), { deny: SUBAGENT_GUARD_TEXT })
  await writeWindows(s.$, [five(50)])
  assert.deepEqual(await onGuardSpawn(s.$, ev, a.next), { model: 'm' })
  assert.equal(a.calls.length, 1)
})

test('another session with keepwarm off is never refused, even when the window is down to the reserve', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  await activeSession(store, clock, 'sid-a')
  const b = session(store, clock, 'sid-b')
  await writeWindows(b.$, [five(97)])
  const { out, calls } = await call(b, 'Bash')
  assert.deepEqual(out, { result: 'ran' })
  assert.equal(calls.length, 1)
})

// ---------------------------------------------------------------- continue after the reset

test('denies store guard-stopped once and arm one timer at reset + 1 min', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await call(s, 'Bash')
  await call(s, 'Read')
  await call(s, 'Edit', { agentId: 'sub-1' })
  await onGuardSpawn(s.$, { tool_use_id: 'u', prompt: 'p', description: 'd', subagentType: 'Explore' }, async () => ({}))
  assert.equal(store.map.get(guardStopKey('sid-a')), RESET)
  assert.equal(store.sets.filter(k => k === guardStopKey('sid-a')).length, 1)
  assert.equal(continueTimers(clock).length, 1)
})

test('the timer after the reset: toast, one continue prompt (not asUser), key cleared', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await call(s, 'Bash')
  const [t] = continueTimers(clock)
  await clock.fire(t)
  assert.deepEqual(s.toasts, [CONTINUE_TOAST])
  assert.deepEqual(s.submits, [{ text: CONTINUE_PROMPT }])
  assert.equal(CONTINUE_TOAST, 'iSaya Ember: 5H reset, the reserve is lifted. Continuing.')
  assert.equal(CONTINUE_PROMPT, 'iSaya Ember: the 5H window has reset and the keepwarm reserve is lifted. Continue the work you were doing when the reserve stopped you.')
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
  assert.equal(clock.pending().filter(x => x.at === CONTINUE_AT).length, 0)
})

test('key cleared before the fire: no toast, no submit', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await call(s, 'Bash')
  const [t] = continueTimers(clock)
  await store.api.delete(guardStopKey('sid-a'))
  await clock.fire(t)
  assert.deepEqual(s.submits, [])
  assert.deepEqual(s.toasts, [])
})

test('/clear moved the process to another session: the old timer sends nothing and leaves the old key', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await call(s, 'Bash')
  const [t] = continueTimers(clock)
  s.sid = 'sid-new'
  await clock.fire(t)
  assert.deepEqual(s.submits, [])
  assert.equal(store.map.get(guardStopKey('sid-a')), RESET)
})

test('keepwarm stopping itself at the reset keeps the key: continue still goes out', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await armKeepwarm(s.$) // a run is going
  await call(s, 'Bash')
  clock.now = RESET + 1 // the switch record ran out: armKeepwarm stops with 'reset'
  await armKeepwarm(s.$)
  assert.equal(store.map.get(guardStopKey('sid-a')), RESET)
  const [t] = continueTimers(clock)
  await clock.fire(t)
  assert.deepEqual(s.submits, [{ text: CONTINUE_PROMPT }])
})

test('keepwarm switched off by the user: key cleared, timer cancelled, guard gone, reserve dropped', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await armKeepwarm(s.$)
  await call(s, 'Bash')
  assert.equal(continueTimers(clock).length, 1)
  assert.equal(await cmd(s, 'warm off'), 'Keepwarm off for this session.')
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
  assert.equal(continueTimers(clock).length, 0)
  assert.equal(store.map.has(reserveKey('sid-a')), false)
  const { out, calls } = await call(s, 'Bash')
  assert.deepEqual(out, { result: 'ran' })
  assert.equal(calls.length, 1)
})

test('session.start re-arms from the store; past the reset by < 2 h sends once at once; older only deletes', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = session(store, clock, 'sid-a')
  await store.api.set(guardStopKey('sid-a'), RESET)
  await store.api.set(guardStopKey('sid-other'), RESET)
  await onGuardStart(s.$)
  await onGuardStart(s.$) // twice: still one timer
  assert.equal(continueTimers(clock).length, 1)

  // Reloaded after the reset: arms for now, sends once.
  resetGuard()
  clock.now = RESET + 30 * MIN
  await onGuardStart(s.$)
  const due = clock.pending().filter(t => t.at === clock.now)
  assert.equal(due.length, 1)
  await clock.fire(due[0])
  assert.deepEqual(s.submits, [{ text: CONTINUE_PROMPT }])
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
  assert.equal(store.map.get(guardStopKey('sid-other')), RESET) // never another session's key

  // Too old: deleted without a prompt.
  await store.api.set(guardStopKey('sid-a'), RESET)
  clock.now = RESET + 3 * HOUR
  await onGuardStart(s.$)
  const old = clock.pending().filter(t => t.at === clock.now)
  await clock.fire(old[0])
  assert.equal(s.submits.length, 1)
  assert.equal(store.map.has(guardStopKey('sid-a')), false)

  // A bad value is dropped, no timer.
  await store.api.set(guardStopKey('sid-a'), 'soon')
  const before = clock.pending().length
  await onGuardStart(s.$)
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
  assert.equal(clock.pending().length, before)
})

// ---------------------------------------------------------------- reserve sync points

test('sync: arm writes the reserve, a main step re-writes it, a ping re-writes it, disarm drops it', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock)
  assert.match(await cmd(s, 'warm'), /^Keepwarm on/)
  const entry = store.map.get(reserveKey('sid-a'))
  assert.equal(entry.percent, 5)
  assert.equal(entry.until, RESET)

  await store.api.delete(reserveKey('sid-a'))
  await mainStep(s)
  assert.equal(store.map.get(reserveKey('sid-a')).percent, 5)

  // The ping: the keepwarm timer 50 minutes after the last request.
  await store.api.delete(reserveKey('sid-a'))
  const ping = clock.pending().filter(t => t.at !== CONTINUE_AT).sort((a, b) => a.at - b.at)[0]
  await clock.fire(ping)
  const after = store.map.get(reserveKey('sid-a'))
  assert.ok(after, 'reserve written after the ping')
  assert.equal(after.at, ping.at)

  await cmd(s, 'warm off')
  assert.equal(store.map.has(reserveKey('sid-a')), false)
})

test('sync: keepwarm off in this session → no entry after a step', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await withFacts(store, clock)
  await mainStep(s)
  assert.equal(store.map.has(reserveKey('sid-a')), false)
})

// ---------------------------------------------------------------- /isaya-ember reserve

test('/isaya-ember reserve off: no reserve, no guard, guard-stopped cleared; on brings the reserve back', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const s = await activeSession(store, clock)
  await armKeepwarm(s.$)
  await call(s, 'Bash')
  assert.equal(continueTimers(clock).length, 1)

  assert.equal(await cmd(s, 'reserve'), 'reserve is on for this session.')
  assert.equal(await cmd(s, 'reserve off'), 'reserve off for this session: no reserve, no guard here.')
  assert.equal(store.map.get(reserveOffKey('sid-a')), true)
  assert.equal(store.map.has(reserveKey('sid-a')), false)
  assert.equal(store.map.has(guardStopKey('sid-a')), false)
  assert.equal(continueTimers(clock).length, 0)
  assert.equal(await cmd(s, 'reserve'), 'reserve is off for this session.')
  const { out, calls } = await call(s, 'Bash')
  assert.deepEqual(out, { result: 'ran' })
  assert.equal(calls.length, 1)

  // A late step sync does not bring the entry back while reserve is off.
  await mainStep(s)
  assert.equal(store.map.has(reserveKey('sid-a')), false)

  assert.equal(await cmd(s, '  RESERVE   ON '), 'reserve on for this session.')
  assert.equal(store.map.has(reserveOffKey('sid-a')), false)
  assert.equal(store.map.get(reserveKey('sid-a')).percent, 5)
})

test('/isaya-ember reserve: bad value → usage hint; on/off only when typed by the person', async () => {
  const store = fakeStore()
  const s = session(store, fakeClock(), 'sid-a')
  assert.equal(await cmd(s, 'reserve maybe'), RESERVE_USAGE)
  assert.equal(RESERVE_USAGE, 'Usage: /isaya-ember reserve on | reserve off')
  assert.equal(await cmd(s, 'reserve off', { kind: 'plugin', name: 'x' }), NOT_TYPED_TEXT)
  assert.equal(await cmd(s, 'reserve off', 'none'), NOT_TYPED_TEXT)
  assert.equal(store.map.has(reserveOffKey('sid-a')), false)
  await store.api.set(reserveOffKey('sid-a'), true)
  assert.equal(await cmd(s, 'reserve on', { kind: 'sdk' }), NOT_TYPED_TEXT)
  assert.equal(store.map.get(reserveOffKey('sid-a')), true)
  assert.equal(await cmd(s, 'reserve', { kind: 'plugin', name: 'x' }), 'reserve is off for this session.') // reading is free for anyone
})

// ---------------------------------------------------------------- the report

test('usage tool and status: the reserve fields (null-safe without an entry)', async () => {
  const store = fakeStore()
  const clock = fakeClock()
  const none = session(store, clock, 'sid-n')
  const r0 = JSON.parse((await onUsageCall(none.$, { tool: USAGE_TOOL, tool_use_id: 'u' })).result)
  assert.deepEqual(r0.reserve, { tokens: 0, percent: 0, measured: false, guardActive: false, totalPercentAllSessions: 0, switch: 'on' })

  const s = await activeSession(store, clock)
  await store.api.set(switchKey('sid-b'), { armedUntil: RESET })
  await store.api.set(reserveKey('sid-b'), { ...ENTRY, percent: 4 })
  const r = JSON.parse((await onUsageCall(s.$, { tool: USAGE_TOOL, tool_use_id: 'u' })).result)
  assert.deepEqual(r.reserve, { tokens: 0, percent: 5, measured: false, guardActive: true, totalPercentAllSessions: 9, switch: 'on' })

  // status: the keepwarm-on session shows the reserve line with the guard.
  await setSwitch(s.$, 'on')
  await armKeepwarm(s.$)
  await store.api.set(reserveKey('sid-a'), ENTRY)
  const lines = (await cmd(s, 'status')).split('\n')
  assert.equal(lines.length, 6)
  assert.match(lines[4], /^5% reserve · learning · all sessions 9% · guard on: tool calls refused until \d\d:\d\d$/)

  await cmd(s, 'reserve off')
  const off = JSON.parse((await onUsageCall(s.$, { tool: USAGE_TOOL, tool_use_id: 'u' })).result)
  assert.equal(off.reserve.switch, 'off')
  assert.equal(off.reserve.guardActive, false)
  assert.equal(off.reserve.percent, 0)
  assert.match(await cmd(s, 'status'), /\nReserve off for this session \(no guard\)\n/)

  // A session with keepwarm off and reserve on: no reserve line (the old 5 lines).
  assert.equal((await cmd(none, 'status')).split('\n').length, 5)
})
