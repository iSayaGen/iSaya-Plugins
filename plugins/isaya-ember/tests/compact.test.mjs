// Node tests of hooks/compact.ts: the cache facts after a compaction of the
// main conversation, the band's cold estimate from them, and keepwarm staying
// quiet until the next real reply. Fake engine; never a real model request.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { checkCompacted, COMPACT_CHECK_AFTER_MS, compactedFacts, onCompact } from '../hooks/compact.ts'
import { armKeepwarm, keepwarmBand, keepwarmIdle, onStep, resetKeepwarm } from '../hooks/keepwarm.ts'
import { readCache, readCacheAny, setSwitch, writeCache, writeWindows } from '../hooks/state.ts'
import { bandModel } from '../hooks/view.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const RESET = NOW + 4 * HOUR
const SID = 'sid-a'
const FIVE = { kind: 'five_hour', percentUsed: 20, resetsAt: new Date(RESET).toISOString() }

beforeEach(() => resetKeepwarm())

/** The screenshot's case: a 451.5k prefix before the compaction. */
const before = (over = {}) => ({
  sid: SID,
  lastRequestAt: NOW - 50 * MIN,
  inputTokens: 500,
  cacheReadTokens: 450_000,
  cacheWriteTokens: 1_000,
  model: 'claude-opus-5-5',
  contextWindow: 1_000_000,
  ...over,
})

function engine({ contextTokens = 451_500, breakdownTotal = 88_500 } = {}) {
  const state = new Map()
  const store = new Map()
  const timers = []
  const s = { state, store, timers, forkCalls: [], now: NOW, contextTokens, breakdownTotal, usageCalls: [] }
  s.$ = {
    plugin: { root: '/plugin' },
    fs: { read: async () => { throw new Error('missing') } },
    clock: {
      now: async () => s.now,
      after: (ms, fn) => { const t = { at: s.now + ms, fn, cancelled: false }; timers.push(t); return { cancel: () => void (t.cancelled = true) } },
    },
    store: {
      get: async k => store.get(k),
      set: async (k, v) => void store.set(k, JSON.parse(JSON.stringify(v))),
      delete: async k => void store.delete(k),
      keys: async () => [...store.keys()],
    },
    state: {
      get: async ref => ({ value: state.get(ref.key), version: 0 }),
      set: async (ref, v) => { state.set(ref.key, JSON.parse(JSON.stringify(v))); return { isSet: true, version: 1 } },
    },
    session: {
      id: async () => SID,
      usage: async (args = {}) => {
        s.usageCalls.push(args)
        const context = { window: 1_000_000 }
        if (typeof s.contextTokens === 'number') context.tokens = s.contextTokens
        if (args.breakdown) context.breakdown = { totalTokens: s.breakdownTotal, categories: [] }
        return { startedAt: 0, context, rateLimits: [FIVE] }
      },
    },
    model: {
      fork: async () => {
        s.forkCalls.push(s.now)
        return { isAnswered: true, text: 'ok', usage: { input_tokens: 30, output_tokens: 2, cache_read_input_tokens: 450_000, cache_creation_input_tokens: 40 } }
      },
    },
  }
  s.pending = () => timers.filter(t => !t.cancelled)
  return s
}

const compactResult = (over = {}) => ({ messages: [], tokensBefore: 450_000, tokensAfter: 40_000, ...over })
const runCompact = (s, e = {}, result = compactResult()) => onCompact(s.$, { trigger: 'manual', messages: [], ...e }, async () => result)

// ------------------------------------------------------------ pure rule

test('compactedFacts: the untouched part (old prefix − tokensBefore) plus tokensAfter, cold-ready', () => {
  const f = compactedFacts(before(), SID, NOW, { tokensBefore: 450_000, tokensAfter: 40_000 })
  assert.equal(f.cacheWriteTokens, 1_500 + 40_000) // 451.5k − 450k = 1.5k left alone
  assert.equal(f.cacheReadTokens, 0)
  assert.equal(f.inputTokens, 0)
  assert.equal(f.compacted, true)
  assert.equal(f.lastRequestAt, NOW - 50 * MIN) // idle still counts from the last reply
  assert.equal(f.model, 'claude-opus-5-5')
  // Counts of the whole context: nothing is added.
  assert.equal(compactedFacts(before(), SID, NOW, { tokensBefore: 451_500, tokensAfter: 88_500 }).cacheWriteTokens, 88_500)
  // Only tokensAfter, or only a measurement.
  assert.equal(compactedFacts(before(), SID, NOW, { tokensAfter: 88_000 }).cacheWriteTokens, 88_000)
  assert.equal(compactedFacts(undefined, SID, NOW, { measured: 88_500 }).lastRequestAt, NOW)
  assert.equal(compactedFacts(before(), SID, NOW, {}), undefined)
})

test('band: compacted facts are cold at once, with the new size and its smaller estimate', () => {
  const f = compactedFacts(before({ lastRequestAt: NOW - 5 * MIN }), SID, NOW, { tokensBefore: 451_500, tokensAfter: 88_500 })
  const m = bandModel({ sid: SID, windows: [FIVE], cache: f, model: 'claude-opus-5-5', utcOffsetMin: 0 }, NOW)
  assert.equal(m.cache.state, 'cold') // only 5 min idle, but the new conversation was never sent
  assert.equal(m.cache.tokensText, '88.5k')
  const old = bandModel({ sid: SID, windows: [FIVE], cache: before({ lastRequestAt: NOW - 61 * MIN }), model: 'claude-opus-5-5', utcOffsetMin: 0 }, NOW)
  assert.ok(m.cache.nextSendUsd > 0 && m.cache.nextSendUsd < old.cache.nextSendUsd / 4)
  assert.ok(m.costs.rows.length > 0 && m.costs.mode === 'cold')
})

// ------------------------------------------------------------ the hook

test('session.compact writes compacted facts ($.state and the store) after next', async () => {
  const s = engine()
  await writeCache(s.$, before())
  const r = await runCompact(s)
  assert.equal(r.tokensAfter, 40_000) // the result passes through untouched
  const f = await readCacheAny(s.$, SID)
  assert.equal(f.compacted, true)
  assert.equal(f.cacheWriteTokens, 41_500)
  assert.equal(s.store.get(`cache:${SID}`).compacted, true)
  assert.equal(await readCache(s.$, SID), undefined) // keepwarm sees "no request yet"
})

test('session.compact leaves facts alone for a subagent, a precompute, a skip, or no sizes', async () => {
  for (const [e, result] of [
    [{ agentId: 'agent-1' }, compactResult()],
    [{ trigger: 'precompute' }, compactResult()],
    [{}, { skip: 'blocked' }],
    [{}, { messages: [] }],
  ]) {
    const s = engine()
    await writeCache(s.$, before())
    await runCompact(s, e, result)
    assert.equal((await readCacheAny(s.$, SID)).compacted, undefined, JSON.stringify(e))
  }
})

test('session.compact never throws after next (a replay would summarize twice)', async () => {
  const s = engine()
  s.$.state.get = async () => { throw new Error('boom') }
  const result = compactResult()
  assert.equal(await runCompact(s, {}, result), result)
})

// ------------------------------------------------------------ keepwarm

async function armedSession() {
  const s = engine()
  await writeWindows(s.$, [FIVE])
  await writeCache(s.$, before({ lastRequestAt: NOW - 10 * MIN }))
  assert.equal((await setSwitch(s.$, 'on')).ok, true)
  await armKeepwarm(s.$)
  assert.equal(s.pending().length, 1) // the next ping is planned
  return s
}

test('keepwarm: after a compaction no ping fires and the band plans none, until the next real reply', async () => {
  const s = await armedSession()
  const timer = s.pending()[0]
  await runCompact(s)
  assert.equal(s.pending().length, 0) // armKeepwarm cancelled it
  s.now = timer.at
  timer.fn() // a timer that fires anyway sends nothing
  await keepwarmIdle()
  assert.equal(s.forkCalls.length, 0)
  assert.equal((await readCacheAny(s.$, SID)).compacted, true)
  const band = await keepwarmBand(s.$, SID, s.now)
  assert.equal(band.pingsPlanned, undefined)
  assert.equal(band.warmUntil, undefined)

  // The next real reply writes normal facts and plans a ping again.
  const usage = { input_tokens: 50, output_tokens: 2, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 58_000, model: 'claude-opus-5-5' }
  const gen = onStep(s.$, { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 3 }, async function* () {
    return { turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  let r
  do r = await gen.next()
  while (!r.done)
  assert.equal((await readCacheAny(s.$, SID)).compacted, undefined)
  assert.equal(s.pending().length, 1)
})

test('keepwarm: a ping out during the compaction does not overwrite the compacted facts', async () => {
  const s = await armedSession()
  const timer = s.pending()[0]
  let release
  s.$.model.fork = async () => {
    s.forkCalls.push(s.now)
    await new Promise(res => (release = res))
    return { isAnswered: true, text: 'ok', usage: { input_tokens: 30, output_tokens: 2, cache_read_input_tokens: 450_000, cache_creation_input_tokens: 40 } }
  }
  s.now = timer.at
  timer.fn()
  while (!release) await new Promise(res => setImmediate(res))
  await runCompact(s)
  release()
  await keepwarmIdle()
  assert.equal(s.forkCalls.length, 1)
  assert.equal((await readCacheAny(s.$, SID)).compacted, true)
})

// ------------------------------------------------------------ the tick's check

test('tick check: no context reading + this process\'s facts → measured once, compacted', async () => {
  const s = engine({ contextTokens: null, breakdownTotal: 88_500 })
  await writeCache(s.$, before())
  assert.equal(await checkCompacted(s.$), true)
  const f = await readCacheAny(s.$, SID)
  assert.equal(f.compacted, true)
  assert.equal(f.cacheWriteTokens, 88_500)
  assert.equal(s.usageCalls.filter(a => a.breakdown).length, 1)
  assert.equal(await checkCompacted(s.$), false) // already compacted: no second measurement
  assert.equal(s.usageCalls.filter(a => a.breakdown).length, 1)
})

test('tick check: does nothing with a context reading, right after a reply, or without $.state facts', async () => {
  const withReading = engine({ contextTokens: 451_500 })
  await writeCache(withReading.$, before())
  assert.equal(await checkCompacted(withReading.$), false)

  const fresh = engine({ contextTokens: null })
  await writeCache(fresh.$, before({ lastRequestAt: NOW - COMPACT_CHECK_AFTER_MS + 1 }))
  assert.equal(await checkCompacted(fresh.$), false)

  const restarted = engine({ contextTokens: null }) // a new process: only the store's copy
  restarted.store.set(`cache:${SID}`, before())
  assert.equal(await checkCompacted(restarted.$), false)
  assert.equal(restarted.usageCalls.length, 0)
})
