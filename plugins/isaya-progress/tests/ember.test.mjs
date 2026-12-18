// Node tests of the ember sprite (hooks/ember.ts): pure, no engine.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { EMBER_GRID, blend, emberGlyph, emberSvg, modelFamily, tierFamily, tierOf } from '../hooks/ember.ts'

test('tierFamily: the model a planned tier runs on; no or unknown tier stays unknown', () => {
  assert.deepEqual(['light', 'medium', ' Careful ', 'heavy', 'fable'].map(tierFamily), ['haiku', 'sonnet', 'opus', 'opus', 'fable'])
  for (const t of [undefined, '', 'nope', 'toString']) assert.equal(tierFamily(t), undefined, String(t))
})

test('the grid is 12 x 10', () => {
  assert.equal(EMBER_GRID.length, 10)
  for (const row of EMBER_GRID) assert.equal(row.length, 12)
})

test('model family from an id; tier names read in any case; unknown tier = medium', () => {
  assert.equal(modelFamily('claude-opus-5-5'), 'opus')
  assert.equal(modelFamily('claude-haiku-5-5[1m]'), 'haiku')
  assert.equal(modelFamily('Sonnet'), 'sonnet')
  assert.equal(modelFamily('claude-fable-5-2'), 'fable')
  assert.equal(modelFamily('gpt-x'), undefined)
  assert.equal(modelFamily(undefined), undefined)
  assert.equal(tierOf('Careful'), 'careful')
  assert.equal(tierOf(' heavy '), 'heavy')
  assert.equal(tierOf('huge'), 'medium')
  assert.equal(tierOf(undefined), 'medium')
})

test('emberSvg: size by tier and scale, crisp, 12 x 10 viewBox, bob that stops under reduced motion', () => {
  const svg = emberSvg('claude-opus-5-5', 'light')
  assert.match(svg, /^<svg /)
  assert.match(svg, /viewBox="0 0 12 10"/)
  assert.match(svg, /shape-rendering="crispEdges"/)
  assert.match(svg, /width="15.6" height="13"/) // 12 x 1.3, 10 x 1.3
  assert.match(svg, /@keyframes/)
  assert.match(svg, /prefers-reduced-motion:reduce/)
  assert.match(emberSvg('opus', 'medium'), /width="20.4" height="17"/)
  assert.match(emberSvg('opus', 'careful'), /width="25.2" height="21"/)
  assert.match(emberSvg('opus', 'heavy'), /width="30" height="25"/)
  assert.match(emberSvg('opus', 'fable'), /width="30" height="25"/)
  assert.match(emberSvg('opus', 'nope'), /width="20.4" height="17"/)
  assert.match(emberSvg('opus', 'heavy', 2), /width="60" height="50"/)
  assert.match(emberSvg('opus', 'heavy', -1), /width="30" height="25"/)
})

test('emberSvg: colours by family; eyes; an unknown model is Opus at 60 %', () => {
  const colours = {
    haiku: ['#fff1b8', '#ffd36e'],
    sonnet: ['#ffb070', '#ffd36e'],
    opus: ['#ff5a2c', '#ffb347'],
    fable: ['#b48cff', '#7fe7ff'],
  }
  for (const [fam, [body, tip]] of Object.entries(colours)) {
    const svg = emberSvg(`claude-${fam}-5`, 'medium')
    assert.ok(svg.includes(`fill="${body}"`), `${fam} body`)
    assert.ok(svg.includes(`fill="${tip}"`), `${fam} tip`)
    assert.ok(svg.includes('fill="#1a1918"'), `${fam} eyes`)
    assert.ok(!svg.includes('opacity='), `${fam} not faded`)
  }
  const unknown = emberSvg(undefined, 'medium')
  assert.ok(unknown.includes('fill="#ff5a2c"'))
  assert.ok(unknown.includes('opacity="0.6"'))
})

test('emberGlyph: small for light and medium, large for careful, heavy and fable; colour of the body', () => {
  assert.deepEqual(emberGlyph('claude-haiku-5-5', 'light'), { char: '▴', color: '#fff1b8' })
  assert.deepEqual(emberGlyph('sonnet', 'medium'), { char: '▴', color: '#ffb070' })
  assert.deepEqual(emberGlyph('opus', 'careful'), { char: '▲', color: '#ff5a2c' })
  assert.deepEqual(emberGlyph('opus', 'heavy'), { char: '▲', color: '#ff5a2c' })
  assert.deepEqual(emberGlyph('fable', 'fable'), { char: '▲', color: '#b48cff' })
  assert.deepEqual(emberGlyph('opus', undefined), { char: '▴', color: '#ff5a2c' })
  // Unknown model: Opus body at 60 % over the card.
  assert.deepEqual(emberGlyph('mystery', 'heavy'), { char: '▲', color: blend('#ff5a2c', '#232220', 0.6) })
  assert.equal(blend('#ff5a2c', '#232220', 0.6), '#a74427')
  assert.equal(blend('#ffffff', '#000000', 1), '#ffffff')
})
