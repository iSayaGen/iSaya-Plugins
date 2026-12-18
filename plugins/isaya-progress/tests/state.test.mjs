// Node tests of the pure rules in hooks/state.ts: no engine, no `$`.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DONE_MS,
  applyStep,
  barVisible,
  cleanTasks,
  closeAction,
  counts,
  matchTask,
  mergeProgress,
  needsTick,
  nextRound,
  normTitle,
  readProgressInput,
  upsertHelper,
} from '../hooks/state.ts'
import { NOW, assertJson } from './fake-engine.mjs'

const MIN = 60_000
const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'careful' }, { title: 'Draw the bar', waitsFor: [1] }, 'Draw the panel'] }
const plan = (extra = {}, now = NOW) => mergeProgress(null, readProgressInput({ ...PLAN, ...extra }), now)
const report = (build, raw, now = NOW + MIN) => mergeProgress(build, readProgressInput(raw), now)

// ---------------------------------------------------------------- input

test('input: negative numbers clamp to 0, numeric strings count, wrong types are left out', () => {
  assert.deepEqual(readProgressInput({ total: -3, done: -1 }), { total: 0, done: 0 })
  assert.deepEqual(readProgressInput({ total: '4', done: 2.9 }), { total: 4, done: 2 })
  assert.deepEqual(readProgressInput({ tasks: 'not a list', finished: 'yes', title: '   ', phase: 7, done: 'x' }), {})
  assert.deepEqual(readProgressInput(null), {})
  assert.deepEqual(readProgressInput({ total: Infinity, done: NaN }), {})
})

test('input: tasks keep their places; missing titles become "Task n"; waitsFor keeps only other tasks of the list', () => {
  const tasks = cleanTasks(['a', { tier: 'light' }, { title: ' c ', waitsFor: [1, 3, 9, 0, -2, 1, 'x', '2'] }, 42])
  assert.deepEqual(tasks, [
    { title: 'a' },
    { title: 'Task 2', tier: 'light' },
    { title: 'c', waitsFor: [1, 2] },
    { title: 'Task 4' },
  ])
  assert.equal(cleanTasks({ title: 'x' }), undefined)
})

// ---------------------------------------------------------------- merge

test('merge: the first plan report starts a build; total defaults to the number of tasks', () => {
  const b = plan()
  assert.equal(b.title, 'Ship it')
  assert.equal(b.total, 3)
  assert.equal(b.accepted, 0)
  assert.equal(b.phase, 'plan')
  assert.equal(b.finished, false)
  assert.equal(b.startedAt, NOW)
  assert.equal(b.hidden, false)
  assert.equal(b.autoOpened, false)
  assert.equal(b.panelClosedByPerson, false)
  assert.equal('finishedAt' in b, false)
  assert.deepEqual(b.tasks[1], { title: 'Draw the bar', waitsFor: [1] })
  assertJson(b)
})

test('merge: fields left out keep their value', () => {
  const b = plan({ total: 5 })
  const c = report(b, { phase: 'delegate' })
  assert.equal(c.key, b.key)
  assert.equal(c.title, 'Ship it')
  assert.equal(c.total, 5)
  assert.deepEqual(c.tasks, b.tasks)
  assert.equal(c.phase, 'delegate')
  const d = report(c, { done: 2 })
  assert.equal(d.phase, 'delegate')
  assert.equal(d.accepted, 2)
  assert.equal(d.startedAt, NOW)
})

test('merge: done is kept within 0..total, also when total shrinks', () => {
  const b = plan()
  assert.equal(report(b, { done: 9 }).accepted, 3)
  const c = report(b, { done: 3 })
  assert.equal(report(c, { total: 2 }).accepted, 2)
})

test('merge: finished sets finishedAt once; finished false does not reopen', () => {
  const b = report(plan(), { finished: true }, NOW + 5 * MIN)
  assert.equal(b.finished, true)
  assert.equal(b.finishedAt, NOW + 5 * MIN)
  const c = report(b, { finished: true, done: 3 }, NOW + 9 * MIN)
  assert.equal(c.finishedAt, NOW + 5 * MIN)
  assert.equal(c.key, b.key)
  const d = report(c, { finished: false }, NOW + 10 * MIN)
  assert.equal(d.finished, true)
  assert.equal(d.finishedAt, NOW + 5 * MIN)
})

test('merge: after a finished build a new title (or a new plan) starts a new build', () => {
  const done = report(plan(), { finished: true }, NOW + 5 * MIN)
  const next = report(done, { title: 'Second' }, NOW + 20 * MIN)
  assert.notEqual(next.key, done.key)
  assert.equal(next.title, 'Second')
  assert.equal(next.finished, false)
  assert.equal('finishedAt' in next, false)
  assert.equal(next.startedAt, NOW + 20 * MIN)
  assert.equal(next.total, 0)
  assert.deepEqual(next.tasks, [])

  const replanned = report(done, { tasks: ['x'] }, NOW + 20 * MIN)
  assert.notEqual(replanned.key, done.key)
  assert.equal(replanned.title, 'Build')
  assert.equal(replanned.total, 1)

  // The same title, no tasks: still the finished build.
  assert.equal(report(done, { title: 'Ship it', done: 3 }).key, done.key)
})

test('merge: a new title while running renames the same build; a new build in the same ms gets another key', () => {
  const b = plan()
  const c = report(b, { title: 'Renamed' })
  assert.equal(c.key, b.key)
  assert.equal(c.title, 'Renamed')
  const fin = report(b, { finished: true }, NOW)
  assert.notEqual(report(fin, { title: 'Other' }, NOW).key, fin.key)
})

test('merge: a report on a hidden running build shows it again', () => {
  const hidden = { ...plan(), hidden: true }
  const c = report(hidden, { phase: 'review' })
  assert.equal(c.hidden, false)
})

test('merge: flags of the build are kept by later reports', () => {
  const b = { ...plan(), autoOpened: true, panelClosedByPerson: true }
  const c = report(b, { done: 1, tasks: ['a', 'b'] })
  assert.equal(c.autoOpened, true)
  assert.equal(c.panelClosedByPerson, true)
  assert.equal(c.total, 2)
})

// ---------------------------------------------------------------- visible

test('barVisible: nothing visible when no build runs; a running build shows; hidden does not', () => {
  assert.equal(barVisible(null, NOW), false)
  const b = plan()
  assert.equal(barVisible(b, NOW + 600 * MIN), true)
  assert.equal(barVisible({ ...b, hidden: true }, NOW), false)
})

test('barVisible: a finished build shows for 15 minutes, then not', () => {
  const fin = report(plan(), { finished: true }, NOW)
  assert.equal(DONE_MS, 15 * MIN)
  assert.equal(barVisible(fin, NOW), true)
  assert.equal(barVisible(fin, NOW + DONE_MS - 1), true)
  assert.equal(barVisible(fin, NOW + DONE_MS), false)
  assert.equal(needsTick(fin, NOW + DONE_MS - 1), true)
  assert.equal(needsTick(fin, NOW + DONE_MS), false)
  assert.equal(needsTick(null, NOW), false)
  assert.equal(needsTick(plan(), NOW), true)
})

test('closeAction: hide a running build, clear a finished one', () => {
  assert.equal(closeAction(null), 'none')
  assert.equal(closeAction(plan()), 'hide')
  assert.equal(closeAction(report(plan(), { finished: true })), 'clear')
})

test('counts: accepted of total, helpers running, percent rounded down', () => {
  const b = report(plan(), { done: 2 })
  const helpers = [
    { agentId: 'a', description: 'x', round: 1, state: 'running', startedAt: NOW },
    { agentId: 'b', description: 'y', round: 1, state: 'finished', startedAt: NOW },
    { agentId: 'c', description: 'z', round: 1, state: 'running', startedAt: NOW },
  ]
  assert.deepEqual(counts(b, helpers), { accepted: 2, total: 3, running: 2, percent: 66 })
  assert.deepEqual(counts(null, []), { accepted: 0, total: 0, running: 0, percent: 0 })
  assert.deepEqual(counts(report(plan(), { total: 0 }), []), { accepted: 0, total: 0, running: 0, percent: 0 })
})

// ---------------------------------------------------------------- matching

test('matchTask: normalised title match (trim, case, spaces, trailing punctuation)', () => {
  const tasks = cleanTasks(['Build state, tools and command', 'Draw   the Bar'])
  assert.equal(normTitle('  Draw   the BAR!! '), 'draw the bar')
  assert.equal(matchTask(tasks, 'build state, tools and command.'), 0)
  assert.equal(matchTask(tasks, 'draw the bar'), 1)
  assert.equal(matchTask(tasks, 'Draw the bars'), undefined)
  assert.equal(matchTask(tasks, '   '), undefined)
  assert.equal(matchTask([], 'x'), undefined)
})

test('nextRound: a repeat of the same description is round 2; a resumed helper is not a new round', () => {
  const rows = [{ agentId: 'a1', description: 'Draw the bar', round: 1, state: 'finished', startedAt: NOW }]
  assert.equal(nextRound([], 'Draw the bar'), 1)
  assert.equal(nextRound(rows, 'draw the bar.'), 2)
  assert.equal(nextRound(rows, 'Draw the bar', 'a1'), 1)
  assert.equal(nextRound(rows, 'Other'), 1)
})

// ---------------------------------------------------------------- steps

const row = (agentId, extra = {}) => ({ agentId, description: agentId, round: 1, state: 'running', startedAt: NOW, ...extra })

test('applyStep: changes only the caller\'s row', () => {
  const before = [row('a'), row('b', { steps: { done: 1, total: 4 } }), row('c')]
  const after = applyStep(before, 'b', { done: 2, total: 4, note: 'tests written' }, NOW + MIN)
  assert.deepEqual(after[0], before[0])
  assert.deepEqual(after[2], before[2])
  assert.deepEqual(after[1].steps, { done: 2, total: 4, note: 'tests written' })
  assert.equal(after[1].description, 'b')
  assert.deepEqual(before[1].steps, { done: 1, total: 4 }) // input untouched
})

test('applyStep: an unknown agent or an empty id changes nothing (only agent.spawn creates rows)', () => {
  const before = [row('a')]
  assert.equal(applyStep(before, 'new', { done: 0, total: 5 }, NOW + MIN), before) // the same array: nothing is written
  assert.equal(applyStep(before, '', { done: 0, total: 5 }, NOW + MIN), before)
  assert.deepEqual(applyStep([], 'new', { done: 0, total: 5 }, NOW), [])
})

test('applyStep: clamps and fills: done > total, negatives, missing total, note dropped when absent', () => {
  const a = [row('a')]
  assert.deepEqual(applyStep(a, 'a', { done: 9, total: 4 }, NOW)[0].steps, { done: 4, total: 4 })
  assert.deepEqual(applyStep(a, 'a', { done: -2, total: -1 }, NOW)[0].steps, { done: 0, total: 0 })
  assert.deepEqual(applyStep(a, 'a', { done: 3 }, NOW)[0].steps, { done: 3, total: 3 })
  const withNote = applyStep(a, 'a', { done: 1, total: 4, note: 'x' }, NOW)
  assertJson(withNote)
  assert.deepEqual(applyStep(withNote, 'a', { done: 2 }, NOW)[0].steps, { done: 2, total: 4 })
  assert.deepEqual(applyStep([row('a')], '', { done: 1, total: 2 }, NOW), [row('a')])
})

test('upsertHelper: fields given replace, left-out or undefined keep; steps kept; a new row gets defaults', () => {
  const rows = applyStep([{ agentId: 'a', description: '', round: 1, state: 'running', startedAt: NOW }], 'a', { done: 1, total: 3 }, NOW)
  const merged = upsertHelper(rows, 'a', { description: 'Draw the bar', taskIndex: 1, model: 'claude-opus-5-5', effort: undefined }, NOW + MIN)
  assert.deepEqual(merged[0], { agentId: 'a', description: 'Draw the bar', round: 1, state: 'running', startedAt: NOW, steps: { done: 1, total: 3 }, taskIndex: 1, model: 'claude-opus-5-5' })
  const fresh = upsertHelper(merged, 'b', { description: 'x', round: 2 }, NOW + 2 * MIN)
  assert.deepEqual(fresh[1], { agentId: 'b', description: 'x', round: 2, state: 'running', startedAt: NOW + 2 * MIN })
  assert.deepEqual(fresh[0], merged[0])
  assertJson(fresh)
})

// ---- tier-weighted shares (a "smarter percent")
import { weightedShares, tierWeight } from '../hooks/state.ts'

const wb = (o = {}) => ({
  key: 'k', title: 'b', total: 3, phase: 'delegate', accepted: 0, finished: false, startedAt: 0,
  hidden: false, autoOpened: false, panelClosedByPerson: false,
  tasks: [{ title: 'a', tier: 'light' }, { title: 'b', tier: 'heavy' }, { title: 'c', tier: 'medium' }],
  ...o,
})
const wh = (taskIndex, state) => ({ agentId: `x${taskIndex}`, description: '', taskIndex, round: 1, state, startedAt: 0 })

test('tierWeight: light 1, medium 2, careful 3, heavy 4, unknown = medium', () => {
  assert.deepEqual(['light', 'medium', 'careful', 'heavy', 'fable', undefined, 'odd'].map(tierWeight), [1, 2, 3, 4, 4, 2, 2])
})

test('weightedShares: a finished heavy task moves the bar more than a light one', () => {
  const heavyDone = weightedShares(wb({ accepted: 1 }), [wh(1, 'finished')])
  const lightDone = weightedShares(wb({ accepted: 1 }), [wh(0, 'finished')])
  assert.equal(heavyDone.done, 4 / 7)
  assert.equal(lightDone.done, 1 / 7)
  assert.equal(heavyDone.percent, 57)
})

test('weightedShares: accepted without a known finished helper fills in plan order', () => {
  assert.equal(weightedShares(wb({ accepted: 2 }), []).done, 5 / 7)
})

test('weightedShares: running share adds running tasks, never past 1; finished = 100', () => {
  const r = weightedShares(wb({ accepted: 1 }), [wh(0, 'finished'), wh(2, 'running')])
  assert.equal(r.run, 3 / 7)
  assert.deepEqual(weightedShares(wb({ accepted: 3, finished: true }), []), { done: 1, run: 1, percent: 100 })
  assert.equal(weightedShares(null, []).percent, 0)
})

test('a step from an ended helper brings its row back to running (it woke from a background wait)', async () => {
  const { applyStep } = await import('../hooks/state.ts')
  const rows = [{ agentId: 'a1', description: 'T', round: 1, state: 'finished', startedAt: 1, endedAt: 5 }]
  const out = applyStep(rows, 'a1', { done: 3, total: 6 })
  assert.equal(out[0].state, 'running')
  assert.equal(out[0].endedAt, undefined)
  assert.deepEqual(out[0].steps, { done: 3, total: 6 })
})
