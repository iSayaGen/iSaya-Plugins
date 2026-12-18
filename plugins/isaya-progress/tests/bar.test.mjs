// Node tests for the build bar (hooks/bar.ts): the numbers, the track drawing,
// the row on desktop and terminal, narrow, the hook's compose rules. A fake `$`
// and plain-object elements stand in for the engine; the engine's own mount
// test is bar.test.tsx.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { barModel, clipTitle, COLORS, drawBar, formatElapsed, isEmptyBelow, MAX_CREW, NARROW_AT, onBandRender, textTrack, trackSvg } from '../hooks/bar.ts'
import { DONE_MS } from '../hooks/state.ts'
import { fakeEngine, flush, NOW } from './fake-engine.mjs'

const MIN = 60_000
const tasks = n => Array.from({ length: n }, (_, i) => ({ title: `Task ${i + 1}`, tier: 'medium' }))
const build = (over = {}) => ({
  key: 'b1', title: 'isaya-progress build', total: 6, tasks: tasks(6), phase: 'delegate', accepted: 2,
  finished: false, startedAt: NOW - 27 * MIN, hidden: false, autoOpened: true, panelClosedByPerson: false, ...over,
})
const helper = (i, over = {}) => ({ agentId: `a${i}`, description: `Task ${i + 1}`, taskIndex: i, round: 1, state: 'running', model: 'claude-opus-5-5', startedAt: NOW, ...over })

const terminalUi = { Box: props => ({ type: 'Box', props }), Text: props => ({ type: 'Text', props }), Button: props => ({ type: 'Button', props }) }
const desktopUi = { ...terminalUi, Svg: props => ({ type: 'Svg', props }) }
const textOf = n => (typeof n === 'string' ? n : !n || typeof n !== 'object' ? '' : (n.props?.children ?? []).map(textOf).join(''))
const find = (n, pred, out = []) => {
  if (!n || typeof n !== 'object') return out
  if (pred(n)) out.push(n)
  for (const k of n.props?.children ?? []) find(k, pred, out)
  return out
}
const noop = () => {}
const draw = (m, o = {}, ui = terminalUi) => drawBar(ui, m, { cols: 100, desktop: ui === desktopUi, press: { onPanel: noop, onClose: noop }, ...o })
const model = (b = build(), hs = [], now = NOW) => barModel(b, hs, now)

// ---- pure

test('formatElapsed: minutes, then hours with padded minutes', () => {
  assert.equal(formatElapsed(41 * MIN), '41m')
  assert.equal(formatElapsed(65 * MIN), '1h 05m')
  assert.equal(formatElapsed(-5), '0m')
  assert.equal(formatElapsed(NaN), '0m')
})

test('clipTitle cuts a long title with an ellipsis', () => {
  assert.equal(clipTitle('short'), 'short')
  const c = clipTitle('x'.repeat(80))
  assert.ok(c.length <= 24 && c.endsWith('…'))
})

test('barModel: 0 %, 33 %, all running', () => {
  const zero = model(build({ accepted: 0, total: 3 }), [])
  assert.equal(zero.percent, 0)
  assert.equal(zero.doneShare, 0)
  assert.equal(zero.label, 'Tasks 0/3')
  const third = model(build({ accepted: 1, total: 3 }), [helper(1)])
  assert.equal(third.percent, 33)
  assert.ok(Math.abs(third.runShare - 2 / 3) < 1e-9)
  const all = model(build({ accepted: 0, total: 2 }), [helper(0), helper(1)])
  assert.equal(all.runShare, 1)
  assert.equal(all.running, 2)
})

test('barModel: shares never pass 1 and a zero total is safe', () => {
  const over = model(build({ accepted: 2, total: 2 }), [helper(0), helper(1), helper(2)])
  assert.equal(over.runShare, 1)
  const none = model(build({ total: 0, accepted: 0, tasks: [] }), [])
  assert.equal(none.doneShare, 0)
  assert.equal(none.percent, 0)
})

test('barModel: finished is 100 %, no crew, total time since startedAt', () => {
  const m = model(build({ finished: true, accepted: 6, startedAt: NOW - 41 * MIN, finishedAt: NOW - 2 * MIN }), [helper(0)], NOW)
  assert.equal(m.percent, 100)
  assert.deepEqual(m.crew, [])
  assert.equal(m.finishedLabel, 'Build finished · 6/6 · 39m')
  const m2 = model(build({ finished: true, accepted: 6, startedAt: NOW - 65 * MIN, finishedAt: NOW }), [])
  assert.equal(m2.finishedLabel, 'Build finished · 6/6 · 1h 05m')
})

test('barModel: a helper with an unknown model or no taskIndex still counts, with default tier', () => {
  const m = model(build(), [helper(0, { model: undefined, taskIndex: undefined }), helper(1, { model: 'mystery-9' })])
  assert.equal(m.crew.length, 2)
  assert.equal(m.crew[0].tier, undefined)
  assert.equal(m.crew[1].tier, 'medium')
})

test('barModel: only running helpers are crew', () => {
  const m = model(build(), [helper(0), helper(1, { state: 'finished' }), helper(2, { state: 'failed' })])
  assert.equal(m.crew.length, 1)
})

test('textTrack: cells add up; done, running, rest', () => {
  const t = textTrack(model(build({ accepted: 3, total: 6 }), [helper(3), helper(4)]), 18)
  assert.equal(t.done, '█'.repeat(9))
  assert.equal(t.run, '▓'.repeat(6))
  assert.equal(t.rest, '░'.repeat(3))
  assert.equal(textTrack(model(build({ accepted: 0, total: 6 })), 18).rest, '░'.repeat(18))
})

test('trackSvg running: rail, running layer, finished layer, centred label pill', () => {
  const svg = trackSvg(model(build({ accepted: 2, total: 6 }), [helper(2), helper(3)]), 600, false)
  assert.match(svg, /^<svg [^>]*width="600" height="20"/)
  assert.ok(svg.includes(`fill="${COLORS.line}"`) && svg.includes(`fill="${COLORS.run}"`) && svg.includes(`fill="${COLORS.build}"`))
  assert.ok(svg.includes('y="14.38"'))
  assert.ok(svg.includes('font-size="12.5"') && svg.includes('font-weight="700"') && svg.includes('Segoe UI'))
  assert.ok(svg.includes('Tasks 2/6 · 2 running'))
  assert.ok(svg.includes(`fill="${COLORS.buildInk}"`))
  // running layer is 4/6 of 600, finished layer 2/6 of 600
  assert.ok(svg.includes('width="400"') && svg.includes('width="200"'))
})

test('trackSvg at 0 %: no layers beyond the rail and the pill', () => {
  const svg = trackSvg(model(build({ accepted: 0, total: 3 })), 500, false)
  assert.ok(!svg.includes(COLORS.run))
  assert.equal((svg.match(/<rect /g) ?? []).length, 2)
})

test('trackSvg: a tiny share still draws a round blob at least as wide as it is tall', () => {
  const svg = trackSvg(model(build({ accepted: 1, total: 200 })), 600, false)
  assert.ok(svg.includes('width="20"'))
})

test('trackSvg narrow or too short: the short label', () => {
  const m = model(build({ accepted: 2, total: 6 }), [helper(2)])
  assert.ok(trackSvg(m, 600, true).includes('>2/6<'))
  assert.ok(trackSvg(m, 90, false).includes('>2/6<'))
})

test('trackSvg finished: empty outline, lavender stroke, centred text, no fills', () => {
  const m = model(build({ finished: true, accepted: 6, startedAt: NOW - 41 * MIN, finishedAt: NOW }))
  const svg = trackSvg(m, 600, false)
  assert.ok(svg.includes('fill="none"') && svg.includes(`stroke="${COLORS.build}"`))
  assert.ok(svg.includes('Build finished · 6/6 · 41m'))
  assert.ok(svg.includes('text-anchor="middle"') && svg.includes('x="300"'))
  assert.ok(!svg.includes(COLORS.line) && !svg.includes(COLORS.run))
  assert.ok(trackSvg(m, 600, true).includes('>Finished<'))
})

test('trackSvg escapes the label text', () => {
  assert.ok(!trackSvg({ ...model(), label: 'a<b', shortLabel: 'a<b' }, 600, false).includes('a<b'))
})

test('isEmptyBelow: null, undefined and the engine node are empty; another tree is not', () => {
  assert.equal(isEmptyBelow(null), true)
  assert.equal(isEmptyBelow(undefined), true)
  assert.equal(isEmptyBelow({ type: 'engine' }), true)
  assert.equal(isEmptyBelow({ type: 'Box', props: {} }), false)
})

// ---- the row

test('desktop row: dot, title, track Svg, percent, embers, ×N, Panel, close', () => {
  const m = model(build({ accepted: 2, total: 6 }), [helper(2), helper(3)])
  const block = draw(m, { cols: 100 }, desktopUi)
  // Desktop: a column block = the row (one padding row below) + the divider strip (a drawn 1 px line).
  assert.equal(block.props.key, 'isaya-progress-block')
  assert.equal(block.props.backgroundColor, '#232220')
  const row = find(block, n => n.props?.key === 'isaya-progress')[0]
  const divider = find(block, n => n.props?.key === 'divider')[0]
  const line = find(divider, n => n.type === 'Svg')[0]
  assert.ok(line.props.source.includes('height="12"') && line.props.source.includes('height="1"') && line.props.source.includes('#3a3936'))
  assert.deepEqual(
    { dir: row.props.flexDirection, shrink: row.props.flexShrink, px: row.props.paddingX, pb: row.props.paddingBottom, bg: row.props.backgroundColor, a: row.props.alignItems },
    { dir: 'row', shrink: 0, px: 1, pb: 1, bg: '#232220', a: 'center' },
  )
  assert.equal(row.props.gap, undefined)
  assert.equal(row.props.borderStyle, undefined)
  const dotSlot = find(row, n => n.props?.key === 'dot')[0]
  const dot = find(dotSlot, n => n.type === 'Svg')[0]
  assert.ok(dot.props.source.includes('<circle') && dot.props.source.includes(COLORS.build))
  const title = find(row, n => n.type === 'Text' && textOf(n) === 'isaya-progress build')[0]
  assert.deepEqual([title.props.size, title.props.mono, title.props.color], ['footnote', undefined, COLORS.muted])
  const close = find(row, n => n.type === 'Button' && n.props?.key === 'close')[0]
  assert.equal(close.props.role, undefined)
  const track = find(row, n => n.props?.key === 'track')[0]
  assert.deepEqual([track.props.flexGrow, track.props.flexShrink, track.props.minWidth], [1, 1, 0])
  const trackSvgNode = find(track, n => n.type === 'Svg')[0]
  assert.equal(trackSvgNode.props.width, undefined)
  assert.ok(trackSvgNode.props.alt.length > 0)
  assert.ok(trackSvgNode.props.source.includes('Tasks 2/6 · 2 running'))
  const pct = find(row, n => n.type === 'Button' && n.props?.key === 'colour')[0] // the percent doubles as the colour switch
  assert.deepEqual([pct.props.label, pct.props.plain, pct.props.dimColor], ['33%', true, true])
  const embers = find(row, n => n.type === 'Svg' && String(n.props.key).startsWith('ember-'))
  assert.equal(embers.length, 2)
  assert.ok(embers[0].props.alt && embers[0].props.source.includes('<svg'))
  assert.equal(find(row, n => n.type === 'Text' && textOf(n) === '×2').length, 1)
  const buttons = find(row, n => n.type === 'Button')
  assert.deepEqual(buttons.map(b => [b.props.key, b.props.label]), [['colour', '33%'], ['panel', 'Panel'], ['close', '✕']])
})

test('desktop: ember tier comes from the planned task; unknown model is faded', () => {
  const m = model(build({ tasks: tasks(6).map((t, i) => (i === 0 ? { ...t, tier: 'careful' } : t)) }), [helper(0), helper(1, { model: undefined, taskIndex: undefined })])
  const embers = find(draw(m, {}, desktopUi), n => n.type === 'Svg' && String(n.props.key).startsWith('ember-'))
  assert.ok(embers[0].props.source.includes('width="20.16"')) // careful 2.1 x 0.8 x 12
  assert.ok(embers[1].props.source.includes('opacity="0.6"'))
})

test('crew is capped at MAX_CREW embers, ×N counts everyone', () => {
  const hs = Array.from({ length: 12 }, (_, i) => helper(i % 6, { agentId: `a${i}` }))
  const m = model(build({ total: 20, accepted: 0, tasks: tasks(20) }), hs)
  const dRow = draw(m, {}, desktopUi)
  assert.equal(find(dRow, n => n.type === 'Svg' && String(n.props.key).startsWith('ember-')).length, MAX_CREW)
  assert.equal(find(dRow, n => n.type === 'Text' && textOf(n) === '×12').length, 1)
  const tRow = draw(m)
  assert.equal(find(tRow, n => n.type === 'Text' && String(n.props.key).startsWith('ember-')).length, MAX_CREW)
  assert.equal(find(tRow, n => n.type === 'Text' && textOf(n) === ' ×12').length, 1)
})

test('no running helper: no crew slot; finished: none either', () => {
  assert.equal(find(draw(model(), []), n => n.props?.key === 'crew').length, 0)
  const fin = model(build({ finished: true, accepted: 6, finishedAt: NOW }), [helper(0)])
  assert.equal(find(draw(fin), n => n.props?.key === 'crew').length, 0)
})

test('terminal row: no Svg anywhere, label, text track, glyphs, percent, buttons', () => {
  const m = model(build({ accepted: 2, total: 6 }), [helper(2), helper(3, { model: 'claude-sonnet-5-5', taskIndex: 1 })])
  const row = draw(m)
  assert.equal(find(row, n => n.type === 'Svg').length, 0)
  const all = textOf(row)
  assert.ok(all.includes('Tasks 2/6 · 2 running'))
  assert.ok(all.includes('█') && all.includes('▓') && all.includes('░'))
  assert.ok(all.includes('33%'))
  assert.ok(all.includes('▴')) // medium tiers
  assert.ok(all.includes(' ×2'))
  const lav = find(row, n => n.type === 'Text' && n.props.color === COLORS.build && textOf(n).includes('Tasks'))
  assert.equal(lav.length, 1)
  assert.equal(find(row, n => n.type === 'Text' && n.props.color === COLORS.run && /^▓+$/.test(textOf(n))).length, 1)
  assert.equal(find(row, n => n.type === 'Text' && n.props.color === COLORS.line && /^░+$/.test(textOf(n))).length, 1)
  assert.deepEqual(find(row, n => n.type === 'Button').map(b => b.props.label), ['Panel', '✕'])
})

test('terminal finished: lavender ╶── Build finished ──╴ and 100%', () => {
  const m = model(build({ finished: true, accepted: 6, startedAt: NOW - 41 * MIN, finishedAt: NOW }))
  const row = draw(m)
  assert.ok(textOf(row).includes('╶── Build finished · 6/6 · 41m ──╴'))
  assert.ok(textOf(row).includes('100%'))
  assert.equal(find(row, n => n.type === 'Text' && textOf(n).includes('╶──'))[0].props.color, COLORS.build)
})

test('narrow (< 56): no title, percent or ×N; short label', () => {
  const m = model(build({ accepted: 2, total: 6 }), [helper(2), helper(3)])
  for (const ui of [terminalUi, desktopUi]) {
    const row = draw(m, { cols: NARROW_AT - 1 }, ui)
    assert.equal(textOf(row).includes('isaya-progress build'), false)
    assert.equal(textOf(row).includes('33%'), false)
    assert.equal(textOf(row).includes('×'), false)
    assert.equal(find(row, n => n.type === 'Button').length, 2)
  }
  assert.ok(textOf(draw(m, { cols: NARROW_AT - 1 })).includes('2/6'))
  assert.equal(textOf(draw(m, { cols: NARROW_AT - 1 })).includes('Tasks'), false)
  const track = find(draw(m, { cols: 40 }, desktopUi), n => n.props?.key === 'track')[0]
  assert.ok(find(track, n => n.type === 'Svg')[0].props.source.includes('>2/6<'))
  const fin = model(build({ finished: true, accepted: 6, finishedAt: NOW }))
  assert.ok(textOf(draw(fin, { cols: 40 })).includes('Finished'))
  assert.equal(textOf(draw(fin, { cols: 40 })).includes('Build finished'), false)
  assert.ok(draw(m, { cols: NARROW_AT }).props.children.length > draw(m, { cols: NARROW_AT - 1 }).props.children.length)
})

test('every Button has its own key; spacing never uses gap', () => {
  const row = draw(model(build(), [helper(0)]), {}, desktopUi)
  const keys = find(row, n => n.type === 'Button').map(b => b.props.key)
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(find(row, n => n.props?.gap !== undefined).length, 0)
})

test('long title is cut', () => {
  const row = draw(model(build({ title: 'y'.repeat(120) })))
  const t = find(row, n => n.type === 'Text' && textOf(n).startsWith('yyy'))[0]
  assert.ok(textOf(t).length <= 24)
})

// ---- the hook

/** A fake `$` with state, clock and a ui table. */
function world(over = {}) {
  const f = fakeEngine()
  f.surface = over.surface ?? 'terminal'
  f.$.ui.resolve = () => (f.surface === 'desktop' ? desktopUi : terminalUi)
  return f
}
const setBuild = async (f, b, hs = []) => {
  await f.$.state.set({ key: 'build' }, b)
  await f.$.state.set({ key: 'helpers' }, hs)
}
const render = (f, below, props = {}) =>
  onBandRender(f.$, { surface: f.surface, props: { hasSurvey: false, bodyColumns: 100, ...props } }, async () => below)
const BELOW = { type: 'Box', props: { key: 'ember', children: [] } }

test('hook: no build, hidden, a survey, or finished > 15 min returns below unchanged', async () => {
  const f = world()
  assert.equal(await render(f, BELOW), BELOW)
  await setBuild(f, build({ hidden: true }))
  assert.equal(await render(f, BELOW), BELOW)
  await setBuild(f, build())
  assert.equal(await render(f, BELOW, { hasSurvey: true }), BELOW)
  await setBuild(f, build({ finished: true, accepted: 6, finishedAt: NOW - DONE_MS - 1 }))
  assert.equal(await render(f, BELOW), BELOW)
  assert.equal(await render(f, null), null)
})

test('hook: bar on top of below; below null or the engine node is dropped; another tree is kept', async () => {
  const f = world()
  await setBuild(f, build(), [helper(0)])
  const withBelow = await render(f, BELOW)
  assert.equal(withBelow.props.flexDirection, 'column')
  assert.equal(withBelow.props.children.length, 2)
  assert.equal(withBelow.props.children[0].props.key, 'isaya-progress')
  assert.equal(withBelow.props.children[1], BELOW)
  for (const empty of [null, undefined, { type: 'engine', ref: 1 }]) {
    const r = await render(f, empty)
    assert.equal(r.props.children.length, 1)
    assert.equal(r.props.children[0].props.key, 'isaya-progress')
  }
})

test('hook: a finished build within 15 min still draws', async () => {
  const f = world()
  await setBuild(f, build({ finished: true, accepted: 6, finishedAt: NOW - 14 * MIN }))
  assert.equal((await render(f, null)).props.children.length, 1)
})

test('hook: desktop draws Svg, terminal does not', async () => {
  const f = world({ surface: 'desktop' })
  await setBuild(f, build(), [helper(0)])
  assert.ok(find(await render(f, null), n => n.type === 'Svg').length >= 2)
  f.surface = 'terminal'
  assert.equal(find(await render(f, null), n => n.type === 'Svg').length, 0)
})

test('hook: an error while drawing returns below', async () => {
  const f = world()
  await setBuild(f, build())
  f.$.ui.resolve = () => {
    throw new Error('boom')
  }
  assert.equal(await render(f, BELOW), BELOW)
})

test('hook: drawing writes no state', async () => {
  const f = world()
  await setBuild(f, build(), [helper(0)])
  const before = f.stateWrites
  await render(f, BELOW)
  assert.equal(f.stateWrites, before)
})

test('hook: Panel toggles the panel, the close mark hides a running build and closes the panel', async () => {
  const f = world()
  await setBuild(f, build(), [helper(0)])
  const row = (await render(f, null)).props.children[0]
  const btn = key => find(row, n => n.type === 'Button' && n.props.key === key)[0]
  btn('panel').props.onPress()
  for (let i = 0; i < 10; i++) await flush()
  assert.equal(f.opens.length, 1)
  btn('close').props.onPress()
  for (let i = 0; i < 10; i++) await flush()
  assert.equal(f.read('build').hidden, true)
  assert.equal(await render(f, BELOW), BELOW)
})
