// Node tests for the agents panel (hooks/panel.ts): pure parts, the drawing on
// desktop and terminal, and the hook, on a fake `$` with plain-object elements.
// The engine's own mount test is panel.test.tsx.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  card, cardData, cardMeta, drawPanel, EMPTY_TEXT, FALLBACK_TEXT, FINISHED_TEXT, formatContext, helperMeta, helperTitle, onPanelRender,
  orderHelpers, plannedMeta, plannedRows, shortModel, segmentsSvg, stepShares, stepStates, stripSvg, taskStates, tagStyle, textStrip, totalCost,
  CARD_GAP_PX, CARD_H, FINISHED_LINE_H, formatTokens, HEADER_H, panelWidth, PLANNED_H, totalTokens, textPx, wrapLines, svgHeight,
} from '../hooks/panel.ts'
import { COLORS } from '../hooks/bar.ts'
import { fakeEngine, flush, NOW } from './fake-engine.mjs'

const MIN = 60_000
const tasks = n => Array.from({ length: n }, (_, i) => ({ title: `Task ${i + 1}`, tier: 'medium' }))
const build = (over = {}) => ({
  key: 'b1', title: 'demo build', total: 4, tasks: tasks(4), phase: 'delegate', accepted: 1,
  finished: false, startedAt: NOW - 27 * MIN, hidden: false, autoOpened: true, panelClosedByPerson: false, ...over,
})
const helper = (i, over = {}) => ({ agentId: `a${i}`, description: `Task ${i + 1}`, taskIndex: i, round: 1, state: 'running', model: 'claude-sonnet-5-5', startedAt: NOW - 6 * MIN, ...over })

const terminalUi = { Box: props => ({ type: 'Box', props }), Text: props => ({ type: 'Text', props }), Button: props => ({ type: 'Button', props }) }
const desktopUi = { ...terminalUi, Svg: props => ({ type: 'Svg', props }) }
const textOf = n => (typeof n === 'string' ? n : !n || typeof n !== 'object' ? '' : (n.props?.children ?? []).map(textOf).join('|'))
const find = (n, pred, out = []) => {
  if (!n || typeof n !== 'object') return out
  if (pred(n)) out.push(n)
  for (const k of n.props?.children ?? []) find(k, pred, out)
  return out
}
const noop = () => {}
const draw = (b, hs = [], ui = terminalUi, o = {}) => drawPanel(ui, b, hs, { cols: 40, desktop: ui === desktopUi, now: NOW, onClear: noop, ...o })
const flat = tree => textOf(tree).replace(/\|/g, '')
const hasText = (tree, s) => find(tree, n => n.type === 'Text' && textOf(n).includes(s)).length > 0

// ---- pure

test('shortModel: family and version, date ids, unknown', () => {
  assert.equal(shortModel('claude-sonnet-5-5'), 'sonnet 5.5')
  assert.equal(shortModel('claude-opus-5-5[1m]'), 'opus 5.5')
  assert.equal(shortModel('claude-haiku-4-5-20251001'), 'haiku 4.5')
  assert.equal(shortModel('fable'), 'fable')
  assert.equal(shortModel('gpt-x'), 'gpt-x')
  assert.equal(shortModel(undefined), undefined)
  assert.equal(shortModel(''), undefined)
})

test('formatContext and helperMeta leave out unknown parts', () => {
  assert.equal(formatContext(41_300), '41k ctx')
  assert.equal(formatContext(800), '800 ctx')
  assert.equal(formatContext(undefined), undefined)
  const full = helper(0, { effort: 'high', steps: { done: 3, total: 6 }, contextTokens: 41_000, costUsd: 0.42 })
  assert.equal(helperMeta(full, NOW), 'sonnet 5.5 · high · 3/6 steps · 41k ctx · $0.42 est. · 6m')
  assert.equal(helperMeta({ agentId: 'x', description: '', round: 1, state: 'running', startedAt: NOW }, NOW), '0m')
  assert.equal(helperMeta(helper(0, { state: 'finished', endedAt: NOW - 2 * MIN }), NOW), 'sonnet 5.5 · 4m')
})

test('helperTitle: description, round suffix, stand-ins', () => {
  const b = build()
  assert.equal(helperTitle(helper(0), b), 'Task 1')
  assert.equal(helperTitle(helper(0, { round: 2 }), b), 'Task 1 · round 2')
  assert.equal(helperTitle(helper(1, { description: '' }), b), 'Task 2')
  assert.equal(helperTitle({ agentId: 'z', description: '', round: 1, state: 'running', startedAt: NOW }, b), 'Helper')
})

test('step number: plan step (1-based) leads the second line; no number without a matching task', () => {
  const b = build()
  assert.equal(cardData(helper(2), b, NOW).step, 3)
  assert.equal(cardData(helper(2, { round: 2 }), b, NOW).title, 'Task 3 · round 2') // title keeps its space
  assert.equal(cardData(helper(0, { taskIndex: undefined }), b, NOW).step, undefined)
  assert.equal(cardData(helper(9), b, NOW).step, undefined) // index past the plan
  assert.ok(cardMeta(cardData(helper(2), b, NOW)).startsWith('3 · medium · sonnet'))
  assert.ok(cardMeta(cardData(helper(0, { taskIndex: undefined }), b, NOW)).startsWith('sonnet'))
  const svg = card(320, cardData(helper(2), b, NOW), 'x')
  assert.match(svg, /<tspan font-family="'JetBrains Mono'[^"]*"[^>]*font-weight="700">3<\/tspan><tspan[^>]*> · <\/tspan><tspan[^>]*font-weight="600">medium<\/tspan>/)
  assert.doesNotMatch(card(320, cardData(helper(2, { taskIndex: undefined }), b, NOW), 'y'), /JetBrains Mono/)
  // Terminal: the meta line carries the number too.
  assert.ok(hasText(draw(b, [helper(2)]), '3 · medium'))
})

test('totalCost, orderHelpers, plannedRows', () => {
  assert.equal(totalCost([helper(0, { costUsd: 0.5 }), helper(1), helper(2, { costUsd: 0.25 })]), 0.75)
  const hs = [helper(0, { state: 'finished' }), helper(1), helper(2, { state: 'failed' }), helper(3)]
  assert.deepEqual(orderHelpers(hs).map(h => h.agentId), ['a1', 'a3', 'a0', 'a2'])
  const b = build({ tasks: [{ title: 'A' }, { title: 'B', tier: 'light', waitsFor: [1] }, { title: 'C', waitsFor: [1, 2] }] })
  const p = plannedRows(b, [helper(0)])
  assert.deepEqual(p.map(x => x.n), [2, 3])
  assert.equal(plannedMeta(p[0]), 'light · waits for 1')
  assert.equal(plannedMeta(p[1]), 'waits for 1, 2')
  assert.deepEqual(plannedRows(b, [{ ...helper(5), taskIndex: undefined }]).map(x => x.n), [1, 2, 3])
})

test('tagStyle and stepShares', () => {
  assert.equal(tagStyle('running').color, COLORS.build)
  assert.equal(tagStyle('finished').color, '#ff5a2c')
  assert.equal(tagStyle('failed').color, '#ff5c8a')
  assert.equal(tagStyle('stopped').label, 'stopped')
  assert.equal(stepShares(helper(0)), undefined)
  assert.deepEqual(stepShares(helper(0, { steps: { done: 2, total: 4 } })), { done: 0.5, run: 0.75 })
  assert.deepEqual(stepShares(helper(0, { state: 'finished', steps: { done: 2, total: 4 } })), { done: 0.5, run: 0.5 })
})

test('strips: svg has round layers and no text, text strip adds up', () => {
  const s = stripSvg(0.5, 0.75, 200)
  assert.ok(s.includes(COLORS.build) && s.includes('#5a5853') && s.includes('rx="3"'))
  assert.ok(!s.includes('<text'))
  assert.equal(textStrip(0.5, 0.75, 8).done + textStrip(0.5, 0.75, 8).run + textStrip(0.5, 0.75, 8).rest, '████▓▓░░')
  const odd = textStrip(NaN, 2, 4)
  assert.equal(odd.done.length + odd.run.length + odd.rest.length, 4)
})

test('segments: one round segment per item, 2 px apart, no text; step and task states', () => {
  const g = segmentsSvg(['done', 'run', 'todo'], 200)
  assert.equal((g.source.match(/<rect/g) || []).length, 3)
  assert.ok(g.source.includes(COLORS.build) && g.source.includes('#5a5853') && g.source.includes(COLORS.line) && g.source.includes('rx="3"'))
  assert.ok(!g.source.includes('<text') && g.h === 6 && g.w <= 200 && g.w > 150)
  assert.deepEqual(stepStates(helper(0, { steps: { done: 2, total: 4 } })), ['done', 'done', 'run', 'todo'])
  assert.deepEqual(stepStates(helper(0, { state: 'finished', steps: { done: 1, total: 2 } })), ['done', 'unreported'])
  assert.equal(stepStates(helper(0)), undefined)
  const b = build({ total: 3, tasks: tasks(3), accepted: 1 })
  assert.deepEqual(taskStates(b, [helper(1)]), ['done', 'run', 'todo'])
  assert.equal(taskStates(build({ tasks: [] }), []), undefined)
})

// ---- drawing

test('no build: the empty state', () => {
  for (const ui of [terminalUi, desktopUi]) {
    const tree = draw(null, [], ui)
    assert.ok(hasText(tree, EMPTY_TEXT))
    assert.equal(find(tree, n => n.type === 'Button').length, 0)
  }
})

const svgs = tree => find(tree, n => n.type === 'Svg')
const sourceOf = tree => svgs(tree).map(s => s.props.source).join('\n')
const buttons = tree => find(tree, n => n.type === 'Button').map(b => b.props.label)

test('running build, terminal: lines in layout A order, section heads are Buttons, no close mark', () => {
  const hs = [helper(0, { state: 'finished', costUsd: 0.1 }), helper(1, { effort: 'high', costUsd: 0.32, contextTokens: 96_000, steps: { done: 1, total: 3, note: 'writing tests' } })]
  const b = build({ tasks: [{ title: 'Task 1' }, { title: 'Task 2', tier: 'careful' }, { title: 'Task 3', tier: 'light', waitsFor: [2] }] })
  const tree = draw(b, hs, terminalUi)
  const txt = flat(tree)
  assert.ok(txt.includes('AGENTS') && txt.includes('delegate') && txt.includes('1/4'))
  assert.ok(txt.includes('demo build') && txt.includes('time 27m') && txt.includes('helpers 2') && txt.includes('cost $0.42 est.'))
  assert.ok(txt.includes('careful · sonnet · high · 96k ctx · $0.32 · 6m')) // no "est." on a card
  assert.ok(txt.includes('1/3 · writing tests'))
  assert.deepEqual(buttons(tree), ['▾ Finished · 1', '▾ Planned · 1'])
  assert.ok(txt.includes('Running · 1') && txt.includes('waits for 2') && !txt.includes('✕'))
  assert.ok(txt.indexOf('Task 2') < txt.indexOf('Task 1')) // running before finished
})

test('planned list excludes tasks that have a helper', () => {
  const b = build({ tasks: [{ title: 'Alpha' }, { title: 'Beta' }] })
  const tree = draw(b, [helper(0, { description: 'Alpha' })])
  assert.ok(textOf(tree).includes('· Beta') && !textOf(tree).includes('· Alpha'))
})

test('finished, desktop: header, lavender line, Clear; Clear press calls onClear; no planned section', () => {
  let pressed = 0
  const b = build({ finished: true, accepted: 4, finishedAt: NOW - 3 * MIN })
  const tree = draw(b, [helper(0, { state: 'finished' })], desktopUi, { onClear: () => pressed++ })
  const [btn] = find(tree, n => n.type === 'Button')
  assert.equal(btn.props.label, 'Clear')
  btn.props.onPress()
  assert.equal(pressed, 1)
  const line = find(tree, n => n.props?.key === 'finished')[0].props.children[0]
  assert.equal(line.props.height, FINISHED_LINE_H + CARD_GAP_PX)
  assert.ok(line.props.source.includes('stroke="#9e98f2"') && line.props.source.includes('Build finished · 4/4 · 24m')) // to finishedAt, not now
  assert.ok(line.props.source.includes('rx="16.5"'))
  const head = find(tree, n => n.props?.key === 'header')[0].props.children[0].props.source
  assert.ok(head.includes('FINISHED · 4/4') && head.includes('>24m</text>'))
  assert.deepEqual(buttons(tree), ['Clear', '▾ Finished · 1'])
})

test('desktop: every Svg has width and height; W from the columns', () => {
  assert.equal(panelWidth(40), 312)
  assert.equal(panelWidth(10), 240)
  assert.equal(panelWidth(500), 900)
  assert.equal(panelWidth(undefined), 312)
  const b = build({ tasks: [{ title: 'A' }, { title: 'B' }, { title: 'C', tier: 'light', waitsFor: [1] }, { title: 'D' }] })
  const hs = [helper(0, { state: 'finished', endedAt: NOW - MIN }), helper(1, { steps: { done: 1, total: 5, note: 'n' } })]
  for (const cols of [40, 60, 12]) {
    const W = panelWidth(cols)
    const tree = draw(b, hs, desktopUi, { cols })
    const all = svgs(tree)
    assert.equal(all.length, 5) // header, 2 cards, 2 planned
    for (const s of all) {
      assert.equal(s.props.width, W, s.props.alt)
      assert.ok(s.props.height > 0 && s.props.source.includes(`width="${W}" height="${s.props.height}"`), s.props.alt)
      assert.ok(s.props.source.includes("<style>text{font-family:system-ui, 'Segoe UI', sans-serif}</style>"))
    }
    assert.deepEqual(all.map(s => s.props.height), [HEADER_H, CARD_H + CARD_GAP_PX, CARD_H + CARD_GAP_PX, PLANNED_H + CARD_GAP_PX, PLANNED_H + CARD_GAP_PX])
    // gradient ids are unique across the whole panel
    const ids = [...sourceOf(tree).matchAll(/<linearGradient id="([^"]+)"/g)].map(m => m[1])
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(ids.length >= 3)
  }
})

test('desktop header: title, phase, COST / TOKENS / TIME, tokens summed, task strip per task', () => {
  const hs = [helper(0, { contextTokens: 379_000 - 96_000, costUsd: 1 }), helper(1, { contextTokens: 96_000, costUsd: 2.09 })]
  const tree = draw(build({ total: 6, tasks: tasks(6), accepted: 2 }), hs, desktopUi)
  const src = find(tree, n => n.props?.key === 'header')[0].props.children[0].props.source
  assert.ok(src.includes('>demo build</text>') && src.includes('DELEGATE · 2/6'))
  assert.ok(src.includes('COST') && src.includes('TOKENS') && src.includes('TIME'))
  assert.ok(src.includes('$3.09<tspan') && src.includes('>est.</tspan>') && src.includes('>379k</text>') && src.includes('>27m</text>'))
  assert.ok(src.includes('rx="10" fill="#232220" stroke="#3a3936"') && src.includes('font-size="21"'))
  assert.equal((src.match(/height="6" rx="3" fill=/g) || []).length, 6) // one segment per task
  assert.ok(src.includes('stop-color="#ffb020"') && src.includes('stop-color="#ff6a2b"') && src.includes('stop-color="#e0393e"'))
  assert.ok(src.includes('fill="url(#'))
  // no task list: one continuous strip (track, running, done)
  const noTasks = draw(build({ tasks: [], total: 3 }), [], desktopUi)
  const s2 = find(noTasks, n => n.props?.key === 'header')[0].props.children[0].props.source
  assert.equal((s2.match(/height="6" rx="3" fill=/g) || []).length, 3)
})

test('formatTokens and totalTokens', () => {
  assert.equal(formatTokens(379_000), '379k')
  assert.equal(formatTokens(950), '950')
  assert.equal(formatTokens(1_250_000), '1.3M')
  assert.equal(formatTokens(2_000_000), '2M')
  assert.equal(formatTokens(0), '0')
  assert.equal(totalTokens([helper(0, { contextTokens: 1000 }), helper(1), helper(2, { contextTokens: 500 })]), 1500)
})

test('desktop card: chip colours, tier word, model family, stats without est., strip and unknown parts', () => {
  const b = build({ tasks: [{ title: 'Task 1', tier: 'careful' }, { title: 'Task 2' }, { title: 'Task 3' }, { title: 'Task 4' }] })
  const src = (h, bb = b) => find(draw(bb, [h], desktopUi), n => n.props?.key?.startsWith('helper-'))[0].props.children[0].props.source
  const full = src(helper(0, { model: 'claude-opus-5-5', effort: 'high', contextTokens: 96_000, costUsd: 0.88, steps: { done: 6, total: 8, note: 'main-session check' } }))
  assert.ok(full.includes('fill="#ffb020"') && full.includes('>RUNNING</text>'))
  assert.ok(full.includes('<tspan fill="#ecebe8" font-weight="600">careful</tspan> · opus · high'))
  assert.ok(full.includes('96k ctx · $0.88 · 6m') && !full.includes('est.'))
  assert.ok(full.includes('<tspan font-weight="700">6/8</tspan><tspan fill="#9a9893"> · main-session check</tspan>'))
  assert.equal((full.match(/y="65" width="[\d.]+" height="4" rx="2"/g) || []).length, 8)
  assert.ok(full.includes('x="54" y="23" font-size="13.5" font-weight="600"'))
  // chip colours
  assert.ok(src(helper(0, { state: 'finished' })).includes('fill="#ff5a2c"') && src(helper(0, { state: 'finished' })).includes('>FINISHED</text>'))
  for (const st of ['failed', 'stopped']) assert.ok(src(helper(0, { state: st })).includes('fill="#ff5c8a"'), st)
  // unknown parts left out with their separators: no tier, effort, ctx, cost, steps
  const bare = src({ agentId: 'u', description: 'Mystery', round: 1, state: 'running', startedAt: NOW - 2 * MIN }, build({ tasks: [] }))
  assert.ok(bare.includes('>2m</text>') && !bare.includes('ctx') && !bare.includes('$') && !bare.includes('<tspan'))
  assert.equal((bare.match(/height="4"/g) || []).length, 1) // one segment, running grey
  assert.ok(bare.includes('fill="#5a5853"'))
  const done = src(helper(0, { state: 'finished', model: 'claude-haiku-4-5' }))
  assert.equal((done.match(/height="4"/g) || []).length, 1)
  assert.ok(done.includes('fill="url(#'))
})

test('desktop planned card: dashed, dimmed ember, waits for; no model or effort when the plan has none', () => {
  const b = build({ tasks: [{ title: 'A' }, { title: 'B', tier: 'light', waitsFor: [1] }, { title: 'C', waitsFor: [1, 2] }] })
  const tree = draw(b, [helper(0)], desktopUi)
  const [p1, p2] = find(tree, n => /^planned-\d/.test(n.props?.key ?? '') && n.type === 'Box').map(n => n.props.children[0].props.source)
  assert.ok(p1.includes('stroke-dasharray="4 3"') && p1.includes('fill="none"') && p1.includes('opacity="0.45"'))
  assert.ok(p1.includes('>2. B</text>') && p1.includes('light · waits for 1') && p1.includes('>PLANNED</text>'))
  assert.ok(p2.includes('waits for 1, 2</text>'))
  assert.ok(p1.includes('font-size="13" font-weight="600"') && p1.includes('fill="#6f6d68"'))
})

test('desktop planned card: the ember takes the colour of the model its tier runs on', () => {
  const tiers = ['light', 'medium', 'careful', 'heavy', 'fable', undefined]
  const b = build({ tasks: tiers.map((tier, i) => ({ title: `T${i}`, tier })) })
  const cards = find(draw(b, [], desktopUi), n => /^planned-\d/.test(n.props?.key ?? '') && n.type === 'Box').map(n => n.props.children[0].props.source)
  ;['#fff1b8', '#ffb070', '#ff5a2c', '#ff5a2c', '#b48cff'].forEach((body, i) => {
    assert.ok(cards[i].includes(`fill="${body}"`) && !cards[i].includes('opacity="0.6"'), tiers[i])
  })
  assert.ok(cards[5].includes('opacity="0.6"')) // no tier: unknown model, still faded
})

test('collapse flags: hidden groups draw no cards; heads show the arrow; press calls onToggle', () => {
  const b = build({ tasks: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] })
  const hs = [helper(0, { state: 'finished' }), helper(1)]
  const presses = []
  const tree = draw(b, hs, desktopUi, { onToggle: g => presses.push(g) })
  assert.equal(svgs(tree).length, 1 + 2 + 1) // header, 2 cards, 1 planned
  assert.deepEqual(buttons(tree), ['▾ Finished · 1', '▾ Planned · 1'])
  for (const btn of find(tree, n => n.type === 'Button')) assert.equal(btn.props.plain, true)
  find(tree, n => n.type === 'Button').forEach(btn => btn.props.onPress())
  assert.deepEqual(presses, ['finished', 'planned'])
  const folded = draw(b, hs, desktopUi, { collapse: { finishedCollapsed: true, plannedCollapsed: true } })
  assert.equal(svgs(folded).length, 2) // header and the running card
  assert.deepEqual(buttons(folded), ['▸ Finished · 1', '▸ Planned · 1'])
  const half = draw(b, hs, desktopUi, { collapse: { finishedCollapsed: false, plannedCollapsed: true } })
  assert.equal(svgs(half).length, 3)
  // terminal too
  assert.ok(!textOf(draw(b, hs, terminalUi, { collapse: { finishedCollapsed: true, plannedCollapsed: true } })).includes('Task 1'))
})

test('many helpers (25) still draw; a long title wraps whole inside the card, only the 400-char safety cap cuts', () => {
  const hs = Array.from({ length: 25 }, (_, i) => helper(i, { description: 'x'.repeat(300), steps: { done: 1, total: 3, note: 'n'.repeat(500) } }))
  const desk = draw(build({ tasks: tasks(25), total: 25 }), hs, desktopUi)
  const cards = find(desk, n => n.props?.key?.startsWith('helper-'))
  assert.equal(cards.length, 25)
  for (const c of cards) {
    const svg = c.props.children[0]
    const s = svg.props.source
    const title = [...s.matchAll(/font-size="13.5" font-weight="600"[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join('')
    assert.equal(title, 'x'.repeat(300)) // every title character is drawn, over several lines
    assert.ok(!s.includes('x…'))
    assert.ok(s.includes('n…')) // the 500-char note hits the safety cap (400)
    assert.ok(svg.props.height > CARD_H + CARD_GAP_PX && s.includes(`height="${svg.props.height}"`))
    assert.ok(s.length < 12000)
  }
  const term = draw(build({ tasks: tasks(25), total: 25 }), hs, terminalUi)
  assert.equal(find(term, n => n.type === 'Text' && n.props.wrap === 'wrap' && textOf(n).startsWith('xxx')).length, 25)
  assert.equal(find(term, n => n.type === 'Text' && textOf(n).length > 420).length, 0)
})

test('a long step list falls back to one continuous strip', () => {
  const src = find(draw(build(), [helper(0, { steps: { done: 20, total: 60 } })], desktopUi), n => n.props?.key?.startsWith('helper-'))[0].props.children[0].props.source
  assert.equal((src.match(/height="4"/g) || []).length, 3)
})

test('terminal: no Svg, tags as [text], strips as blocks', () => {
  const tree = draw(build(), [helper(0, { steps: { done: 1, total: 2 } })])
  assert.equal(find(tree, n => n.type === 'Svg').length, 0)
  assert.equal(find(tree, n => n.props?.borderStyle !== undefined).length, 0)
  assert.ok(textOf(tree).includes('[running]'))
  assert.ok(/[█▓░]/.test(textOf(tree)))
})

// ---- the hook

function world(surface = 'terminal') {
  const f = fakeEngine()
  f.surface = surface
  f.$.ui.resolve = () => (f.surface === 'desktop' ? desktopUi : terminalUi)
  return f
}
const setState = async (f, b, hs = []) => {
  await f.$.state.set({ key: 'build' }, b)
  await f.$.state.set({ key: 'helpers' }, hs)
}
const render = (f, props = {}) => onPanelRender(f.$, { surface: f.surface, props: { bodyColumns: 40, placement: 'dock', ...props } }, async () => null)

test('hook: no build draws the empty state; a build draws the panel', async () => {
  const f = world()
  assert.ok(hasText(await render(f), EMPTY_TEXT))
  await setState(f, build(), [helper(0)])
  assert.ok(hasText(await render(f), 'AGENTS'))
})

test('hook: Clear press clears a finished build', async () => {
  const f = world('desktop')
  await setState(f, build({ finished: true, accepted: 4, finishedAt: NOW }), [helper(0, { state: 'finished' })])
  const [btn] = find(await render(f), n => n.type === 'Button')
  btn.props.onPress()
  await flush()
  await flush()
  assert.equal(f.read('build'), null)
  assert.deepEqual(f.read('helpers'), [])
})

test('hook: a drawing error returns the plain Text fallback, never throws', async () => {
  const f = world()
  await setState(f, build())
  f.$.ui.resolve = () => ({ ...terminalUi, Box: () => { throw new Error('boom') } })
  const r = await render(f)
  assert.equal(r.type, 'Text')
  assert.equal(textOf(r), FALLBACK_TEXT)
  f.$.state.get = async () => { throw new Error('state gone') }
  f.$.ui.resolve = () => terminalUi
  assert.equal(textOf(await render(f)), FALLBACK_TEXT)
})

test('wrapLines: never wider than asked, never loses a character', () => {
  const s = 'Rewrite the configuration loader so that every environment override is validated before startup · round 2'
  for (const px of [120, 200, 340]) {
    const lines = wrapLines(s, px, 13.5, 600)
    assert.ok(lines.every(l => textPx(l, 13.5, 600) <= px), String(px))
    assert.equal(lines.join(' '), s)
  }
  assert.deepEqual(wrapLines('', 100, 11), [''])
  assert.equal(wrapLines('x'.repeat(80), 100, 11).join(''), 'x'.repeat(80)) // one long word is split, not cut
})

test('longest realistic card text wraps with no ellipsis; the card grows and its height prop matches', () => {
  const t0 = { title: 'Rewrite the configuration loader so that every environment override is validated before startup', tier: 'careful' }
  const b = build({ tasks: [t0, ...tasks(3)], total: 4 })
  const h = helper(0, { description: t0.title, round: 2, model: 'claude-sonnet-5-5', effort: 'xhigh', contextTokens: 412000, costUsd: 12.34, steps: { done: 11, total: 12, note: 'validating the Windows path overrides and the fallback order' } })
  const f = helper(1, { state: 'finished', endedAt: NOW, steps: { done: 2, total: 6 } })
  for (const cols of [56, 40]) {
    const tree = draw(b, [h, f], desktopUi, { cols })
    for (const svg of find(tree, n => n.type === 'Svg')) {
      assert.ok(!svg.props.source.includes('…'), svg.props.alt)
      assert.equal(svg.props.height, svgHeight(svg.props.source))
    }
    const src = find(tree, n => n.props?.key === 'helper-a0')[0].props.children[0].props.source
    assert.ok(svgHeight(src) > CARD_H + CARD_GAP_PX)
    for (const part of ['careful', 'xhigh', '412k ctx', '$12.34', 'round 2', 'fallback order']) assert.ok(src.includes(part), part)
    assert.ok(find(tree, n => n.props?.key === 'helper-a1')[0].props.children[0].props.source.includes('steps not reported'))
  }
})

test('xml (names.ts): the one escape for SVG text and attributes, all four characters', async () => {
  const { xml } = await import('../hooks/names.ts')
  assert.equal(xml(`a & b < c > d "e"`), 'a &amp; b &lt; c &gt; d &quot;e&quot;')
  assert.equal(xml(42), '42')
})
