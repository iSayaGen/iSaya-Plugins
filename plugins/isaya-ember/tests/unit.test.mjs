// Node tests for the hooks modules (Node strips their TypeScript types).
// No engine here: a small fake `$` stands in for it. The engine's own
// loader and kit run in mod.test.tsx (through engine.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { register } from '../hooks/register.ts'
import { bandText, renderBand } from '../hooks/band.ts'
import { HELP_TEXT, normalize, onCommand } from '../hooks/command.ts'
import { onUsageCall, USAGE_TOOL } from '../hooks/tools.ts'
import { findWindow, onMeasure, percentLeft } from '../hooks/usage.ts'
import { readWindows, writeWindows } from '../hooks/state.ts'
import { SHIPPED_DEFAULT } from '../hooks/state.ts'

const FIVE = { kind: 'five_hour', percentUsed: 12.4, resetsAt: '2026-11-11T20:00:00Z' }
const SEVEN = { kind: 'seven_day', percentUsed: 40 }

/** A fake engine: $.state in memory, recorded registrations, plain-object elements. */
function fakeEngine({ rateLimits = [], now = Date.parse('2026-11-11T16:00:00Z') } = {}) {
  const state = new Map()
  const store = new Map()
  const registered = []
  const $ = {
    clock: { now: async () => now, every: () => ({ cancel: () => {} }) },
    store: {
      get: async key => store.get(key),
      set: async (key, value) => void store.set(key, JSON.parse(JSON.stringify(value))),
      delete: async key => void store.delete(key),
      keys: async () => [...store.keys()],
    },
    state: {
      get: async ref => ({ value: state.get(`${ref.plugin}.${ref.key}`), version: 0 }),
      set: async (ref, value) => {
        state.set(`${ref.plugin}.${ref.key}`, value)
        return { isSet: true, version: 1 }
      },
    },
    session: {
      id: async () => 'sid-a',
      usage: async () => ({ startedAt: 0, context: { window: 200000 }, rateLimits }),
    },
    tool: {
      register: async spec => {
        registered.push(['tool', spec.name])
        return { tool: `mcp__isaya-ember__${spec.name}` }
      },
    },
    command: {
      register: async spec => {
        registered.push(['command', spec.name])
        return { command: spec.name }
      },
    },
    ui: {
      resolve: () => ({
        Box: props => ({ type: 'Box', props }),
        Text: props => ({ type: 'Text', props }),
        Button: props => ({ type: 'Button', props }),
      }),
      invalidate: () => {},
      toast: () => {},
    },
  }
  return { $, state, store, registered }
}

/** All strings in a tree, in order, joined by one space. */
function textOf(node) {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  return (node.props?.children ?? []).map(textOf).filter(Boolean).join(' ')
}

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80 }

test('percent left is a whole number from 0 to 100', () => {
  assert.equal(percentLeft(FIVE), 88)
  assert.equal(percentLeft({ kind: 'five_hour', percentUsed: 0 }), 100)
  assert.equal(percentLeft({ kind: 'spend_limit', percentUsed: 130 }), 0)
})

test('findWindow picks the kind asked for', () => {
  assert.equal(findWindow([SEVEN, FIVE], 'five_hour'), FIVE)
  assert.equal(findWindow([SEVEN], 'five_hour'), undefined)
})

test('band text: the windows as one plain line', () => {
  assert.equal(bandText([]), '')
  assert.equal(bandText([SEVEN, FIVE]), '5H 88% left · 7D 60% left')
})

test('state keeps plain copies of the windows', async () => {
  const { $ } = fakeEngine()
  assert.deepEqual(await readWindows($), [])
  await writeWindows($, [FIVE, SEVEN])
  assert.deepEqual(await readWindows($), [FIVE, SEVEN])
})

test('session.measure writes windows only when they changed', async () => {
  const { $ } = fakeEngine()
  const next = async e => ({ changed: e.changed })
  await onMeasure($, { changed: ['context'], rateLimits: [FIVE], context: { window: 1 } }, next)
  assert.deepEqual(await readWindows($), [])
  await onMeasure($, { changed: ['rateLimits'], rateLimits: [FIVE], context: { window: 1 } }, next)
  assert.deepEqual(await readWindows($), [FIVE])
})

// ------------------------------------- windows kept across a reload or restart

test('a reading is also kept in $.store; an empty one never overwrites it', async () => {
  const { $, store } = fakeEngine()
  const next = async e => ({ changed: e.changed })
  await onMeasure($, { changed: ['rateLimits'], rateLimits: [FIVE, SEVEN], context: { window: 1 } }, next)
  assert.deepEqual(store.get('windows'), [FIVE, SEVEN])
  await onMeasure($, { changed: ['rateLimits'], rateLimits: [], context: { window: 1 } }, next)
  assert.deepEqual(store.get('windows'), [FIVE, SEVEN])
})

test('after a reload (empty $.state) the band shows the stored windows, not "no window yet"', async () => {
  const { gatherInput } = await import('../hooks/band.ts')
  const { $, store } = fakeEngine()
  store.set('windows', [FIVE, SEVEN])
  const input = await gatherInput($, Date.parse('2026-11-11T16:00:00Z'))
  assert.deepEqual(input.windows, [FIVE, SEVEN])
})

test('display fallback: own windows win; malformed stored entries are dropped; keepwarm never sees the stored copy', async () => {
  const { readWindowsForDisplay, parseStoredWindows } = await import('../hooks/state.ts')
  const { $, store } = fakeEngine()
  store.set('windows', [SEVEN])
  await writeWindows($, [FIVE])
  assert.deepEqual(await readWindowsForDisplay($), [FIVE])
  const fresh = fakeEngine()
  fresh.store.set('windows', [SEVEN])
  assert.deepEqual(await readWindows(fresh.$), [])
  assert.deepEqual(parseStoredWindows('x'), [])
  assert.deepEqual(parseStoredWindows([{ kind: 'five_hour' }, null, { kind: 'seven_day', percentUsed: 40 }]), [SEVEN])
})

test('a stored window whose reset has passed still reads as "no window yet"', async () => {
  const { windowView } = await import('../hooks/windows.ts')
  const { readWindowsForDisplay } = await import('../hooks/state.ts')
  const { $, store } = fakeEngine()
  store.set('windows', [FIVE])
  const list = await readWindowsForDisplay($)
  assert.equal(windowView(list, 'five_hour', Date.parse('2026-11-11T21:00:00Z')).state, 'none')
  assert.equal(windowView(list, 'five_hour', Date.parse('2026-11-11T16:00:00Z')).state, 'open')
})

test('the command folds its option; no option or an unknown one shows the help', async () => {
  assert.equal(normalize('  Warm   OFF '), 'warm off')
  const { $ } = fakeEngine()
  assert.deepEqual(await onCommand($, { command: 'isaya-ember', args: '' }), { text: HELP_TEXT })
  const unknown = await onCommand($, { command: 'isaya-ember', args: 'hot' })
  assert.equal(unknown.text, `Unknown option: hot
${HELP_TEXT}`)
})

test('the usage tool answers JSON text', async () => {
  const { $ } = fakeEngine()
  await writeWindows($, [FIVE, SEVEN])
  assert.equal(USAGE_TOOL, 'mcp__isaya-ember__usage')
  const ran = await onUsageCall($, { tool: USAGE_TOOL, tool_use_id: 't1' })
  assert.equal(typeof ran.result, 'string')
  assert.equal(JSON.parse(ran.result).fiveHour.percentLeft, 88)
})

test('keepwarm ships off (decision 0001)', () => {
  assert.equal(SHIPPED_DEFAULT, 'off')
})

test('loader check: register wires every hook, and they run with a fake $', async () => {
  const hooks = []
  const on = (event, a, b) => {
    hooks.push({ event, matcher: b ? a : undefined, hook: b ?? a })
    return { catch: () => undefined }
  }
  register(on, {})
  assert.deepEqual(
    hooks.map(h => [h.event, h.matcher]),
    [
      ['session.start', undefined],
      // The guard before the tool hooks: registrations nest first outermost, so it sees the keepwarm tool too.
      ['tool.call', undefined],
      ['agent.spawn', undefined],
      ['session.measure', undefined],
      ['ui.render', { component: 'AbovePrompt' }],
      ['tool.call', { tool: 'mcp__isaya-ember__usage' }],
      ['tool.call', { tool: 'mcp__isaya-ember__keepwarm' }],
      ['command.run', { command: 'isaya-ember' }],
      ['classic.SessionStart', undefined],
      ['turn.step', undefined],
      ['session.compact', undefined],
      ['turn.complete', undefined],
      ['session.end', undefined],
    ],
  )

  // session.start registers the tool and the command, and pulls the windows.
  const { $, registered } = fakeEngine({ rateLimits: [FIVE, SEVEN] })
  const start = hooks.find(h => h.event === 'session.start').hook
  assert.deepEqual(await start($, { cwd: '.', surface: 'terminal', isInteractive: true }, async e => ({ cwd: e.cwd })), { cwd: '.' })
  assert.deepEqual(registered, [['tool', 'usage'], ['tool', 'keepwarm'], ['command', 'isaya-ember']])

  // The band keeps what is beneath and adds its row.
  const beneath = { type: 'Text', props: { children: ['beneath'] } }
  const tree = await renderBand($, { component: 'AbovePrompt', surface: 'terminal', props: BAND_PROPS }, async () => beneath)
  assert.equal(tree.type, 'Box')
  assert.equal(tree.props.children[0], beneath)
  assert.match(textOf(tree.props.children[1]), /EMBER.*7D.*60% left.*5H.*88% left/)

  // Nothing beneath: our row alone, no empty child.
  const alone = await renderBand($, { component: 'AbovePrompt', surface: 'terminal', props: BAND_PROPS }, async () => undefined)
  assert.equal(alone.props.children.length, 1)

  // A survey keeps the band to itself.
  const survey = await renderBand($, { component: 'AbovePrompt', surface: 'terminal', props: { ...BAND_PROPS, hasSurvey: true } }, async () => beneath)
  assert.equal(survey, beneath)
})
