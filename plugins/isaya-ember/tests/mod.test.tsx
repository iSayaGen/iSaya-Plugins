// Engine-kit tests: run by `claude plugin test .` (engine.test.mjs runs it
// from `node --test tests`). The engine loads the mod from this folder; the
// test's own hooks sit beneath the mod and stand for the engine.
// Named *.test.tsx on purpose: Node ignores .tsx, and this runner ignores .mjs.
import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-11T16:00:00Z')

/** What the band's render needs beneath it: a clock, a store, a session id and model. */
function world(on: Parameters<typeof mock.store>[0]) {
  mock.clock(on, { now: NOW })
  mock.store(on, {})
  on('session.id', () => ({ value: 'sid-t' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
}

const BAND = {
  plugin: 'isaya-ember',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const WINDOWS = [
  { kind: 'seven_day', percentUsed: 40 },
  { kind: 'five_hour', percentUsed: 12, resetsAt: '2026-11-11T20:00:00Z' },
]

test('session.start registers the usage and keepwarm tools and /isaya-ember', async ($, on) => {
  const tools: string[] = []
  const commands: string[] = []
  on('tool.register', (_, e) => {
    tools.push(e.name)
    return { value: { tool: `mcp__isaya-ember__${e.name}` } }
  })
  on('command.register', (_, e) => {
    commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: WINDOWS } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  world(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(tools).toEqual(['usage', 'keepwarm'])
  expect(commands).toEqual(['isaya-ember'])
})

test('the band draws the card, keeps what is beneath, and has no dev badge', async ($, on) => {
  on('tool.register', (_, e) => ({ value: { tool: `mcp__isaya-ember__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000 }, rateLimits: [] } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  world(on)
  // Beneath the mod: another band's row (or the engine's empty band).
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return Text({ children: ['beneath'] })
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: 'EMBER' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ISAYA DEV/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'beneath' })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: 'Show' })).toBeDefined()
    await ui.unmount()
  }
})

test('surface check: the terminal gets the text mascot (no Svg), the desktop gets Svg', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))

  // The terminal's table has an Svg stub (it draws an empty Box), so the band
  // must decide by e.surface. The ▲ stand-in proves the terminal path ran.
  const term = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await term.find({ type: 'Svg' })).toBeUndefined()
  expect(await term.find({ type: 'Text', text: '▲' })).toBeDefined()
  await term.press({ key: 'show' }) // Show on the terminal: the compact list, not the SVG card
  expect(await term.find({ type: 'Button', text: 'Hide' })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /keepwarm/ })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await desk.find({ type: 'Svg' })).toBeDefined()
  expect(await desk.find({ type: 'Text', text: '▲' })).toBeUndefined()
  await desk.unmount()
})

test('a session.measure with new windows shows 5H and 7D left', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure({ context: { window: 200000 }, rateLimits: WINDOWS, changed: ['rateLimits'] })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: '88% left' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '60% left' })).toBeDefined()
  await ui.unmount()
})

test('Show opens the detail columns and Hide closes them', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ context: { window: 200000 }, rateLimits: WINDOWS, changed: ['rateLimits'] })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', text: 'Show' })).toBeDefined()
  await ui.press({ key: 'show' })
  expect(await ui.find({ type: 'Button', text: 'Hide' })).toBeDefined() // the card is one Svg under the top row
  await ui.press({ key: 'show' })
  expect(await ui.find({ type: 'Button', text: 'Show' })).toBeDefined()
  await ui.unmount()
})

test('the usage tool answers JSON text, from the main session and a subagent', async ($, on) => {
  world(on)
  on('ui.render', ($, e) => $.ui.resolve(e).Box({}))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ context: { window: 200000 }, rateLimits: WINDOWS, changed: ['rateLimits'] })

  const main = await $.tool.call({ tool: 'mcp__isaya-ember__usage' })
  expect(typeof main.result).toBe('string')
  const r = JSON.parse(main.result as string)
  expect(r.fiveHour.percentLeft).toBe(88)
  expect(r.cache.state).toBe('none')
  expect(r.keepwarm.state).toBe('off')
  expect(r.newSessionDefault).toBe('off')

  const sub = await $.tool.call({ tool: 'mcp__isaya-ember__usage', agentId: 'agent-1' })
  expect(sub.result).toBe(main.result)
})

test('the keepwarm tool: a subagent is denied; main asking for on is refused person-only (decision 0005)', async ($, on) => {
  world(on)
  const sub = await $.tool.call({ tool: 'mcp__isaya-ember__keepwarm', state: 'off', agentId: 'agent-1' })
  expect(sub.deny).toBeDefined()
  const main = await $.tool.call({ tool: 'mcp__isaya-ember__keepwarm', state: 'on' })
  const r = JSON.parse(main.result as string)
  expect(r.refused).toBe('person-only')
  expect(r.message).toMatch(/isaya-ember warm/)
})

test('/isaya-ember: help, default on, status', async ($, on) => {
  world(on)
  const run = (args: string) =>
    $.command.run({ command: 'isaya-ember', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect((await run('')).text).toMatch(/^\/isaya-ember options:/)
  expect((await run('default on')).text).toBe('New sessions now start with keepwarm on. Running sessions keep their own switch.')
  expect((await run('status')).text).toMatch(/New sessions: keepwarm on$/)
})
