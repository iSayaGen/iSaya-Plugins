// Engine-kit tests of the reserve guard's wiring (decision 0003 e): the real
// loader runs register.ts, so the order of the mod's own tool.call hooks is
// what the engine does. Named *.test.tsx: Node ignores it.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const RESET = Date.parse('2026-11-12T13:00:00Z')
/** 3% of the 5H window left. */
const WINDOWS = [{ kind: 'five_hour', percentUsed: 97, resetsAt: new Date(RESET).toISOString() }]
/** Another keepwarm session's live 10% reserve: this session's guard is active. */
const OTHER = { percent: 10, tokens: 0, measured: false, until: RESET, at: NOW }

function world(on: Parameters<typeof mock.store>[0], store: Record<string, unknown>) {
  mock.clock(on, { now: NOW })
  mock.store(on, store)
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-ember__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: WINDOWS } }))
  on('session.id', () => ({ value: 'sid-g' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  // Stands for the engine beneath the mod: a call that gets here ran.
  on('tool.call', () => ({ result: 'ran' }))
}

const GUARDED = {
  'switch:sid-g': { armedUntil: RESET },
  'switch:sid-other': { armedUntil: RESET },
  'reserve:sid-other': OTHER,
}

test('guard active: the keepwarm tool is refused too (a refused model cannot lift the guard); usage still answers', async ($, on) => {
  world(on, GUARDED)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const bash = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(bash.deny).toMatch(/^iSaya Ember reserve:/)

  const off = await $.tool.call({ tool: 'mcp__isaya-ember__keepwarm', state: 'off' })
  expect(off.deny).toMatch(/^iSaya Ember reserve:/)

  const usage = await $.tool.call({ tool: 'mcp__isaya-ember__usage' })
  const r = JSON.parse(usage.result as string)
  expect(r.keepwarm.state).toBe('on')
  expect(r.reserve.guardActive).toBe(true)
})

test('session.end of another id (/clear) drops that id\'s reserve: it can no longer ping, so it no longer guards', async ($, on) => {
  world(on, { 'switch:sid-g': { armedUntil: RESET }, 'switch:sid-old': { armedUntil: RESET }, 'reserve:sid-old': OTHER })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toMatch(/^iSaya Ember reserve:/)
  await $.session.end({ reason: 'clear', sessionId: 'sid-old', resume: { id: 'sid-old' } })
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).result).toBe('ran')
})
