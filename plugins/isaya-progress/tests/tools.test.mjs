// Node tests of the progress and step tools, the panel rules, the bar's close
// mark, /isaya-progress and the clocks, on a fake engine (tests/fake-engine.mjs).
// No timer fires unless a test fires it.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  BUSY,
  NOTHING_TO_REPORT,
  PROGRESS_FROM_HELPER,
  PROGRESS_TOOL,
  STEP_FROM_MAIN,
  STEP_TOOL,
  onProgressCall,
  onStepCall,
  registerTools,
} from '../hooks/tools.ts'
import { HELP_TEXT, TEXT, onCommand } from '../hooks/command.ts'
import { PANEL_ID, hideBuild, onUiClose } from '../hooks/visibility.ts'
import { TICK_MS, armClocks, isTicking, stopClocks } from '../hooks/clocks.ts'
import { DONE_MS } from '../hooks/state.ts'
import { onAgentSpawn } from '../hooks/agents.ts'
import { NOW, fakeEngine, flush } from './fake-engine.mjs'

const MIN = 60_000
const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'careful' }, { title: 'Draw the bar' }, { title: 'Draw the panel' }] }

beforeEach(() => stopClocks())

const progress = async (f, args, agentId) => {
  const r = await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u1', ...args, ...(agentId ? { agentId } : {}) })
  await flush()
  return r
}
// Only agent.spawn creates helper rows: a test that needs a row spawns it first (a build must run).
const spawned = (f, agentId, description = 'Build state') =>
  onAgentSpawn(f.$, { prompt: 'p', subagentType: 'general-purpose', description }, async () => ({ model: 'claude-opus-5-5', agentId }))
const step = (f, args, agentId) => onStepCall(f.$, { tool: STEP_TOOL, tool_use_id: 'u2', ...args, ...(agentId ? { agentId } : {}) })
const cmd = async (f, args) => (await onCommand(f.$, { command: 'isaya-progress', args, origin: { kind: 'composer' } })).text
const close = (f, kind, id = PANEL_ID) => {
  let passed = false
  return onUiClose(f.$, { id, origin: { kind } }, async () => void (passed = true)).then(() => passed)
}

// ---------------------------------------------------------------- registration

test('progress registers deferred (no isDeferred); step is listed up front (isDeferred: false); their schemas', async () => {
  const f = fakeEngine()
  await registerTools(f.$)
  assert.deepEqual(f.tools.map(t => t.name), ['progress', 'step'])
  assert.equal('isDeferred' in f.tools[0], false)
  assert.equal(f.tools[1].isDeferred, false)
  for (const t of f.tools) assert.doesNotMatch(t.description, /ToolSearch/)
  assert.match(f.tools[1].description, /Before you start step n\+1/)
  assert.match(f.tools[1].description, /Before your final report/)
  assert.match(f.tools[0].description, /description you give the Agent tool/)
  assert.deepEqual(Object.keys(f.tools[0].inputSchema.properties).sort(), ['done', 'finished', 'phase', 'tasks', 'title', 'total'])
  assert.deepEqual(Object.keys(f.tools[1].inputSchema.properties).sort(), ['done', 'note', 'total'])
})

// ---------------------------------------------------------------- progress

test('progress from a helper is ignored and changes nothing', async () => {
  const f = fakeEngine()
  const r = await progress(f, PLAN, 'agent-1')
  assert.deepEqual(r, { result: PROGRESS_FROM_HELPER })
  assert.equal(f.read('build'), undefined)
  assert.equal(f.opens.length, 0)
  assert.equal(f.stateWrites, 0)
})

test('progress: the first plan report starts the build and opens the panel once, without the keys', async () => {
  const f = fakeEngine()
  const r = await progress(f, PLAN)
  assert.equal(typeof r.result, 'string')
  assert.equal(r.result, 'progress: "Ship it" · plan · 0/3 accepted · new build')
  const b = f.read('build')
  assert.equal(b.total, 3)
  assert.equal(b.autoOpened, true)
  assert.deepEqual(f.opens, [{ id: PANEL_ID, title: 'Agents', columns: 56 }])

  await progress(f, { phase: 'delegate', tasks: PLAN.tasks }) // a re-sent plan in the same build
  await progress(f, { done: 1 })
  assert.equal(f.opens.length, 1)
  assert.equal(f.read('build').phase, 'delegate')
  assert.equal(f.read('build').accepted, 1)
})

test('progress: a report without tasks does not open the panel; nothing to report without a build', async () => {
  const f = fakeEngine()
  assert.deepEqual(await progress(f, {}), { result: NOTHING_TO_REPORT })
  assert.deepEqual(await progress(f, { tasks: 'nope', done: 'x', finished: 1 }), { result: NOTHING_TO_REPORT })
  assert.equal(f.read('build'), undefined)
  await progress(f, { title: 'Only a title' })
  assert.equal(f.opens.length, 0)
  assert.equal(f.read('build').title, 'Only a title')
  const r = await progress(f, {})
  assert.equal(r.result, 'progress: "Only a title" · plan · 0/0 accepted')
})

test('progress: not after the person closed the panel during this build; again for the next build', async () => {
  const f = fakeEngine()
  await progress(f, { title: 'Ship it' }) // build exists, no plan yet
  assert.equal(await close(f, 'person'), true)
  assert.equal(f.read('build').panelClosedByPerson, true)
  await progress(f, PLAN)
  assert.equal(f.opens.length, 0)

  await progress(f, { finished: true })
  await progress(f, { title: 'Next', tasks: ['a'] })
  assert.equal(f.opens.length, 1)
  assert.equal(f.read('build').panelClosedByPerson, false)
})

test('ui.close: only the person\'s close of our panel counts; the close is always passed on', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  assert.equal(await close(f, 'plugin'), true)
  assert.equal(await close(f, 'person', 'someone-else'), true)
  assert.equal(f.read('build').panelClosedByPerson, false)
  assert.equal(await close(f, 'person'), true)
  assert.equal(f.read('build').panelClosedByPerson, true)
  // No build: still passed on, nothing written.
  const g = fakeEngine()
  assert.equal(await close(g, 'person'), true)
  assert.equal(g.read('build'), undefined)
})

test('progress: an auto-open that fails or is refused never fails the report', async () => {
  const f = fakeEngine()
  f.$.ui.open = () => {
    throw new Error('refused')
  }
  const r = await progress(f, PLAN)
  assert.match(r.result, /new build/)
  const g = fakeEngine()
  g.$.ui.open = async () => {
    throw new Error('refused')
  }
  assert.match((await progress(g, PLAN)).result, /new build/)
})

test('progress: invalid input is clamped or ignored, never thrown', async () => {
  const f = fakeEngine()
  await progress(f, { ...PLAN, total: -4, done: 99 })
  const b = f.read('build')
  assert.equal(b.total, 0)
  assert.equal(b.accepted, 0)
  await progress(f, { total: 3, done: 99, tasks: { not: 'a list' }, finished: 'yes', phase: '' })
  const c = f.read('build')
  assert.equal(c.total, 3)
  assert.equal(c.accepted, 3)
  assert.equal(c.tasks.length, 3)
  assert.equal(c.finished, false)
  assert.equal(c.phase, 'plan')
})

test('progress: a new build clears the helpers of the old one', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await spawned(f, 'a1')
  await step(f, { done: 1, total: 2 }, 'a1')
  assert.equal(f.read('helpers').length, 1)
  await progress(f, { done: 1 })
  assert.equal(f.read('helpers').length, 1) // same build: kept
  await progress(f, { finished: true })
  await progress(f, { title: 'Second', tasks: ['x'] })
  assert.deepEqual(f.read('helpers'), [])
})

test('progress: the state staying busy gives up with a text answer', async () => {
  const f = fakeEngine()
  const set = f.$.state.set
  f.$.state.set = async (ref, value) => ({ isSet: false, version: 99 })
  assert.deepEqual(await progress(f, PLAN), { result: BUSY })
  assert.equal(f.opens.length, 0)
  f.$.state.set = set
})

// ---------------------------------------------------------------- step

test('step from the main session is ignored', async () => {
  const f = fakeEngine()
  assert.deepEqual(await step(f, { done: 1, total: 2 }), { result: STEP_FROM_MAIN })
  assert.equal(f.read('helpers'), undefined)
})

test('step touches only the caller\'s row; parallel steps all land', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  for (const id of ['a1', 'a2', 'a3']) await spawned(f, id)
  await Promise.all([step(f, { done: 0, total: 3 }, 'a1'), step(f, { done: 0, total: 5 }, 'a2'), step(f, { done: 0, total: 2 }, 'a3')])
  assert.deepEqual(f.read('helpers').map(h => h.agentId).sort(), ['a1', 'a2', 'a3'])
  const before = f.read('helpers')
  const r = await step(f, { done: 2, total: 5, note: 'tests pass' }, 'a2')
  assert.deepEqual(r, { result: 'step: 2/5 · next: call step with done: 3 before you start step 4' })
  const after = f.read('helpers')
  for (const h of after) {
    if (h.agentId === 'a2') assert.deepEqual(h.steps, { done: 2, total: 5, note: 'tests pass' })
    else assert.deepEqual(h, before.find(x => x.agentId === h.agentId))
  }
})

test('step from an agent with no row (not spawned in this build) is ignored and changes nothing', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await spawned(f, 'a1')
  const before = f.read('helpers')
  const writes = f.stateWrites
  assert.deepEqual(await step(f, { done: 1, total: 2 }, 'stranger'), { result: 'ignored: not a helper of this build' })
  assert.equal(f.stateWrites, writes)
  assert.deepEqual(f.read('helpers'), before)
  const empty = fakeEngine()
  assert.deepEqual(await step(empty, { done: 1, total: 2 }, 'a1'), { result: 'ignored: not a helper of this build' })
  assert.equal(empty.read('helpers'), undefined)
})

test('step: invalid numbers are clamped, never thrown', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await spawned(f, 'a1')
  assert.deepEqual(await step(f, { done: 7, total: 3 }, 'a1'), { result: 'step: 3/3 · all steps reported' })
  assert.deepEqual(await step(f, { done: -1, total: 'x' }, 'a1'), { result: 'step: 0/3 · next: call step with done: 1 before you start step 2' })
})

// ---------------------------------------------------------------- close mark

test('close mark on a running build hides it and closes the panel; the next report shows it again', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  assert.equal(await hideBuild(f.$), 'hidden')
  assert.equal(f.read('build').hidden, true)
  assert.deepEqual(f.closes, [PANEL_ID])
  await progress(f, { phase: 'review' })
  assert.equal(f.read('build').hidden, false)
  assert.equal(f.opens.length, 1) // no second auto-open
})

test('close mark on a finished build clears it and its helpers; with no build it does nothing', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await spawned(f, 'a1')
  await step(f, { done: 1, total: 1 }, 'a1')
  await progress(f, { finished: true })
  assert.equal(await hideBuild(f.$), 'cleared')
  assert.equal(f.read('build'), null)
  assert.deepEqual(f.read('helpers'), [])
  assert.equal(await hideBuild(f.$), 'none')
})

// ---------------------------------------------------------------- command

test('/isaya-progress: toggle opens an undrawn panel (asked) and closes a drawn one', async () => {
  const f = fakeEngine({ placeOpens: false })
  await progress(f, PLAN) // unasked open on a narrow terminal: open but undrawn
  assert.equal(f.panes[0].isPlaced, false)
  f.placeOpens = true // the person's open is placed
  assert.equal(await cmd(f, ''), TEXT.opened)
  assert.equal(f.opens.length, 2)
  assert.equal(f.panes[0].isPlaced, true)
  assert.equal(await cmd(f, '  '), TEXT.closed)
  assert.deepEqual(f.closes, [PANEL_ID])
  assert.equal(await cmd(f, ''), TEXT.opened)
})

test('/isaya-progress open, close, unknown option', async () => {
  const f = fakeEngine()
  assert.equal(await cmd(f, 'OPEN'), TEXT.opened)
  assert.deepEqual(f.opens, [{ id: PANEL_ID, title: 'Agents', columns: 56 }])
  assert.equal(await cmd(f, 'close'), TEXT.closed)
  assert.equal(await cmd(f, 'wat'), `Unknown option: wat\n${HELP_TEXT}`)
})

test('/isaya-progress clear: refused while running, clears a finished build, nothing without one', async () => {
  const f = fakeEngine()
  assert.equal(await cmd(f, 'clear'), TEXT.noBuild)
  await progress(f, PLAN)
  await spawned(f, 'a1')
  await step(f, { done: 1, total: 2 }, 'a1')
  assert.equal(await cmd(f, 'clear'), TEXT.running)
  assert.equal(f.read('build').title, 'Ship it')
  assert.equal(f.read('helpers').length, 1)
  await progress(f, { finished: true })
  assert.equal(await cmd(f, 'clear'), TEXT.cleared)
  assert.equal(f.read('build'), null)
  assert.deepEqual(f.read('helpers'), [])
})

// ---------------------------------------------------------------- clocks

test('clocks: no tick without a build; a report starts the 30 s tick; it redraws', async () => {
  const f = fakeEngine()
  await armClocks(f.$)
  assert.equal(isTicking(), false)
  await progress(f, PLAN)
  assert.equal(isTicking(), true)
  const [tick] = f.live('every')
  assert.equal(tick.ms, TICK_MS)
  await progress(f, { done: 1 })
  assert.equal(f.live('every').length, 1) // not armed twice
  tick.fn()
  await flush()
  assert.equal(f.invalidates, 1)
  assert.equal(isTicking(), true)
})

test('clocks: finished arms a redraw at DONE; the tick past DONE redraws once more and stops', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  f.now = NOW + 10 * MIN
  await progress(f, { finished: true })
  const [done] = f.live('after')
  assert.equal(done.at, NOW + 10 * MIN + DONE_MS)
  const [tick] = f.live('every')
  f.now = NOW + 10 * MIN + DONE_MS + 1
  tick.fn()
  await flush()
  assert.equal(f.invalidates, 1)
  assert.equal(isTicking(), false)
  assert.equal(f.live().length, 0)
})

test('clocks: the DONE timer redraws and stops the tick; session.start re-arms from the stored build', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await progress(f, { finished: true })
  const [done] = f.live('after')
  f.now = NOW + DONE_MS
  done.fn()
  await flush()
  assert.equal(f.invalidates, 1)
  assert.equal(isTicking(), false)

  // A reload: module timers are gone, the build in $.state stays.
  const g = fakeEngine()
  await progress(g, PLAN)
  stopClocks()
  await armClocks(g.$)
  assert.equal(isTicking(), true)
})

test('clocks: clear and the close mark on a finished build stop the timers', async () => {
  const f = fakeEngine()
  await progress(f, PLAN)
  await progress(f, { finished: true })
  assert.equal(isTicking(), true)
  await cmd(f, 'clear')
  assert.equal(isTicking(), false)
  assert.equal(f.live().length, 0)
})

test('progress: with no build, a lone finished or done starts nothing (no empty "Build")', async () => {
  const f = fakeEngine()
  const r1 = await progress(f, { finished: true })
  const r2 = await progress(f, { done: 2, phase: 'review' })
  assert.match(r1.result, /^ignored: no build running/)
  assert.match(r2.result, /^ignored: no build running/)
  assert.equal(f.read('build'), undefined)
  const r3 = await progress(f, { title: 'Ship it' })
  assert.match(r3.result, /new build/)
})
