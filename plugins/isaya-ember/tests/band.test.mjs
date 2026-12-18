// Node tests for the band (hooks/band.ts, hooks/mascot.ts): the row text in
// each state, the pills, Show/Hide, both cold looks, the tick. A fake `$` and
// plain-object elements stand in for the engine; the engine's own band test
// runs in mod.test.tsx.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COLORS, drawBand, KEEPWARM_COLS, keepwarmText, renderBand, startBandClock, stopBandClock, TICK_MS } from '../hooks/band.ts'
import { bandModel } from '../hooks/view.ts'
import { BLUE_GRID, gridFor, mascotSvg, standIn, WARM_GRID } from '../hooks/mascot.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60_000
const FIVE = { kind: 'five_hour', percentUsed: 4, resetsAt: '2026-11-11T20:00:00Z' }
const SEVEN = { kind: 'seven_day', percentUsed: 59, resetsAt: '2026-11-14T16:00:00Z' }
const SID = 'sid-a'
const facts = (over = {}) => ({
  sid: SID,
  lastRequestAt: NOW - 7 * MIN,
  cacheReadTokens: 240_000,
  cacheWriteTokens: 5_000,
  inputTokens: 0,
  model: 'claude-opus-5-5',
  contextWindow: 1_000_000,
  ...over,
})
const model = (over = {}) => bandModel({ sid: SID, windows: [SEVEN, FIVE], cache: facts(), model: 'claude-opus-5-5', utcOffsetMin: 0, ...over }, NOW)

// Plain-object elements. `desktop` adds Svg, as the desktop's table has.
const terminalUi = {
  Box: props => ({ type: 'Box', props }),
  Text: props => ({ type: 'Text', props }),
  Button: props => ({ type: 'Button', props }),
}
const desktopUi = { ...terminalUi, Svg: props => ({ type: 'Svg', props }) }

const textOf = node => {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return ''
  return (node.props?.children ?? []).map(textOf).filter(Boolean).join(' ')
}
const find = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const k of node.props?.children ?? []) find(k, pred, out)
  return out
}
const draw = (m, o = {}, ui = terminalUi) =>
  drawBand(ui, m, { show: false, cols: 100, onKeepwarm: async () => {}, onShow: async () => {}, ...o })
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }
const flat = tree => textOf(tree).replace(/\s+/g, ' ')

test('warm: one row with EMBER, both meters, Ember + WARM with minutes left, Show', () => {
  const t = flat(draw(model()))
  assert.match(t, /EMBER 7D .* 41% left · 3d 0h/)
  assert.match(t, /5H .* 96% left · 4h 0m/)
  assert.match(t, /▲ WARM 53m left/)
  assert.doesNotMatch(t, /KEEPWARM/) // folded: no keepwarm control, it lives in Show
  assert.equal(find(draw(model()), n => n.type === 'Button' && n.props.key === 'show')[0].props.label, 'Show')
})

test('cold with a known model: COLD pill and the next-send estimate', () => {
  const t = flat(draw(model({ cache: facts({ lastRequestAt: NOW - 90 * MIN }) })))
  assert.match(t, /▲ COLD next send ≈ \$[\d.]+ est\./)
})

test('cold with an unknown model: next send ≈ ? est.', () => {
  const t = flat(draw(model({ model: 'mystery-9', cache: facts({ model: 'mystery-9', lastRequestAt: NOW - 90 * MIN }) })))
  assert.match(t, /COLD next send ≈ \? est\./)
})

test('5H low: LOW mark in the rose colour', () => {
  const m = model({ windows: [SEVEN, { ...FIVE, percentUsed: 91 }] })
  const tree = draw(m)
  assert.match(flat(tree), /9% left LOW/)
  assert.ok(find(tree, n => n.type === 'Text' && n.props.color === COLORS.low).length >= 2)
})

test('no 5H window: "no window yet", the keepwarm dot is not a button', () => {
  const tree = draw(model({ windows: [SEVEN], fiveResetAt: undefined }))
  assert.match(flat(tree), /5H .* no window yet/)
  assert.equal(find(tree, n => n.type === 'Button' && n.props.key === 'keepwarm').length, 0)
})

test('new session: nothing cached yet', () => {
  const tree = draw(model({ cache: undefined }))
  assert.match(flat(tree), /nothing cached yet/)
})

test('keepwarm: folded row unchanged; in Show a red KEEPWARM ON tag (grey OFF) above Turn off / Turn on', () => {
  const on = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 4 * 60 * MIN } })
  const btnOf = (tree) => find(tree, n => n.type === 'Button' && n.props.key === 'keepwarm')
  assert.equal(btnOf(draw(on)).length, 0)
  assert.equal(flat(draw(on)), flat(draw(model())))
  const chipOf = (tree) => find(tree, n => n.type === 'Svg' && n.props.alt === 'WARM')[0].props
  assert.doesNotMatch(chipOf(draw(on, {}, desktopUi)).source, /stroke=/) // no ring on the chip
  const openOn = draw(on, { show: true }, desktopUi)
  assert.equal(btnOf(openOn)[0].props.label, 'Turn off')
  assert.equal(btnOf(openOn)[0].props.variant, undefined)
  const tagOn = find(openOn, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM ON')[0]
  assert.match(tagOn.props.source, new RegExp(COLORS.warm))
  const openOff = draw(model(), { show: true }, desktopUi)
  assert.equal(btnOf(openOff)[0].props.label, 'Turn on')
  assert.ok(find(openOff, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM OFF')[0])
  // off and the cache already cold: a blue COLD tag instead
  const openCold = draw(model({ cache: facts({ lastRequestAt: NOW - 90 * MIN }) }), { show: true }, desktopUi)
  const tagCold = find(openCold, n => n.type === 'Svg' && n.props.alt === 'COLD' && /KEEPWARM|COLD/.test(n.props.source))
  assert.ok(tagCold.length >= 2) // the row's COLD chip and the tag
  assert.equal(find(openCold, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM OFF').length, 0)
  assert.match(tagCold[tagCold.length - 1].props.source, new RegExp(COLORS.cold))
  assert.equal(btnOf(draw(model({ windows: [SEVEN], fiveResetAt: undefined }), { show: true }, desktopUi)).length, 0)
})

test('the one-row band tightens its spacing as the window narrows', async () => {
  const { rowSpacing } = await import('../hooks/band.ts')
  assert.deepEqual(rowSpacing(110), { after: 3, cells: 10 })
  assert.deepEqual(rowSpacing(92), { after: 2, cells: 10 })
  assert.deepEqual(rowSpacing(80), { after: 1, cells: 8 })
  const margins = find(draw(model(), { cols: 80 }), n => n.type === 'Box' && typeof n.props.marginRight === 'number').map(n => n.props.marginRight)
  assert.ok(margins.every(m => m <= 1))
})

test('desktop Show: the switch sits in the card row (no extra row, nothing past the band), card height unchanged', () => {
  const open = draw(model(), { show: true }, desktopUi)
  assert.equal(open.props.children.length, 2) // top row + the card row, nothing else
  const cardRow = find(open, n => n.type === 'Box' && n.props.key === 'card')[0]
  const side = find(cardRow, n => n.type === 'Box' && n.props.key === 'keepwarm-side')[0]
  assert.ok(side, 'switch beside the card')
  const card = find(open, n => n.type === 'Svg' && /^(Warm|Cold)/.test(n.props.alt))[0]
  assert.equal(card.props.width, undefined) // no fixed width: it shrinks to the slot if needed
  const w = Number(/width="(\d+)"/.exec(card.props.source)[1])
  assert.equal(KEEPWARM_COLS, 15) // room for [8h ✓] [Turn off]
  assert.equal(w + KEEPWARM_COLS * 12, (100 + 5) * 12) // card + switch = the band's width
  assert.match(card.props.source, /height="122"/)
})

test('Show keeps the top row (Ember stays), adds the details and keepwarm; Hide label when open', () => {
  const closed = draw(model())
  assert.equal(find(closed, n => n.type === 'Button' && n.props.key === 'show')[0].props.label, 'Show')
  assert.doesNotMatch(flat(closed), /IN CACHE/)
  const open = draw(model(), { show: true, windowTokens: 1_000_000 })
  assert.equal(find(open, n => n.type === 'Button' && n.props.key === 'show')[0].props.label, 'Hide')
  const t = flat(open)
  assert.match(t, /▲ WARM 53m left/) // the top row keeps Ember and WARM
  assert.match(t, /IDLE 7m .* cold in 53m/)
  assert.match(t, /IN CACHE 245k tokens · 25% of the 1M context/)
  assert.match(t, /NEXT MESSAGE · CACHED · EST\./)
  assert.match(t, /Opus \$[\d.]+ \(you\)/)
  assert.match(t, /keepwarm off/)
  assert.doesNotMatch(t, /THIS SESSION/) // no heading: the cheatsheet explains keepwarm
})

test('desktop Show draws one card (SVG) sized to the band, with the three zones', () => {
  const open = draw(model(), { show: true, windowTokens: 1_000_000 }, desktopUi)
  const card = find(open, n => n.type === 'Svg' && /^(Warm|Cold|Nothing)/.test(n.props.alt))[0]
  assert.ok(card, 'card drawn')
  assert.equal(Number(/width="(\d+)"/.exec(card.props.source)[1]), (100 + 5 - KEEPWARM_COLS) * 12)
  assert.match(card.props.source, /IDLE/)
  assert.match(card.props.source, /IN CACHE/)
  assert.match(card.props.source, /NEXT MESSAGE COSTS, CACHED · EST\./)
  assert.match(card.props.source, />YOU</)
  // narrower band: zones stacked, taller card
  const narrow = find(draw(model(), { show: true, cols: 50 }, desktopUi), n => n.type === 'Svg' && /^(Warm|Cold)/.test(n.props.alt))[0]
  const h = src => Number(/height="(\d+)"/.exec(src)[1])
  assert.ok(h(narrow.props.source) > h(card.props.source))
})

test('Show with no cache and with keepwarm on and no window', () => {
  const none = flat(draw(model({ cache: undefined }), { show: true }))
  assert.match(none, /IDLE nothing cached yet/)
  const nowin = flat(draw(model({ windows: [SEVEN] }), { show: true }))
  assert.match(nowin, /keepwarm: no 5H window yet/)
  const on = flat(draw(model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 4 * 60 * MIN } }), { show: true }))
  assert.match(on, /on until 20:00/)
  assert.match(on, /0 of \? pings/)
  const onTree = draw(model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 4 * 60 * MIN } }), { show: true })
  assert.equal(find(onTree, n => n.type === 'Button' && n.props.key === 'keepwarm').length, 1)
})

test('narrow terminal: it still draws, dots never exceed the width', () => {
  const tree = draw(model(), { show: true, cols: 30 })
  assert.ok(find(tree, n => n.type === 'Box').length > 5)
  for (const n of find(tree, n => n.type === 'Text' && /^●+$/.test(n.props.children[0]))) {
    assert.ok(n.props.children[0].length <= 30)
  }
})

test('terminal mascot is a one-character stand-in; desktop draws Svg', () => {
  assert.deepEqual(standIn(true).char, '▲')
  assert.deepEqual(standIn(false), { char: '▲', color: '#4f9fd6' })
  const term = draw(model())
  assert.equal(find(term, n => n.type === 'Svg').length, 0)
  const desk = draw(model(), {}, desktopUi)
  const svgs = find(desk, n => n.type === 'Svg' && /^Ember/.test(n.props.alt))
  assert.equal(svgs.length, 1)
  assert.match(svgs[0].props.source, /^<svg /)
  assert.ok(svgs[0].props.alt.length > 0)
  assert.equal(svgs[0].props.width, 12 * 2.2)
})

test('the real terminal table carries an Svg stub: with surface "terminal" the band still draws text', () => {
  // As on Claude Code 2.1.302: the terminal's Svg draws an empty Box.
  const realTerminalUi = { ...terminalUi, Svg: () => ({ type: 'Box', props: { flexDirection: 'column', children: [] } }) }
  const warm = draw(model(), { surface: 'terminal' }, realTerminalUi)
  assert.match(flat(warm), /▲ WARM 53m left/)
  const cold = draw(model({ cache: facts({ lastRequestAt: NOW - 90 * MIN }) }), { surface: 'terminal' }, realTerminalUi)
  assert.match(flat(cold), /▲ COLD next send/)
  const open = draw(model(), { surface: 'terminal', show: true }, realTerminalUi)
  assert.match(flat(open), /keepwarm/) // the compact list, not the SVG card
  // The desktop and mobile surfaces still draw Svg.
  for (const surface of ['desktop', 'mobile']) assert.ok(find(draw(model(), { surface }, desktopUi), n => n.type === 'Svg').length > 0, surface)
})

test('cold draws the blue Ember with closed eyes; warm the orange flame', () => {
  const cold = model({ cache: facts({ lastRequestAt: NOW - 90 * MIN }) })
  const blue = find(draw(cold, {}, desktopUi), n => n.type === 'Svg')[0].props.source
  assert.match(blue, /#4f9fd6/)
  assert.match(blue, /#bfe6ff/)
  assert.match(blue, /height="0.4"/)
  assert.doesNotMatch(blue, /#ff6a2b/)
  const warm = mascotSvg('warm')
  assert.match(warm, /#ff6a2b/)
  assert.match(warm, /#ffd36e/)
  assert.match(warm, /prefers-reduced-motion/)
})

test('mascot grids have the agreed sizes', () => {
  for (const g of [WARM_GRID, BLUE_GRID]) {
    assert.equal(g.length, 10)
    assert.ok(g.every(r => r.length === 12))
  }
  assert.equal(gridFor('blue'), BLUE_GRID)
  assert.match(mascotSvg('blue', 2), /width="24"/)
})

// ---------------------------------------------------------- wired to a fake $

function engine({ rateLimits = [SEVEN, FIVE], surface = 'terminal' } = {}) {
  const state = new Map()
  const store = new Map()
  const toasts = []
  const every = []
  const $ = {
    clock: { now: async () => NOW, every: (ms, fn) => { const h = { ms, fn, cancelled: false, cancel() { h.cancelled = true } }; every.push(h); return h } },
    store: {
      get: async k => store.get(k),
      set: async (k, v) => void store.set(k, JSON.parse(JSON.stringify(v))),
      delete: async k => void store.delete(k),
    },
    state: {
      get: async ref => ({ value: state.get(ref.key), version: 0 }),
      set: async (ref, v) => { state.set(ref.key, v); return { isSet: true, version: 1 } },
    },
    session: { id: async () => SID, model: async () => 'claude-opus-5-5', usage: async () => ({ startedAt: 0, context: { window: 1 }, rateLimits }) },
    ui: { surface, resolve: () => (surface === 'desktop' ? desktopUi : terminalUi), toast: t => toasts.push(t), invalidate: () => {} },
  }
  state.set('windows', rateLimits)
  return { $, state, store, toasts, every }
}
const PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80 }
// The event's surface matches the table the fake hands out (`$.ui.surface` is the fake's own field).
const mount = ($, props = PROPS) => renderBand($, { component: 'AbovePrompt', surface: $.ui.surface, props }, async () => undefined)

test('pressing the keepwarm button flips this session\'s switch (fresh read each press)', async () => {
  const { $, store } = engine()
  let tree = await mount($)
  find(tree, n => n.type === 'Button' && n.props.key === 'show')[0].props.onPress(); await settle()
  tree = await mount($)
  const press = async () => { find(tree, n => n.type === 'Button' && n.props.key === 'keepwarm')[0].props.onPress(); await settle() }
  await press()
  assert.ok(store.get(`switch:${SID}`)?.armedUntil > NOW)
  tree = await mount($)
  assert.match(flat(tree), /keepwarm on until/)
  await press() // the old closure still reads the live value and turns it off
  assert.equal(store.get(`switch:${SID}`), undefined)
})

test('a refused keepwarm press (no window) toasts and changes nothing', async () => {
  const { $, store, toasts } = engine({ rateLimits: [SEVEN] })
  const { pressKeepwarm } = await import('../hooks/band.ts')
  await pressKeepwarm($)
  assert.equal(store.get(`switch:${SID}`), undefined)
  assert.equal(toasts.length, 1)
})

test('Show/Hide is kept in state and works both ways', async () => {
  const { $, state } = engine()
  let tree = await mount($)
  assert.doesNotMatch(flat(tree), /IN CACHE/)
  const press = async () => { find(tree, n => n.type === 'Button' && n.props.key === 'show')[0].props.onPress(); await settle() }
  await press()
  assert.equal(state.get('show'), true)
  tree = await mount($)
  assert.equal(find(tree, n => n.type === 'Button' && n.props.key === 'show')[0].props.label, 'Hide')
  await press()
  assert.equal(state.get('show'), false)
  tree = await mount($)
  assert.equal(find(tree, n => n.type === 'Button' && n.props.key === 'show')[0].props.label, 'Show')
})

test('a survey passes through; what is beneath is kept first', async () => {
  const { $ } = engine()
  const beneath = { type: 'Text', props: { children: ['beneath'] } }
  const survey = await renderBand($, { component: 'AbovePrompt', surface: 'terminal', props: { ...PROPS, hasSurvey: true } }, async () => beneath)
  assert.equal(survey, beneath)
  const both = await renderBand($, { component: 'AbovePrompt', surface: 'terminal', props: PROPS }, async () => beneath)
  assert.equal(both.props.children[0], beneath)
  assert.equal(both.props.children.length, 2)
})

test('the redraw tick runs every 30 s, replaces an old one and stops', () => {
  const { $, every } = engine()
  assert.equal(TICK_MS, 30_000)
  startBandClock($)
  assert.equal(every[0].ms, 30_000)
  startBandClock($)
  assert.equal(every[0].cancelled, true)
  assert.equal(every[1].cancelled, false)
  stopBandClock()
  assert.equal(every[1].cancelled, true)
})

test('the temporary ISAYA DEV badge is gone', async () => {
  const { $ } = engine()
  assert.doesNotMatch(flat(await mount($)), /ISAYA DEV|◆/)
})

test('layout by width: wide one row, stacked blocks, tight two rows', () => {
  const rowsOf = tree => tree.props.children.length
  assert.equal(rowsOf(draw(model(), { cols: 100 })), 1)
  const stacked = draw(model(), { cols: 60 })
  assert.equal(rowsOf(stacked), 1)
  assert.match(flat(stacked), /resets 3d 0h/)
  assert.equal(rowsOf(draw(model(), { cols: 30 })), 2)
  // no gap props anywhere in the folded row (a gap is a whole 12 px column on the desktop)
  assert.equal(find(draw(model(), { cols: 100 }, desktopUi), n => n.type === 'Box' && (n.props.gap || n.props.columnGap)).length, 0)
})

test('price stacks use an absolute scale: cheap cached sends light one row, a big cold send fills more', async () => {
  const { priceRows } = await import('../hooks/card.ts')
  assert.equal(priceRows(0), 0)
  assert.equal(priceRows(0.01), 1)
  assert.ok(priceRows(0.05) >= 2)
  assert.equal(priceRows(5), 6)
  const warm = draw(model(), { show: true }, desktopUi)
  const src = find(warm, n => n.type === 'Svg' && /^Warm/.test(n.props.alt))[0].props.source
  // most of each 3x6 stack stays empty when every price is a few cents
  const empty = (src.match(/fill="#4a4844"/g) || []).length
  assert.ok(empty > 40)
})

test('cache grid fills the top row first, then the second', async () => {
  const { cardSvg } = await import('../hooks/card.ts')
  const m = model()
  const src = cardSvg(m.cache, m.costs, 1200, 1_000_000).source
  // the lit dots (warm tint) all sit on the first grid row while the share is under half
  const lit = [...src.matchAll(/<circle cx="[\d.]+" cy="([\d.]+)" r="2.8" fill="#d0605e"\/>/g)].map(x => x[1])
  assert.ok(lit.length > 0)
  const rows = new Set(lit)
  assert.ok(rows.size <= 2) // idle track + first cache row, never the second cache row
})

// ------------------------------------------------------------ 8h mode (task 9)

const btnByKey = (tree, key) => find(tree, n => n.type === 'Button' && n.props.key === key)
const tagOf = tree => find(tree, n => n.type === 'Svg' && /^KEEPWARM|^COLD$/.test(n.props.alt) && n.props.alt !== 'COLD').map(n => n.props.alt)
const countdownOf = tree => {
  const top = find(tree, n => n.type === 'Box' && n.props.key === 'keepwarm-top')[0]
  return top ? find(top, n => n.type === 'Svg').flatMap(n => [...n.props.source.matchAll(/>→(\d\d:\d\d)</g)].map(m => m[1])) : []
}

test('countdown text h:mm: rounded down, never negative', async () => {
  const { formatHm } = await import('../hooks/view.ts')
  assert.equal(formatHm(7 * 60 * MIN + 50 * MIN + 59_000), '7:50')
  assert.equal(formatHm(45 * MIN + 30_000), '0:45')
  assert.equal(formatHm(8 * 60 * MIN), '8:00')
  assert.equal(formatHm(12 * 60 * MIN + 5 * MIN), '12:05')
  assert.equal(formatHm(30_000), '0:00')
  assert.equal(formatHm(-5), '0:00')
})

test('keepwarm slot: countdown, tag and button labels in each state', () => {
  const on = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 3 * 60 * MIN + 50 * MIN }, warmUntil: NOW + 65 * MIN })
  const eight = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 7 * 60 * MIN + 50 * MIN, mode: '8h' }, warmUntil: NOW + 8 * 60 * MIN + 30 * MIN })
  const late = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 45 * MIN + 30_000, mode: '8h' } })
  const off = model()
  assert.equal(on.keepwarm.mode, 'reset')
  assert.equal(on.keepwarm.countdownText, '3:50')
  assert.equal(eight.keepwarm.mode, '8h')
  assert.equal(eight.keepwarm.countdownText, '7:50')
  assert.equal(off.keepwarm.countdownText, undefined)

  const openOn = draw(on, { show: true }, desktopUi)
  assert.deepEqual(countdownOf(openOn), ['17:05']) // when the cache goes cold, not the 5H reset again
  assert.deepEqual(tagOf(openOn), ['KEEPWARM ON'])
  assert.equal(btnByKey(openOn, 'keepwarm-8h')[0].props.label, '8h')
  assert.equal(btnByKey(openOn, 'keepwarm')[0].props.label, 'Turn off')

  const open8 = draw(eight, { show: true }, desktopUi)
  assert.deepEqual(countdownOf(open8), ['00:30'])
  assert.deepEqual(tagOf(open8), ['KEEPWARM 8H'])
  const tag8 = find(open8, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM 8H')[0]
  assert.match(tag8.props.source, new RegExp(COLORS.warm))
  assert.equal(btnByKey(open8, 'keepwarm-8h')[0].props.label, '8h ✓')
  assert.equal(btnByKey(open8, 'keepwarm')[0].props.label, 'Turn off')
  assert.deepEqual(countdownOf(draw(late, { show: true }, desktopUi)), []) // no warmUntil known (no request yet): the tag alone

  const openOff = draw(off, { show: true }, desktopUi)
  assert.deepEqual(countdownOf(openOff), [])
  assert.deepEqual(tagOf(openOff), ['KEEPWARM OFF'])
  assert.equal(btnByKey(openOff, 'keepwarm-8h')[0].props.label, '8h')
  assert.equal(btnByKey(openOff, 'keepwarm')[0].props.label, 'Turn on')
  // off and cold: the blue COLD tag, unchanged
  const cold = draw(model({ cache: facts({ lastRequestAt: NOW - 90 * MIN }) }), { show: true }, desktopUi)
  assert.equal(find(cold, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM OFF').length, 0)
  // no 5H window: nothing in the slot, no 8h button
  assert.equal(btnByKey(draw(model({ windows: [SEVEN], fiveResetAt: undefined }), { show: true }, desktopUi), 'keepwarm-8h').length, 0)
})

test('keepwarm slot in 12h (command only): tag KEEPWARM 12H, the 8h button stays plain "8h", text says 12h', () => {
  const twelve = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 11 * 60 * MIN + 50 * MIN, mode: '12h' }, warmUntil: NOW + 65 * MIN })
  assert.equal(twelve.keepwarm.mode, '12h')
  assert.equal(twelve.keepwarm.countdownText, '11:50')
  const open12 = draw(twelve, { show: true }, desktopUi)
  assert.deepEqual(tagOf(open12), ['KEEPWARM 12H'])
  assert.equal(btnByKey(open12, 'keepwarm-8h')[0].props.label, '8h')
  assert.equal(btnByKey(open12, 'keepwarm')[0].props.label, 'Turn off')
  assert.match(keepwarmText(twelve.keepwarm), /^keepwarm 12h until /)
})

test('keepwarm slot layout: [tag + countdown] above [8h] [Turn off], 15 columns, no gap props, no new row', () => {
  const eight = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 7 * 60 * MIN, mode: '8h' }, warmUntil: NOW + 7 * 60 * MIN + 50 * MIN })
  const open = draw(eight, { show: true }, desktopUi)
  assert.equal(open.props.children.length, 2) // top row + the card row, nothing else
  const side = find(open, n => n.type === 'Box' && n.props.key === 'keepwarm-side')[0]
  assert.equal(side.props.width, 15)
  const [top, spacer, buttons] = side.props.children
  assert.equal(top.props.key, 'keepwarm-top')
  assert.equal(spacer.props.height, 1)
  assert.equal(buttons.props.key, 'keepwarm-buttons')
  assert.equal(buttons.props.flexDirection, 'row')
  // the 8h button first, then Turn off; spaced by a margin, never a gap
  assert.deepEqual(find(buttons, n => n.type === 'Button').map(n => n.props.label), ['8h ✓', 'Turn off'])
  assert.equal(buttons.props.children[0].props.marginRight, 1)
  assert.equal(find(side, n => n.type === 'Box' && (n.props.gap || n.props.columnGap)).length, 0)
  // the countdown is drawn right of the tag in the same picture (pixels, never truncated), with no "left"
  const tag = top.props.children[0]
  assert.equal(tag.props.alt, 'KEEPWARM 8H')
  assert.match(tag.props.source, />→23:50</)
  assert.doesNotMatch(tag.props.source, /left/)
  // the widest tag + countdown fits the 15-column slot (12 px per column)
  const wide = draw(model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 12 * 60 * MIN, mode: '8h' }, warmUntil: NOW + 7 * 60 * MIN + 59 * MIN }), { show: true }, desktopUi)
  const wideTag = find(wide, n => n.type === 'Svg' && n.props.alt === 'KEEPWARM 8H')[0]
  assert.ok(wideTag.props.width <= side.props.width * 12 - 24, `tag ${wideTag.props.width}px`)
})

test('8h: folded row unchanged, card height unchanged; at 74 columns the card stays wide and the cost columns fit', () => {
  const eight = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 7 * 60 * MIN, mode: '8h' } })
  for (const cols of [100, 80, 74, 60, 30]) {
    assert.equal(flat(draw(eight, { cols })), flat(draw(model(), { cols })), `folded ${cols}`)
    assert.equal(btnByKey(draw(eight, { cols }, desktopUi), 'keepwarm-8h').length, 0, `no 8h button folded ${cols}`)
  }
  const cardOf = tree => find(tree, n => n.type === 'Svg' && /^(Warm|Cold)/.test(n.props.alt))[0].props.source
  const h = src => Number(/height="(\d+)"/.exec(src)[1])
  const w = src => Number(/width="(\d+)"/.exec(src)[1])
  assert.equal(h(cardOf(draw(eight, { show: true }, desktopUi))), 122)
  const at74 = cardOf(draw(eight, { show: true, cols: 74 }, desktopUi))
  assert.equal(w(at74), 948 - KEEPWARM_COLS * 12) // 768 px: still the wide card (>= 760)
  assert.equal(h(at74), 122)
  // the four cost columns: evenly spaced, the last one ends inside the card
  const names = [...at74.matchAll(/<text x="([\d.]+)" y="[\d.]+" font-size="10" font-weight="800" fill="[^"]+" letter-spacing="0.8" text-anchor="start">([A-Z]+)<\/text>/g)].map(m => ({ x: Number(m[1]), name: m[2] }))
  assert.equal(names.length, 4)
  const colW = names[1].x - names[0].x
  assert.ok(colW >= 70, `column ${colW} px`)
  assert.ok(names[3].x + (colW - 27) <= w(at74) - 13, 'last cost column inside the card')
})

test('pressing 8h: off → 8h; again → back to the 5H reset cap; with no window → off and a toast', async () => {
  const { $, store, toasts } = engine({ surface: 'desktop' })
  const resetAt = Date.parse(FIVE.resetsAt)
  let tree = await mount($)
  find(tree, n => n.type === 'Button' && n.props.key === 'show')[0].props.onPress(); await settle()
  tree = await mount($)
  btnByKey(tree, 'keepwarm-8h')[0].props.onPress(); await settle()
  assert.deepEqual(store.get(`switch:${SID}`), { armedUntil: NOW + 8 * 60 * MIN, mode: '8h' })
  tree = await mount($)
  assert.equal(btnByKey(tree, 'keepwarm-8h')[0].props.label, '8h ✓')
  btnByKey(tree, 'keepwarm-8h')[0].props.onPress(); await settle()
  assert.deepEqual(store.get(`switch:${SID}`), { armedUntil: resetAt })
  tree = await mount($)
  assert.equal(btnByKey(tree, 'keepwarm-8h')[0].props.label, '8h')
  assert.equal(toasts.length, 0)
  // Turn off in 8h mode stops everything
  btnByKey(tree, 'keepwarm-8h')[0].props.onPress(); await settle()
  tree = await mount($)
  btnByKey(tree, 'keepwarm')[0].props.onPress(); await settle()
  assert.equal(store.get(`switch:${SID}`), undefined)

  // 8h running and no 5H window: the toggle turns it off and says why
  const { pressEightHours } = await import('../hooks/band.ts')
  const nowin = engine({ rateLimits: [SEVEN] })
  nowin.store.set(`switch:${SID}`, { armedUntil: NOW + 8 * 60 * MIN, mode: '8h' })
  await pressEightHours(nowin.$)
  assert.equal(nowin.store.get(`switch:${SID}`), undefined)
  assert.deepEqual(nowin.toasts, ['No 5H window running: keepwarm is off'])
})

test('terminal keepwarm line names 8h mode (review fix)', () => {
  const base = { state: 'on', untilText: '18:40', pillText: '', pingsSent: 1, pingsPlanned: 9, pingDots: 1, pingDotsOf: 5 }
  assert.match(keepwarmText({ ...base, mode: '8h' }), /^keepwarm 8h until 18:40/)
  assert.match(keepwarmText({ ...base, warmUntilText: '19:40' }), / · warm until 19:40$/)
  assert.match(keepwarmText({ ...base, mode: 'reset' }), /^keepwarm on until 18:40/)
})

test('top row WARM time: keepwarm on = until cold with the pings ("5h 10m left"); off = the cache minutes', () => {
  const on = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 4 * 60 * MIN }, warmUntil: NOW + 5 * 60 * MIN + 10 * MIN })
  assert.equal(on.keepwarm.warmLeftText, '5h 10m')
  for (const cols of [120, 80]) {
    assert.match(flat(draw(on, { cols })), /WARM 5h 10m left/, `on ${cols}`)
    assert.match(flat(draw(model(), { cols })), /WARM \d+m left/, `off ${cols}`)
    assert.doesNotMatch(flat(draw(model(), { cols })), /h \d+m left/)
  }
  // on but no request yet (no warmUntil): the cache's own minutes
  const noReq = model({ switch: { sid: SID, state: 'on', armedUntil: NOW + 4 * 60 * MIN } })
  assert.equal(noReq.keepwarm.warmLeftText, undefined)
})

// ------------------------------------- facts kept across a process restart

test('writeCache keeps a copy in $.store under cache:<sid>', async () => {
  const { writeCache } = await import('../hooks/state.ts')
  const { $, store } = engine()
  await writeCache($, facts())
  assert.equal(store.get(`cache:${SID}`).lastRequestAt, NOW - 7 * MIN)
})

test('a new process (no $.state facts) shows the cold estimate from the stored copy', async () => {
  const { gatherInput } = await import('../hooks/band.ts')
  const { $, store } = engine()
  store.set(`cache:${SID}`, facts({ lastRequestAt: NOW - 5 * 60 * MIN }))
  const input = await gatherInput($, NOW)
  assert.equal(input.cache?.sid, SID)
  const m = bandModel(input, NOW)
  assert.equal(m.cache.state, 'cold')
  assert.ok(m.costs.rows.length > 0)
  assert.match(m.cache.nextSendText, /next send ≈ \$/)
})

test('a stored copy of another session or a malformed one is ignored', async () => {
  const { gatherInput } = await import('../hooks/band.ts')
  const other = engine()
  other.store.set(`cache:${SID}`, facts({ sid: 'sid-b' }))
  assert.equal((await gatherInput(other.$, NOW)).cache, undefined)
  const bad = engine()
  bad.store.set(`cache:${SID}`, { sid: SID, lastRequestAt: 'yesterday' })
  assert.equal((await gatherInput(bad.$, NOW)).cache, undefined)
})

test('keepwarm never sees the stored copy (readCache reads $.state only)', async () => {
  const { readCache } = await import('../hooks/state.ts')
  const { $, store } = engine()
  store.set(`cache:${SID}`, facts())
  assert.equal(await readCache($, SID), undefined)
})
