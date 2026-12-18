// Node tests of the live step reports: the step rule added to isaya-* briefs,
// the reminder for a quiet helper, the step tool's answer, and the panel's
// fallback for a helper that finished without reporting its steps.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import { STEP_BRIEF, isIsayaHelper, onAgentSpawn, withStepBrief } from '../hooks/agents.ts'
import { NUDGE_EVERY, countCall, nudgeText, onAnyToolCall, resetNudges } from '../hooks/nudge.ts'
import { PROGRESS_TOOL, STEP_TOOL, onProgressCall, onStepCall, stepReply } from '../hooks/tools.ts'
import { UNREPORTED_TEXT, card, cardData, stepStates, stepsUnreported } from '../hooks/panel.ts'
import { stopClocks } from '../hooks/clocks.ts'
import { NOW, fakeEngine, flush } from './fake-engine.mjs'

const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'medium' }] }

beforeEach(() => {
  stopClocks()
  resetNudges()
})

async function withHelper(agentId = 'a1') {
  const f = fakeEngine()
  await onProgressCall(f.$, { tool: PROGRESS_TOOL, tool_use_id: 'u', ...PLAN })
  await flush()
  await onAgentSpawn(f.$, { prompt: 'p', subagentType: 'isaya-medium', description: 'Build state' }, async () => ({ model: 'claude-sonnet-5-5', agentId }))
  return f
}

/** One tool call of `agentId` through the nudge hook; the tool answers `answer`. */
const call = (f, agentId, tool = 'Read', answer = { result: 'ok' }) =>
  onAnyToolCall(f.$, { tool, tool_use_id: 'x', ...(agentId ? { agentId } : {}) }, async () => answer)

// ---------------------------------------------------------------- brief

test('brief: only the five isaya-* helpers get the step rule, once; others pass unchanged', () => {
  for (const t of ['light', 'medium', 'careful', 'heavy', 'fable']) {
    assert.equal(isIsayaHelper(`isaya-${t}`), true)
    assert.equal(isIsayaHelper(`isaya-appbuilder:isaya-${t}`), true)
  }
  // Only the five helpers: another plugin's or a user's own isaya-* agent is left alone.
  for (const t of ['somekit:isaya-light', 'isaya-reviewer', 'isaya-light-x', 'my-isaya-medium', 'isaya-appbuilder:isaya-other', 'general-purpose', 'not-isaya-x', '', undefined, 7]) {
    assert.equal(isIsayaHelper(t), false, String(t))
  }
  const foreign = { prompt: 'x', subagentType: 'somekit:isaya-medium' }
  assert.equal(withStepBrief(foreign), foreign)
  const e = { prompt: 'Do the task.', subagentType: 'isaya-medium', description: 'd' }
  const out = withStepBrief(e)
  assert.equal(out.prompt, 'Do the task.' + STEP_BRIEF)
  assert.match(STEP_BRIEF, /mcp__isaya-progress__step/)
  assert.match(STEP_BRIEF, /Before you start step n\+1/)
  assert.match(STEP_BRIEF, /Before your final report/)
  assert.equal(withStepBrief(out), out) // already carries the rule
  const namesTool = { prompt: 'Report with mcp__isaya-progress__step.', subagentType: 'isaya-light' }
  assert.equal(withStepBrief(namesTool).prompt, namesTool.prompt + STEP_BRIEF) // naming the tool is not the rule
  const other = { prompt: 'x', subagentType: 'general-purpose' }
  assert.equal(withStepBrief(other), other)
  const resume = { prompt: 'go on', subagentType: 'isaya-medium', resume: 'a1' }
  assert.equal(withStepBrief(resume), resume)
  const nested = { prompt: 'x', subagentType: 'isaya-light', parentAgentId: 'a1' }
  assert.equal(withStepBrief(nested), nested)
})

test('brief: the spawn hook hands the engine the brief with the rule', async () => {
  const f = fakeEngine()
  let passed
  await onAgentSpawn(f.$, { prompt: 'Brief.', subagentType: 'isaya-medium', description: 'd' }, async ev => {
    passed = ev
    return { agentId: 'a1' }
  })
  assert.equal(passed.prompt, 'Brief.' + STEP_BRIEF)
})

// ---------------------------------------------------------------- step reply

test('step reply: the count, then when to report next', () => {
  assert.equal(stepReply({ done: 0, total: 6 }), 'step: 0/6 · next: call step with done: 1 before you start step 2')
  assert.equal(stepReply({ done: 5, total: 6 }), 'step: 5/6 · next: call step with done: 6 before your final report')
  assert.equal(stepReply({ done: 6, total: 6 }), 'step: 6/6 · all steps reported')
  assert.equal(stepReply(undefined), 'step: saved')
})

// ---------------------------------------------------------------- nudge

test('nudge text: plan missing, quiet with steps left, nothing when done or not due', () => {
  const row = (o = {}) => ({ agentId: 'a1', state: 'running', round: 1, description: '', startedAt: NOW, ...o })
  assert.match(nudgeText(row(), NUDGE_EVERY), /not reported your plan yet/)
  assert.match(nudgeText(row({ steps: { done: 2, total: 6 } }), NUDGE_EVERY), new RegExp(`step 2/6 ${NUDGE_EVERY} tool calls ago`))
  assert.equal(nudgeText(row({ steps: { done: 6, total: 6 } }), NUDGE_EVERY), undefined)
  assert.equal(nudgeText(row({ steps: { done: 2, total: 6 } }), NUDGE_EVERY - 1), undefined)
  assert.equal(nudgeText(row({ steps: { done: 2, total: 6 } }), NUDGE_EVERY + 1), undefined)
  assert.equal(nudgeText(row({ state: 'finished', steps: { done: 2, total: 6 } }), NUDGE_EVERY), undefined)
  assert.equal(nudgeText(undefined, NUDGE_EVERY), undefined)
})

test('nudge: a quiet helper gets one reminder every NUDGE_EVERY calls; a step call resets the count', async () => {
  const f = await withHelper()
  await onStepCall(f.$, { tool: STEP_TOOL, tool_use_id: 's', done: 1, total: 6, agentId: 'a1' })
  await call(f, 'a1', STEP_TOOL)
  const got = []
  for (let i = 1; i <= NUDGE_EVERY * 2; i++) got.push(await call(f, 'a1'))
  const nudged = got.map((r, i) => (r.context ? i + 1 : 0)).filter(Boolean)
  assert.deepEqual(nudged, [NUDGE_EVERY, NUDGE_EVERY * 2])
  assert.match(got[NUDGE_EVERY - 1].context[0], /step 1\/6/)
  assert.equal(got[NUDGE_EVERY - 1].result, 'ok')
  // A step call starts the count over.
  for (let i = 1; i < NUDGE_EVERY; i++) await call(f, 'a1')
  await call(f, 'a1', STEP_TOOL)
  assert.equal(countCall('a1', 'Read'), 1)
})

test('nudge: keeps context already there; never for the main session, an unknown agent or a denied call', async () => {
  const f = await withHelper()
  for (let i = 1; i < NUDGE_EVERY; i++) await call(f, 'a1')
  const r = await call(f, 'a1', 'Read', { result: 'ok', context: ['earlier'] })
  assert.deepEqual(r.context.slice(0, 1), ['earlier'])
  assert.match(r.context[1], /not reported your plan yet/)
  for (let i = 1; i <= NUDGE_EVERY; i++) assert.equal((await call(f, undefined)).context, undefined)
  for (let i = 1; i <= NUDGE_EVERY; i++) assert.equal((await call(f, 'stranger')).context, undefined)
  resetNudges()
  let last
  for (let i = 1; i <= NUDGE_EVERY; i++) last = await call(f, 'a1', 'Bash', { deny: 'no' })
  assert.deepEqual(last, { deny: 'no' })
})

test('nudge: a failing state read never fails the tool call', async () => {
  const f = await withHelper()
  f.$.state.get = async () => {
    throw new Error('boom')
  }
  let last
  for (let i = 1; i <= NUDGE_EVERY; i++) last = await call(f, 'a1')
  assert.deepEqual(last, { result: 'ok' })
})

// ---------------------------------------------------------------- panel fallback

test('panel: a finished helper with steps left shows them hollow and says "steps not reported"', () => {
  const build = { key: 'k', title: 'Ship it', total: 1, accepted: 0, phase: 'delegate', tasks: PLAN.tasks, startedAt: NOW }
  const h = { agentId: 'a1', state: 'finished', round: 1, description: 'Build state', taskIndex: 0, startedAt: NOW, endedAt: NOW + 60_000, steps: { done: 0, total: 6 } }
  assert.equal(stepsUnreported(h), true)
  assert.deepEqual(stepStates(h), Array(6).fill('unreported'))
  const c = cardData(h, build, NOW + 60_000)
  assert.equal(c.unreported, true)
  const svg = card(320, c, 'g1')
  assert.ok(svg.includes(UNREPORTED_TEXT))
  assert.equal((svg.match(/fill="none" stroke="#6f6d68"/g) || []).length, 6)
  // The helper's own note (why steps are left) wins over the fallback text; the segments stay hollow.
  const noted = card(320, cardData({ ...h, steps: { done: 4, total: 6, note: 'step 5 not needed' } }, build, NOW), 'g3')
  assert.ok(noted.includes('step 5 not needed') && !noted.includes(UNREPORTED_TEXT))
  assert.equal((noted.match(/fill="none" stroke="#6f6d68"/g) || []).length, 2)
  // Running, or finished with every step reported: no fallback.
  assert.equal(stepsUnreported({ ...h, state: 'running' }), false)
  assert.equal(stepsUnreported({ ...h, steps: { done: 6, total: 6 } }), false)
  assert.equal(card(320, cardData({ ...h, steps: { done: 6, total: 6 } }, build, NOW), 'g2').includes(UNREPORTED_TEXT), false)
})
