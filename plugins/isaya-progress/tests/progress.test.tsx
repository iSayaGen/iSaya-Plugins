// Engine-kit tests: run by `claude plugin test .` (engine.test.mjs runs it
// from `node --test tests`). The engine loads the mod from this folder; the
// test's own hooks sit beneath the mod and stand for the engine.
// Named *.test.tsx on purpose: Node ignores .tsx, and this runner ignores .mjs.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'careful' }, { title: 'Draw the bar' }] }

function world(on: Parameters<typeof mock.store>[0]) {
  const clock = mock.clock(on, { now: NOW })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-progress__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const opens: unknown[] = []
  on('ui.open', (_, e) => {
    opens.push(e)
    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({ value: [] }))
  return { clock, opens }
}

test('session.start registers the progress and step tools and /isaya-progress', async ($, on) => {
  const tools: string[] = []
  const commands: string[] = []
  mock.clock(on, { now: NOW })
  on('tool.register', (_, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__isaya-progress__${e.name}` } }
  })
  on('command.register', (_, e) => {
    commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(tools).toEqual(['progress', 'step'])
  expect(commands).toEqual(['isaya-progress'])
})

test('progress from a subagent is ignored; from the main session it starts the build and opens the panel once', async ($, on) => {
  const { clock, opens } = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const sub = await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN, agentId: 'agent-1' })
  expect(sub.result).toBe('ignored: only the main session reports progress')
  await clock.settle()
  expect(opens.length).toBe(0)

  const main = await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  expect(main.result).toBe('progress: "Ship it" · plan · 0/2 accepted · new build')
  await clock.settle()
  expect(opens.length).toBe(1)
  expect(opens[0]).toEqual({ id: 'isaya-progress', title: 'Agents', columns: 56 })

  const again = await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN, phase: 'delegate' })
  expect(again.result).toBe('progress: "Ship it" · delegate · 0/2 accepted')
  await clock.settle()
  expect(opens.length).toBe(1)
})

// Only agent.spawn creates helper rows, and only while a build runs: the test's
// spawn hook (beneath the mod) answers with the description as the agent id.
function spawner(on: Parameters<typeof mock.store>[0]) {
  on('agent.spawn', (_, e) => ({ model: 'claude-opus-5-5', agentId: e.description }))
}
const spawnArgs = (description: string) => ({
  tool_use_id: `t-${description}`,
  prompt: 'p',
  description,
  subagentType: 'general-purpose',
  provider: { plugin: 'engine', tier: 'core' as const },
  parentModel: 'claude-opus-5-5',
  background: false,
  fork: false,
})

test('step: a helper\'s steps are saved; the main session is told it is for helpers; an unknown agent is ignored', async ($, on) => {
  world(on)
  spawner(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  const stranger = await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 1, total: 3, agentId: 'agent-1' })
  expect(stranger.result).toBe('ignored: not a helper of this build')
  await $.agent.spawn(spawnArgs('agent-1'))
  const main = await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 1, total: 3 })
  expect(main.result).toBe('ignored: step is for helpers')
  const helper = await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 1, total: 3, note: 'read brief', agentId: 'agent-1' })
  expect(helper.result).toBe('step: 1/3 · next: call step with done: 2 before you start step 3')
})

test('step: parallel calls from three helpers all land (compare-and-set retries)', async ($, on) => {
  world(on)
  spawner(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  for (const description of ['a1', 'a2', 'a3']) await $.agent.spawn(spawnArgs(description))
  const calls = ['a1', 'a2', 'a3'].map(agentId => $.tool.call({ tool: 'mcp__isaya-progress__step', done: 0, total: 4, agentId }))
  const results = await Promise.all(calls)
  for (const r of results) expect(r.result).toBe('step: 0/4 · next: call step with done: 1 before you start step 2')
  // The test's $ cannot read the mod's state: a step without total shows each row kept its total of 4.
  for (const agentId of ['a1', 'a2', 'a3']) {
    const r = await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 1, agentId })
    expect(r.result).toBe('step: 1/4 · next: call step with done: 2 before you start step 3')
  }
})

test('/isaya-progress clear is refused while the build runs', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  const run = (args: string) =>
    $.command.run({ command: 'isaya-progress', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect((await run('clear')).text).toBe('The build is still running: nothing cleared.')
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', finished: true })
  expect((await run('clear')).text).toBe('Finished build cleared.')
  expect((await run('')).text).toBe('Agents panel shown.')
})

test('live steps: an isaya-* brief gets the step rule; a quiet helper is reminded at its 8th call; a step call resets the count', async ($, on) => {
  world(on)
  const prompts: string[] = []
  on('agent.spawn', (_, e) => {
    prompts.push(e.prompt)
    return { model: 'claude-sonnet-5-5', agentId: e.description }
  })
  // A plain tool beneath the mod, standing for any tool a helper calls.
  on('tool.call', { tool: 'Probe' }, () => ({ result: 'ok' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  await $.agent.spawn({ ...spawnArgs('a1'), prompt: 'Brief.', subagentType: 'isaya-medium' })
  expect(prompts[0]!.startsWith('Brief.')).toBe(true)
  expect(prompts[0]!.includes('Step reports (for the Agents panel):')).toBe(true)

  await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 1, total: 6, agentId: 'a1' })
  const got: { context?: readonly string[] }[] = []
  for (let i = 0; i < 8; i++) got.push(await $.tool.call({ tool: 'Probe', agentId: 'a1' }))
  for (let i = 0; i < 7; i++) expect(got[i]!.context ?? []).toEqual([])
  expect((got[7]!.context ?? []).some(c => c.includes('step 1/6 8 tool calls ago'))).toBe(true)

  await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 2, total: 6, agentId: 'a1' })
  for (let i = 0; i < 7; i++) {
    const r = await $.tool.call({ tool: 'Probe', agentId: 'a1' })
    expect(r.context ?? []).toEqual([])
  }
  // The main session is never reminded.
  for (let i = 0; i < 8; i++) {
    const r = await $.tool.call({ tool: 'Probe' })
    expect(r.context ?? []).toEqual([])
  }
})
