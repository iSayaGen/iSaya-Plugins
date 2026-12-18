// Node tests for the reserve display: view model (reserve, RESERVED), the card's
// orange dots and label, the terminal Show line, and the 5H meter text.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COLORS, drawBand } from '../hooks/band.ts'
import { cardSvg } from '../hooks/card.ts'
import { bandModel } from '../hooks/view.ts'

const NOW = Date.parse('2026-11-11T16:00:00Z')
const MIN = 60_000
const FIVE = { kind: 'five_hour', percentUsed: 4, resetsAt: '2026-11-11T20:00:00Z' }
const SEVEN = { kind: 'seven_day', percentUsed: 59, resetsAt: '2026-11-14T16:00:00Z' }
const SID = 'sid-a'
const facts = { sid: SID, lastRequestAt: NOW - 7 * MIN, cacheReadTokens: 240_000, cacheWriteTokens: 5_000, inputTokens: 0, model: 'claude-opus-5-5', contextWindow: 1_000_000 }
const model = (over = {}) => bandModel({ sid: SID, windows: [SEVEN, FIVE], cache: facts, model: 'claude-opus-5-5', utcOffsetMin: 0, ...over }, NOW)

const terminalUi = { Box: p => ({ type: 'Box', props: p }), Text: p => ({ type: 'Text', props: p }), Button: p => ({ type: 'Button', props: p }) }
const desktopUi = { ...terminalUi, Svg: p => ({ type: 'Svg', props: p }) }
const textOf = n => (typeof n === 'string' ? n : !n || typeof n !== 'object' ? '' : (n.props?.children ?? []).map(textOf).filter(Boolean).join(' '))
const find = (n, pred, out = []) => {
  if (!n || typeof n !== 'object') return out
  if (pred(n)) out.push(n)
  for (const k of n.props?.children ?? []) find(k, pred, out)
  return out
}
const flat = t => textOf(t).replace(/\s+/g, ' ')
const draw = (m, o = {}, ui = terminalUi) => drawBand(ui, m, { show: false, cols: 100, onKeepwarm: async () => {}, onShow: async () => {}, ...o })

// W = 1370: wide card, zone width 336, grid width 330 -> 30 columns, 60 dots; 1M / 60 = 16.7k per dot.
const WIDE = 1370
const orangeDots = svg => [...svg.matchAll(/<circle [^>]*fill="#ffb020"[^>]*\/>/g)]
const hollow = svg => [...svg.matchAll(/<circle [^>]*fill="none" stroke="#ffb020" stroke-width="1.4"[^>]*\/>/g)]
const card = (reserve, w = WIDE, window = 1_000_000, noWindow = false) => {
  const m = model({ reserve })
  return cardSvg(m.cache, m.costs, w, noWindow ? undefined : window, undefined, m.reserve).source
}

test('view: reserve label measured and flat; none without an entry', () => {
  assert.equal(model({ reserve: { tokens: 75_000, measured: true, percent: 6 } }).reserve.label, '~75k reserve')
  assert.equal(model({ reserve: { tokens: 0, measured: false, percent: 5 } }).reserve.label, '5% reserve · learning')
  assert.equal(model({ reserve: { tokens: 0, measured: false, percent: 7 } }).reserve.label, '7% reserve · learning')
  assert.equal(model().reserve, undefined)
})

test('view: RESERVED only on the 5H meter, only with guardActive', () => {
  const on = model({ guardActive: true })
  assert.equal(on.fiveHour.reserved, true)
  assert.equal(on.sevenDay.reserved, undefined)
  assert.equal(model().fiveHour.reserved, undefined)
  assert.equal(model({ guardActive: false }).fiveHour.reserved, undefined)
})

test('card: 75k on a 1M window, 30 columns -> 5 orange dots at the end of the grid', () => {
  const dots = orangeDots(card({ tokens: 75_000, measured: true, percent: 6 }))
  assert.equal(dots.length, 5) // 75000 * 60 / 1e6 = 4.5 -> 5
  const xs = dots.map(d => Number(/cx="([\d.]+)"/.exec(d[0])[1]))
  const ys = dots.map(d => Number(/cy="([\d.]+)"/.exec(d[0])[1]))
  assert.equal(new Set(ys).size, 1) // all in row 2
  const all = [...card({ tokens: 75_000, measured: true, percent: 6 }).matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)]
  const grid = all.filter(c => Number(c[2]) === ys[0])
  const lastX = Math.max(...grid.map(c => Number(c[1])))
  assert.equal(Math.max(...xs), lastX) // ends at the last dot
})

test('card: a tiny reserve still shows one dot', () => {
  assert.equal(orangeDots(card({ tokens: 500, measured: true, percent: 5 })).length, 1)
})

test('card: flat start value -> one hollow orange dot and the learning label', () => {
  const svg = card({ tokens: 0, measured: false, percent: 5 })
  assert.equal(hollow(svg).length, 1)
  assert.equal(orangeDots(svg).length, 0)
  assert.match(svg, />5% reserve · learning</)
})

test('card: window unknown -> label only, no dots', () => {
  const svg = card({ tokens: 75_000, measured: true, percent: 6 }, WIDE, 0, true)
  assert.equal(orangeDots(svg).length, 0)
  assert.match(svg, />~75k reserve</)
})

test('card: wide label is orange, bold, size 11.5, anchor end, on the bottom line, right of the share text', () => {
  const svg = card({ tokens: 75_000, measured: true, percent: 6 })
  const t = /<text x="([\d.]+)" y="(\d+)" font-size="11.5" font-weight="700" fill="#ffb020" letter-spacing="0" text-anchor="end">~75k reserve<\/text>/.exec(svg)
  assert.ok(t, 'label text found')
  const share = /<text x="([\d.]+)" y="(\d+)"[^>]*text-anchor="start">\d+% of the 1M context</.exec(svg)
  assert.ok(share)
  assert.equal(t[2], share[2]) // same line (y + 96, card shifted by 12)
  assert.ok(Number(t[1]) > Number(share[1]))
})

test('card: compact card appends the reserve to the share text', () => {
  const svg = card({ tokens: 75_000, measured: true, percent: 6 }, 600)
  assert.match(svg, /<tspan font-weight="700" fill="#ffb020"> · ~75k reserve<\/tspan>/)
})

test('card: no reserve -> nothing orange in the grid, same as before', () => {
  const m = model()
  const a = cardSvg(m.cache, m.costs, WIDE, 1_000_000).source
  const b = cardSvg(m.cache, m.costs, WIDE, 1_000_000, undefined, undefined).source
  assert.equal(a, b)
  assert.equal(orangeDots(a).length, 0)
  assert.doesNotMatch(a, /reserve/)
})

test('card: the Show card from drawBand carries the reserve', () => {
  const m = model({ reserve: { tokens: 75_000, measured: true, percent: 6 } })
  const svgs = find(draw(m, { show: true, cols: 120, windowTokens: 1_000_000 }, desktopUi), n => n.type === 'Svg' && String(n.props.source).includes('IN CACHE'))
  assert.equal(svgs.length, 1)
  assert.match(svgs[0].props.source, /~75k reserve/)
})

test('terminal Show line: measured and flat', () => {
  const m = model({ reserve: { tokens: 75_000, measured: true, percent: 6 } })
  assert.match(flat(draw(m, { show: true, cols: 100, windowTokens: 1_000_000 })), /IN CACHE 245k tokens · 25% of the 1M context · ~75k reserve/)
  const orange = find(draw(m, { show: true, cols: 100 }), n => n.type === 'Text' && n.props.color === COLORS.reserve && String(n.props.children[0]).includes('reserve'))
  assert.equal(orange.length, 1)
  const flatM = model({ reserve: { tokens: 0, measured: false, percent: 5 } })
  assert.match(flat(draw(flatM, { show: true })), / · 5% reserve · learning/)
})

test('5H meter: RESERVED replaces "x% left" and LOW, wide and stacked; reset time stays; 7D unchanged', () => {
  const low = [SEVEN, { kind: 'five_hour', percentUsed: 95, resetsAt: '2026-11-11T20:00:00Z' }]
  for (const cols of [100, 60]) {
    const plain = flat(draw(model({ windows: low }), { cols }))
    assert.match(plain, /5% left/)
    assert.match(plain, /LOW/)
    const t = flat(draw(model({ windows: low, guardActive: true }), { cols }))
    assert.match(t, /RESERVED/)
    assert.doesNotMatch(t, /5% left|LOW/)
    assert.match(t, /41% left/) // 7D keeps its text
    assert.match(t, /4h 0m/) // reset time stays
    const nodes = find(draw(model({ windows: low, guardActive: true }), { cols }), n => n.type === 'Text' && String(n.props.children[0]).includes('RESERVED'))
    assert.equal(nodes[0].props.color, COLORS.reserve)
    assert.equal(nodes[0].props.bold, true)
  }
})

test('guard active without a reserve entry of its own still shows RESERVED, with no reserve label', () => {
  const m = model({ guardActive: true })
  assert.equal(m.reserve, undefined)
  assert.match(flat(draw(m)), /RESERVED/)
  assert.doesNotMatch(flat(draw(m, { show: true })), /reserve ·|~\d+k reserve/)
})

test('nothing reserved: the band is exactly as before', () => {
  const t = flat(draw(model(), { show: true }))
  assert.doesNotMatch(t, /RESERVED|reserve/)
  assert.match(t, /96% left/)
})
