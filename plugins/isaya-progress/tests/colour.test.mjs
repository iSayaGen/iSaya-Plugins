// Node tests of the bar's colour switch (hooks/colour.ts, bar.ts, command.ts): lavender or heat,
// kept in $.store, toggled by the percent Button or /isaya-progress colour.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { COLOUR_KEY, HEAT, heatTrack, readBarColour, setBarColour, solidColour } from '../hooks/colour.ts'
import { COLORS, drawBar, trackSvg } from '../hooks/bar.ts'
import { runOption } from '../hooks/command.ts'
import { fakeEngine } from './fake-engine.mjs'

const M = {
  title: 'Ship it', finished: false, accepted: 2, total: 6, running: 1, percent: 40,
  doneShare: 0.4, runShare: 0.6, label: 'Tasks 2/6 · 1 running', shortLabel: '2/6', finishedLabel: 'Build finished · 6/6 · 41m', crew: [],
}

test('readBarColour: lavender when unset or junk; setBarColour toggles, sets, stores and redraws', async () => {
  const f = fakeEngine()
  assert.equal(await readBarColour(f.$), 'lavender')
  f.store.set(COLOUR_KEY, 'purple')
  assert.equal(await readBarColour(f.$), 'lavender')
  const before = f.invalidates
  assert.equal(await setBarColour(f.$, 'toggle'), 'heat')
  assert.equal(f.store.get(COLOUR_KEY), 'heat')
  assert.equal(f.invalidates, before + 1)
  assert.equal(await setBarColour(f.$, 'toggle'), 'lavender')
  assert.equal(await setBarColour(f.$, 'heat'), 'heat')
  assert.equal(await setBarColour(f.$, 'heat'), 'heat')
})

test('heat track: the build colour becomes one gradient across the width; no lavender left', () => {
  const lav = trackSvg(M, 400, false)
  const heat = trackSvg(M, 400, false, 'heat')
  assert.ok(lav.includes(COLORS.build))
  assert.ok(!heat.includes(COLORS.build))
  assert.ok(heat.includes('linearGradient id="isaya-heat"') && heat.includes('x2="400"'))
  for (const c of HEAT) assert.ok(heat.includes(c))
  assert.ok(heat.includes('fill="#1a1918"')) // dark label on the pill
  const fin = trackSvg({ ...M, finished: true }, 400, false, 'heat')
  assert.ok(fin.includes('stroke="url(#isaya-heat)"'))
  assert.equal(heatTrack('<svg width="9">x</svg>', 9, '#aaa', '#bbb'), '<svg width="9"><defs><linearGradient id="isaya-heat" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="9" y2="0"><stop offset="0" stop-color="#ffb020"/><stop offset="0.5" stop-color="#ff6a2b"/><stop offset="1" stop-color="#e0393e"/></linearGradient></defs>x</svg>')
})

test('solidColour: lavender as given; heat = its start while running, its middle when finished', () => {
  assert.equal(solidColour('lavender', '#9e98f2', false), '#9e98f2')
  assert.equal(solidColour('heat', '#9e98f2', false), HEAT[0])
  assert.equal(solidColour('heat', '#9e98f2', true), HEAT[1])
})

// Plain-object elements, as bar.test.mjs uses.
const el = type => props => ({ type, props })
const UI = { Box: el('Box'), Text: el('Text'), Button: el('Button'), Svg: el('Svg') }
const all = (n, out = []) => {
  if (n && typeof n === 'object') {
    out.push(n)
    for (const c of n.props?.children ?? []) all(c, out)
  }
  return out
}

test('desktop: the percent is a plain dim Button that presses the colour switch; the terminal keeps it as text', () => {
  let pressed = 0
  const press = { onPanel() {}, onClose() {}, onColour: () => pressed++ }
  const desk = all(drawBar(UI, M, { cols: 120, desktop: true, press, colour: 'heat' }))
  const btn = desk.find(n => n.type === 'Button' && n.props.key === 'colour')
  assert.ok(btn)
  assert.equal(btn.props.label, '40%')
  assert.equal(btn.props.plain, true)
  assert.equal(btn.props.dimColor, true)
  btn.props.onPress()
  assert.equal(pressed, 1)
  const dot = desk.find(n => n.type === 'Svg' && n.props.width === 10)
  assert.ok(dot.props.source.includes(HEAT[0]))
  const term = all(drawBar(UI, M, { cols: 120, desktop: false, press, colour: 'heat' }))
  assert.equal(term.find(n => n.type === 'Button' && n.props.key === 'colour'), undefined)
  assert.ok(term.some(n => n.type === 'Text' && n.props.children?.[0] === '40%'))
  assert.ok(term.some(n => n.type === 'Text' && n.props.color === HEAT[0])) // terminal track in heat's start colour
})

test('/isaya-progress colour toggles; colour heat / color lavender set it', async () => {
  const f = fakeEngine()
  assert.equal(await runOption(f.$, 'colour'), 'Bar colour: heat.')
  assert.equal(await runOption(f.$, 'Color  Lavender'), 'Bar colour: lavender.')
  assert.equal(await runOption(f.$, 'colour heat'), 'Bar colour: heat.')
  assert.match(await runOption(f.$, 'colour pink'), /^Unknown option/)
})
