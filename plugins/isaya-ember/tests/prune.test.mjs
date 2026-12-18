// Node tests of prune: old sessions' store keys go, the eff sum stays the
// same, the own session and fresh ones are untouched, once a day at most.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EFF_ARCHIVE_KEY, IDLE_MS, PRUNE_AT_KEY, PRUNE_EVERY_MS, PRUNE_SEEN_KEY, pruneStore } from '../hooks/prune.ts'
import { readEffSum } from '../hooks/reserve.ts'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const HOUR = 3_600_000
const OLD = NOW - IDLE_MS - HOUR
const FRESH = NOW - HOUR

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

function session(store, sid, now = NOW) {
  const s = { now }
  s.$ = { clock: { now: async () => s.now }, store: store.api, session: { id: async () => sid } }
  return s
}

/** One session's keys, its cache facts at `at`. */
const keysOf = (sid, at, eff = 1000) => ({
  [`eff:${sid}`]: eff,
  [`cache:${sid}`]: { sid, lastRequestAt: at, cacheReadTokens: 1, cacheWriteTokens: 0 },
  [`reserve-off:${sid}`]: true,
})

test('prune: an old session\'s keys go, its eff total moves to the archive; fresh, own and shared keys stay', async () => {
  const store = fakeStore({
    ...keysOf('old', OLD, 1000),
    'switch:old': { armedUntil: OLD },
    'guard-stopped:old': OLD,
    'reserve:old': { percent: 5, tokens: 0, measured: false, until: OLD, at: OLD - HOUR },
    ...keysOf('fresh', FRESH, 300),
    ...keysOf('own', OLD, 50),
    [EFF_ARCHIVE_KEY]: 7,
    default: 'off',
    'rate:samples': [],
  })
  const s = session(store, 'own')
  const sumBefore = await readEffSum(s.$)
  const r = await pruneStore(s.$)
  assert.deepEqual(r, { ran: true, removed: ['old'] })
  assert.equal([...store.map.keys()].some(k => k.endsWith(':old')), false)
  assert.equal(store.map.get(EFF_ARCHIVE_KEY), 1007)
  assert.equal(await readEffSum(s.$), sumBefore) // the learned rate's baseline does not jump
  for (const k of ['eff:fresh', 'cache:fresh', 'reserve-off:fresh', 'eff:own', 'cache:own', 'reserve-off:own', 'default', 'rate:samples']) assert.ok(store.map.has(k), k)
  assert.equal(store.map.get(PRUNE_AT_KEY), NOW)
})

test('prune: a switch still on is never old, even with old cache facts', async () => {
  const store = fakeStore({ ...keysOf('long', OLD), 'switch:long': { armedUntil: NOW + HOUR, mode: '12h' } })
  assert.deepEqual((await pruneStore(session(store, 'own').$)).removed, [])
  assert.ok(store.map.has('switch:long'))
})

test('prune: at most once per PRUNE_EVERY_MS; a clock that went back runs again', async () => {
  const store = fakeStore({ ...keysOf('old', OLD), [PRUNE_AT_KEY]: NOW - PRUNE_EVERY_MS + HOUR })
  assert.deepEqual(await pruneStore(session(store, 'own').$), { ran: false, removed: [] })
  assert.ok(store.map.has('eff:old'))
  assert.equal((await pruneStore(session(store, 'own', NOW + HOUR).$)).ran, true)
  assert.equal(store.map.has('eff:old'), false)
  store.map.set(PRUNE_AT_KEY, NOW + 10 * HOUR)
  assert.equal((await pruneStore(session(store, 'own').$)).ran, true)
})

test('prune: a session with no timestamp is noted first, removed IDLE_MS later', async () => {
  const store = fakeStore({ 'eff:quiet': 40, 'reserve-off:quiet': true })
  const first = await pruneStore(session(store, 'own').$)
  assert.deepEqual(first.removed, [])
  assert.deepEqual(store.map.get(PRUNE_SEEN_KEY), { quiet: NOW })
  const later = NOW + IDLE_MS + HOUR
  const second = await pruneStore(session(store, 'own', later).$)
  assert.deepEqual(second.removed, ['quiet'])
  assert.equal(store.map.has('eff:quiet'), false)
  assert.equal(store.map.has('reserve-off:quiet'), false)
  assert.equal(store.map.get(EFF_ARCHIVE_KEY), 40)
  assert.equal(store.map.has(PRUNE_SEEN_KEY), false) // nothing left to watch
})

test('prune: a failing store never throws', async () => {
  const $ = { clock: { now: async () => NOW }, store: { get: async () => { throw new Error('x') } }, session: { id: async () => 'own' } }
  assert.deepEqual(await pruneStore($), { ran: false, removed: [] })
})
