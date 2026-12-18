// Engine-kit test of the agents panel: mounts the Pane `isaya-progress` on both surfaces.
// Needs register.ts to wire `on('ui.render', { component: 'Pane', requestId: 'isaya-progress' }, onPanelRender)`.
// Named *.test.tsx on purpose: Node ignores .tsx, and this runner ignores .mjs.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'careful' }, { title: 'Draw the panel', waitsFor: [1] }] }

const PANE = {
  plugin: 'isaya-progress',
  component: 'Pane',
  requestId: 'isaya-progress',
  props: { title: 'Agents', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

function world(on: Parameters<typeof mock.store>[0]) {
  const clock = mock.clock(on, { now: NOW })
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-progress__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  return clock
}

test('no build: the pane shows the empty state', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'No build running' })).toBeDefined()
  await ui.unmount()
})

test('a plan draws the panel on the terminal (no Svg) and the desktop (Svg shapes)', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: 'AGENTS' })).toBeDefined()
  expect(await term.find({ type: 'Button', text: 'Planned' })).toBeDefined()
  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  await term.unmount()

  // the header and the planned cards are Svgs (their text is drawn inside); the section head is a Button
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await desk.find({ type: 'Svg' })).toBeDefined()
  expect(await desk.find({ type: 'Button', text: 'Planned' })).toBeDefined()
  await desk.unmount()
})

test('a finished build shows the banner, and Clear empties the panel', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', done: 2, finished: true })
  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: 'Build finished' })).toBeDefined()
  await term.unmount()
  const desk = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await desk.find({ type: 'Svg' })).toBeDefined()
  await desk.press({ key: 'clear' })
  await clock.settle()
  expect(await desk.find({ type: 'Text', text: 'No build running' })).toBeDefined()
  await desk.unmount()
})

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

test('helpers draw on both surfaces (the engine checks every prop)', async ($, on) => {
  world(on)
  on('agent.spawn', (_, e) => ({ model: 'claude-sonnet-5-5', agentId: e.description }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', title: 'Ship it', tasks: [...PLAN.tasks, { title: 'Later one', tier: 'light', waitsFor: [1, 2] }] })
  await $.agent.spawn(spawnArgs('Build state'))
  await $.agent.spawn(spawnArgs('Other'))
  await $.tool.call({ tool: 'mcp__isaya-progress__step', done: 2, total: 5, note: 'writing', agentId: 'Build state' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: 'Running' })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: 'Planned' })).toBeDefined()
    if (surface === 'terminal') {
      expect(await ui.find({ type: 'Text', text: 'writing' })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: 'waits for 1, 2' })).toBeDefined()
    } else {
      // the cards are Svgs with explicit width and height (the engine checks every prop)
      expect(await ui.find({ type: 'Svg' })).toBeDefined()
      expect(await ui.find({ type: 'Svg', props: { width: 312, height: 84 } })).toBeDefined()
    }
    await ui.unmount()
  }
})
