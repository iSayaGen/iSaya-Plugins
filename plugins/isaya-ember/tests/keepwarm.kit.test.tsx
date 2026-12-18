// Engine-kit test of the keepwarm wiring: the real loader runs register.ts,
// the start switch, the turn.step hook, the timer and the ping. The fork is
// answered by this test's own hook (an unanswered $ call throws), so no real
// request can ever be made. Named *.test.tsx: Node ignores it.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60 * 1000
const WINDOWS = [
  { kind: 'seven_day', percentUsed: 40 },
  { kind: 'five_hour', percentUsed: 20, resetsAt: '2026-11-11T20:33:00Z' },
]
const STEP_RESULT = {
  turnId: 't1',
  index: 0,
  answer: 'done',
  toolUses: [],
  stopReason: 'end_turn',
  usage: { input_tokens: 50, output_tokens: 10, cache_read_input_tokens: 80_000, cache_creation_input_tokens: 500, model: 'claude-opus-5-5' },
} as const

test('keepwarm: default on, one main request, a ping 50 minutes later; the step result passes through', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, { default: 'on' })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-ember__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: WINDOWS } }))
  on('session.id', () => ({ value: 'sid-kit' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('fs.read', () => ({ value: '{}' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  on('turn.step', async function* () {
    return STEP_RESULT
  })
  const forks: string[] = []
  on('model.fork', (_, e) => {
    forks.push(e.prompt)
    return { value: { isAnswered: true, text: 'ok', usage: { input_tokens: 30, output_tokens: 2, cache_read_input_tokens: 80_500, cache_creation_input_tokens: 20 } } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'startup' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 2 })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  expect(r.value).toEqual(STEP_RESULT)

  await clock.advance(50 * MIN - 1000)
  expect(forks.length).toBe(0)
  await clock.advance(1000)
  await clock.settle()
  expect(forks.length).toBe(1)
})

test('keepwarm: shipped default off, no ping however long the session idles', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, {})
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-ember__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: WINDOWS } }))
  on('session.id', () => ({ value: 'sid-kit' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('fs.read', () => ({ value: '{}' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  on('turn.step', async function* () {
    return STEP_RESULT
  })
  let forks = 0
  on('model.fork', () => {
    forks++
    return { value: { isAnswered: false, reason: 'nothing-to-fork' } }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'startup' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 2 })
  let r = await stream.next()
  while (!r.done) r = await stream.next()

  await clock.advance(5 * 60 * MIN)
  expect(forks).toBe(0)
})

// A new process (the desktop app resumed a session it had stopped, app restart):
// $.state is empty, the store still holds the 8h switch and the last cache facts.
const WARM_REPLY = { isAnswered: true, text: 'ok', usage: { input_tokens: 30, output_tokens: 2, cache_read_input_tokens: 80_500, cache_creation_input_tokens: 20 } }

function restartWorld(on: Parameters<typeof mock.store>[0], cache: Record<string, unknown>, reply: () => unknown = () => WARM_REPLY) {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, {
    'switch:sid-kit': { armedUntil: NOW + 7 * 60 * MIN, mode: '8h' },
    'cache:sid-kit': { sid: 'sid-kit', inputTokens: 2, cacheReadTokens: 80_000, cacheWriteTokens: 500, model: 'claude-opus-5-5', ...cache },
  })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-ember__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  // After a restart the engine has no rate-limit reading until the next reply.
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.id', () => ({ value: 'sid-kit' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('fs.read', () => ({ value: '{}' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  const forks: string[] = []
  on('model.fork', (_, e) => {
    forks.push(e.prompt)
    return { value: reply() }
  })
  return { clock, forks }
}

test('keepwarm restart: store facts 10 min old and an 8h switch: a ping 40 min later, with no real request', async ($, on) => {
  const { clock, forks } = restartWorld(on, { lastRequestAt: NOW - 10 * MIN })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'resume' })
  const usage = async () => JSON.parse((await $.tool.call({ tool: 'mcp__isaya-ember__usage' })).result as string).keepwarm

  // Before the fix: pingsPlanned null right after the restart, and no ping ever.
  const before = await usage()
  expect(before.state).toBe('on')
  expect(before.pingsSent).toBe(0)
  expect(typeof before.pingsPlanned).toBe('number')

  await clock.advance(40 * MIN - 1000)
  expect(forks.length).toBe(0)
  await clock.advance(1000)
  await clock.settle()
  expect(forks.length).toBe(1)
  const after = await usage()
  expect(after.pingsSent).toBe(1)
  expect(after.pingsPlanned).toBe(before.pingsPlanned)

  // The ping moved the facts: the next one 50 minutes after it.
  await clock.advance(50 * MIN)
  await clock.settle()
  expect(forks.length).toBe(2)
})

test('keepwarm restart: store facts older than the cache lifetime: no ping', async ($, on) => {
  const { clock, forks } = restartWorld(on, { lastRequestAt: NOW - 70 * MIN })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'resume' })
  await clock.advance(3 * 60 * MIN)
  await clock.settle()
  expect(forks.length).toBe(0)
})

test('keepwarm restart: compacted store facts: no ping', async ($, on) => {
  const { clock, forks } = restartWorld(on, { lastRequestAt: NOW - 10 * MIN, compacted: true })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'resume' })
  await clock.advance(3 * 60 * MIN)
  await clock.settle()
  expect(forks.length).toBe(0)
})

test('keepwarm restart: the fork has nothing to fork yet: the switch stays on, the next real request pings 50 min later', async ($, on) => {
  let answer: unknown = { isAnswered: false, reason: 'nothing-to-fork' }
  const { clock, forks } = restartWorld(on, { lastRequestAt: NOW - 10 * MIN }, () => answer)
  on('turn.step', async function* () {
    return STEP_RESULT
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'resume' })
  const kw = async () => JSON.parse((await $.tool.call({ tool: 'mcp__isaya-ember__usage' })).result as string).keepwarm

  await clock.advance(40 * MIN)
  await clock.settle()
  expect(forks.length).toBe(1)
  expect((await kw()).state).toBe('on')
  await clock.advance(60 * MIN)
  await clock.settle()
  expect(forks.length).toBe(1) // no retry loop: it waits for a turn

  answer = WARM_REPLY
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 2 })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  await clock.advance(50 * MIN)
  await clock.settle()
  expect(forks.length).toBe(2)
  expect((await kw()).pingsSent).toBe(1)
})
