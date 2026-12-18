// Node tests of agents.ts: helper rows from agent.spawn, turn.step and
// turn.complete, the reconcile with $.agent.list(), on the fake engine.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { MISSING_MS, endStateOf, spawnRows, onAgentSpawn, onTurnComplete, onTurnStep, reconcileHelpers, reconcileRows } from '../hooks/agents.ts'
import { requestCost } from '../hooks/cost.ts'
import { onProgressCall, onStepCall, PROGRESS_TOOL, STEP_TOOL } from '../hooks/tools.ts'
import { TICK_MS, armClocks, stopClocks } from '../hooks/clocks.ts'
import { register } from '../hooks/register.ts'
import { NOW, fakeEngine, flush } from './fake-engine.mjs'

const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state' }, { title: 'Draw the bar' }] }

beforeEach(() => stopClocks())

async function withBuild(opts) {
  const f = fakeEngine(opts)
  await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u', ...PLAN })
  await flush()
  return f
}

const spawn = (f, e, result = { model: 'claude-opus-5-5', agentId: 'a1' }) => {
  let passed
  const r = onAgentSpawn(f.$, { prompt: 'p', subagentType: 'general-purpose', ...e }, async ev => {
    passed = ev
    return result
  })
  return r.then(value => ({ value, passed }))
}

const usage = (o = {}) => ({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10, model: 'claude-sonnet-5-5', ...o })
const stepResult = u => ({ turnId: 't', index: 0, answer: '', toolUses: [], stopReason: 'end_turn', usage: u })

async function runStep(f, e, result) {
  const chunks = []
  const gen = onTurnStep(f.$, { turnId: 't', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...e }, async function* () {
    yield { kind: 'text', text: 'a' }
    yield { kind: 'text', text: 'b' }
    return result
  })
  let r
  while (!(r = await gen.next()).done) chunks.push(r.value)
  return { chunks, value: r.value }
}

const complete = (f, e, result = { text: 'ok' }) =>
  onTurnComplete(f.$, { answer: 'x', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', ...e }, async () => result)

const helpers = f => f.read('helpers') ?? []
const row = (f, id = 'a1') => helpers(f).find(h => h.agentId === id)

// ---------------------------------------------------------------- agent.spawn

test('spawn: a matching description (normalised) gets its task, round 1, model and start', async () => {
  const f = await withBuild()
  const { value, passed } = await spawn(f, { description: '  build STATE. ' })
  assert.deepEqual(value, { model: 'claude-opus-5-5', agentId: 'a1' })
  assert.equal(passed.description, '  build STATE. ') // passed on unchanged
  assert.deepEqual(row(f), { agentId: 'a1', description: 'build STATE.', taskIndex: 0, round: 1, state: 'running', model: 'claude-opus-5-5', startedAt: NOW })
})

test('spawn: an unmatched description has no taskIndex; the same description twice is round 2', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Something else' })
  assert.equal('taskIndex' in row(f), false)
  await spawn(f, { description: 'Draw the bar' }, { model: 'm', agentId: 'a2' })
  await spawn(f, { description: 'draw the bar' }, { model: 'm', agentId: 'a3' })
  assert.equal(row(f, 'a2').round, 1)
  assert.equal(row(f, 'a3').round, 2)
  assert.equal(row(f, 'a3').taskIndex, 1)
})

test('spawn: a step before the spawn is ignored; steps after it land on the one row', async () => {
  const f = await withBuild()
  const early = await onStepCall(f.$, { tool: STEP_TOOL, tool_use_id: 's', done: 1, total: 4, agentId: 'a1' })
  assert.deepEqual(early, { result: 'ignored: not a helper of this build' })
  assert.deepEqual(helpers(f), [])
  await spawn(f, { description: 'Build state' })
  await onStepCall(f.$, { tool: STEP_TOOL, tool_use_id: 's', done: 2, total: 4, agentId: 'a1' })
  assert.equal(helpers(f).length, 1)
  assert.deepEqual(row(f).steps, { done: 2, total: 4 })
  assert.equal(row(f).taskIndex, 0)
})

test('spawnRows: a row already there (same agentId) merges: one row, steps kept, earlier start kept', () => {
  const build = { key: 'b', title: 'T', total: 1, tasks: [{ title: 'Build state' }], phase: 'plan', accepted: 0, finished: false, startedAt: NOW, hidden: false, autoOpened: false, panelClosedByPerson: false }
  const rows = [{ agentId: 'a1', description: '', round: 1, state: 'running', startedAt: NOW - 5000, steps: { done: 1, total: 4 } }]
  const out = spawnRows(rows, build, { agentId: 'a1', description: 'Build state', model: 'm', isResume: false, now: NOW })
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], { agentId: 'a1', description: 'Build state', round: 1, state: 'running', startedAt: NOW - 5000, steps: { done: 1, total: 4 }, taskIndex: 0, model: 'm' })
})

test('spawn: denied, no agent id, nested, no build or a finished build records nothing', async () => {
  const f = await withBuild()
  const denied = await spawn(f, { description: 'Build state' }, { deny: 'no' })
  assert.deepEqual(denied.value, { deny: 'no' })
  await spawn(f, { description: 'Build state' }, { model: 'm' })
  await spawn(f, { description: 'Build state', parentAgentId: 'a0' }, { model: 'm', agentId: 'n1' })
  assert.deepEqual(helpers(f), [])

  const empty = fakeEngine()
  await spawn(empty, { description: 'Build state' })
  assert.deepEqual(helpers(empty), [])

  await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u', finished: true })
  await spawn(f, { description: 'Build state' })
  assert.deepEqual(helpers(f), [])
})

test('spawn: a resumed helper keeps its row and round and runs again (endedAt gone)', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Build state' })
  await complete(f, { agentId: 'a1' })
  await spawn(f, { description: 'Build state' }, { model: 'm', agentId: 'a2' }) // round 2
  await spawn(f, { description: 'Build state', resume: { agentId: 'a1' } })
  const r = row(f)
  assert.equal(r.state, 'running')
  assert.equal(r.round, 1)
  assert.equal('endedAt' in r, false)
  assert.equal(helpers(f).length, 2)
})

// ---------------------------------------------------------------- turn.step

test('turn.step: chunks pass untouched; model, effort, context size and cost land on the row', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Build state' })
  const res = stepResult(usage())
  const { chunks, value } = await runStep(f, { agentId: 'a1', effort: 'high' }, res)
  assert.deepEqual(chunks, [{ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }])
  assert.equal(value, res)
  const r = row(f)
  assert.equal(r.model, 'claude-sonnet-5-5')
  assert.equal(r.effort, 'high')
  assert.equal(r.contextTokens, 100 + 1000 + 10)
  assert.equal(r.costUsd, requestCost(usage(), 'claude-sonnet-5-5'))

  await runStep(f, { agentId: 'a1', effort: 3 }, stepResult(usage({ input_tokens: 5, model: '' })))
  const r2 = row(f)
  assert.equal(r2.contextTokens, 5 + 1000 + 10) // latest request, not a sum
  assert.equal(r2.model, 'claude-opus-5-5') // usage.model empty: the requested model
  assert.equal(r2.effort, 'high') // a numeric effort is not shown
  assert.ok(Math.abs(r2.costUsd - (requestCost(usage(), 'claude-sonnet-5-5') + requestCost(usage({ input_tokens: 5 }), 'claude-opus-5-5'))) < 1e-12)
})

test('turn.step: main loop, null usage and unknown ids write nothing', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Build state' })
  const writes = f.stateWrites
  const main = await runStep(f, {}, stepResult(usage()))
  assert.equal(main.chunks.length, 2)
  await runStep(f, { agentId: 'a1' }, stepResult(null))
  await runStep(f, { agentId: 'fork-x' }, stepResult(usage()))
  assert.equal(f.stateWrites, writes)
  assert.equal(helpers(f).length, 1)
})

// ---------------------------------------------------------------- turn.complete

test('turn.complete: answer, aborted, error and refusal end the row; the engine result is returned', async () => {
  assert.equal(endStateOf('answer'), 'finished')
  assert.equal(endStateOf('aborted'), 'stopped')
  assert.equal(endStateOf('error'), 'failed')
  assert.equal(endStateOf('refusal'), 'failed')
  const f = await withBuild()
  const cases = [['a1', 'answer', 'finished'], ['a2', 'aborted', 'stopped'], ['a3', 'error', 'failed'], ['a4', 'refusal', 'failed']]
  for (const [id] of cases) await spawn(f, { description: id }, { model: 'm', agentId: id })
  f.now = NOW + 90_000
  for (const [id, reason, state] of cases) {
    const result = { text: id }
    assert.equal(await complete(f, { agentId: id, reason, ...(reason === 'refusal' ? { refusal: { category: null, explanation: null } } : {}) }, result), result)
    assert.equal(row(f, id).state, state)
    assert.equal(row(f, id).endedAt, NOW + 90_000)
  }
})

test('turn.complete: main loop and unknown ids change nothing; usage prices a row no step was seen for', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Build state' })
  const writes = f.stateWrites
  await complete(f, {})
  await complete(f, { agentId: 'fork-x' })
  assert.equal(f.stateWrites, writes)
  assert.equal(row(f).state, 'running')
  const u = usage({ model: 'claude-haiku-4-5' })
  await complete(f, { agentId: 'a1', usage: u })
  assert.equal(row(f).costUsd, requestCost(u, 'claude-haiku-4-5'))
  assert.equal(row(f).model, 'claude-opus-5-5') // the spawn's model stays
})

// ---------------------------------------------------------------- reconcile

test('reconcileRows: listed ends, a row missing past the grace is stopped, other statuses left alone', () => {
  const r = (agentId, startedAt = NOW) => ({ agentId, description: '', round: 1, state: 'running', startedAt })
  const rows = [r('k'), r('c'), r('f'), r('idle'), r('gone', NOW - MISSING_MS), r('new', NOW - 1000), { ...r('done'), state: 'finished', endedAt: NOW }]
  const list = [{ id: 'k', status: 'killed' }, { id: 'c', status: 'completed' }, { id: 'f', status: 'failed' }, { id: 'idle', status: 'idle' }]
  const out = reconcileRows(rows, list, NOW)
  assert.deepEqual(out.map(h => h.state), ['stopped', 'finished', 'failed', 'running', 'stopped', 'running', 'finished']) // gone: how it ended is unknown, never green
  assert.equal(out[0].endedAt, NOW)
  assert.equal(out[6], rows[6])
  const quiet = [r('idle')]
  assert.equal(reconcileRows(quiet, list, NOW), quiet) // nothing changed: the same array
})

test('reconcile on the tick fixes a missed end; nothing running = no list call', async () => {
  const f = await withBuild({ agents: [{ id: 'a1', status: 'running' }] })
  await spawn(f, { description: 'Build state' })
  await armClocks(f.$)
  const tick = f.live('every')[0]
  assert.equal(tick.ms, TICK_MS)
  tick.fn()
  await flush()
  assert.equal(row(f).state, 'running')
  f.agents = [{ id: 'a1', status: 'killed' }]
  f.now = NOW + TICK_MS
  tick.fn()
  await flush()
  await flush()
  assert.equal(row(f).state, 'stopped')
  const lists = f.agentLists
  await reconcileHelpers(f.$)
  assert.equal(f.agentLists, lists)
})

test('session.start reconciles too (ends missed during a reload); a $ without agent.list does not throw', async () => {
  const hooks = []
  register((event, ...rest) => (hooks.push({ event, handler: rest[rest.length - 1] }), { catch: () => {} }), {})
  const start = hooks.find(h => h.event === 'session.start').handler
  const f = await withBuild({ agents: [{ id: 'a1', status: 'completed' }] })
  await spawn(f, { description: 'Build state' })
  assert.equal(await start(f.$, {}, async () => 'ok'), 'ok')
  assert.equal(row(f).state, 'finished')
  delete f.$.agent
  await spawn(f, { description: 'Draw the bar' }, { model: 'm', agentId: 'a2' })
  await reconcileHelpers(f.$) // throws inside, caught
  assert.equal(row(f, 'a2').state, 'running')
  stopClocks()
})

// ---------------------------------------------------------------- failures and builds

test('an error inside our code still returns the engine result', async () => {
  const f = await withBuild()
  f.$.state.get = async () => {
    throw new Error('boom')
  }
  const s = await spawn(f, { description: 'Build state' })
  assert.deepEqual(s.value, { model: 'claude-opus-5-5', agentId: 'a1' })
  const res = stepResult(usage())
  const st = await runStep(f, { agentId: 'a1' }, res)
  assert.equal(st.value, res)
  assert.equal(st.chunks.length, 2)
  const done = { text: 'ok' }
  assert.equal(await complete(f, { agentId: 'a1' }, done), done)
})

test('a new build clears the old helpers', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'Build state' })
  await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u', finished: true })
  assert.equal(helpers(f).length, 1)
  await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u', title: 'Next', tasks: ['One'] })
  await flush()
  assert.deepEqual(helpers(f), [])
})

test('a new request from an ended helper brings its row back to running', async () => {
  const { stepRows } = await import('../hooks/agents.ts')
  const rows = [{ agentId: 'a1', description: 'T', round: 1, state: 'finished', startedAt: 1, endedAt: 5 }]
  const out = stepRows(rows, 'a1', { costUsd: 0.01, contextTokens: 1000 })
  assert.equal(out[0].state, 'running')
  assert.equal(out[0].endedAt, undefined)
})

test('turn.complete: a helper still listed as running or waiting (background wait) stays running; completed ends it', async () => {
  const f = await withBuild()
  await spawn(f, { description: 'w1' }, { model: 'm', agentId: 'w1' })
  await spawn(f, { description: 'w2' }, { model: 'm', agentId: 'w2' })
  f.agents = [{ id: 'w1', status: 'waiting' }, { id: 'w2', status: 'completed' }]
  await complete(f, { agentId: 'w1', reason: 'answer' })
  await complete(f, { agentId: 'w2', reason: 'answer' })
  assert.equal(row(f, 'w1').state, 'running')
  assert.equal(row(f, 'w2').state, 'finished')
  f.agents = [{ id: 'w1', status: 'running' }]
  await complete(f, { agentId: 'w1', reason: 'aborted' }) // a stop always ends it
  assert.equal(row(f, 'w1').state, 'stopped')
})
