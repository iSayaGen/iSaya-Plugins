// Engine-kit test of the build bar: mounts AbovePrompt on both surfaces.
// Needs register.ts to wire `on('ui.render', { component: 'AbovePrompt' }, onBandRender)`
// (an inline test plugin cannot import the hook: the loader refuses it).
// Named *.test.tsx on purpose: Node ignores .tsx, and this runner ignores .mjs.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-12T10:00:00Z')
const PLAN = { title: 'Ship it', tasks: [{ title: 'Build state', tier: 'careful' }, { title: 'Draw the bar' }] }

const BAND = {
  plugin: 'isaya-progress',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} },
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

test('no build: the bar is not drawn', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', text: 'Panel' })).toBeUndefined()
  await ui.unmount()
})

test('a progress report draws the bar on the terminal and the desktop, and ✕ hides it', async ($, on) => {
  const clock = world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })

  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await term.find({ type: 'Text', text: 'Tasks 0/2' })).toBeDefined()
  expect(await term.find({ type: 'Button', text: 'Panel' })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await desk.find({ type: 'Svg' })).toBeDefined()
  expect(await desk.find({ type: 'Button', text: 'Panel' })).toBeDefined()
  await desk.press({ key: 'close' })
  await clock.settle()
  expect(await desk.find({ type: 'Button', text: 'Panel' })).toBeUndefined()
  await desk.unmount()
})

test('a running helper: the bar still draws on both surfaces, with its ember (the engine checks every prop)', async ($, on) => {
  world(on)
  on('agent.spawn', (_, e) => ({ model: 'claude-sonnet-5-5', agentId: e.description }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__isaya-progress__progress', ...PLAN })
  await $.agent.spawn({ tool_use_id: 't1', prompt: 'p', description: 'Build state', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' as const }, parentModel: 'claude-opus-5-5' } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Button', text: 'Panel' })).toBeDefined()
    if (surface === 'desktop') expect(await ui.find({ type: 'Svg', alt: 'Helper sonnet, careful' })).toBeDefined()
    await ui.unmount()
  }
})
