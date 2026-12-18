// Node tests of cost.ts: the price table, id normalisation, family fallback,
// the Haiku 5.5 tier switch and the money text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HAIKU_TIER_TOKENS, PRICES, formatCost, normalizeModelId, priceFor, priceIdFor, requestCost } from '../hooks/cost.ts'

const M = 1_000_000
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)
const all = { input_tokens: M, output_tokens: M, cache_creation_input_tokens: M, cache_read_input_tokens: M }

test('normalizeModelId drops case, a [1m] suffix and a trailing date', () => {
  assert.equal(normalizeModelId('Claude-Opus-5-5[1m]'), 'claude-opus-5-5')
  assert.equal(normalizeModelId('claude-sonnet-4-6-20251001'), 'claude-sonnet-4-6')
  assert.equal(normalizeModelId(' claude-haiku-4-5-20251001[1m] '), 'claude-haiku-4-5')
  assert.equal(normalizeModelId(undefined), '')
})

test('exact ids win; claude-opus-5-5 is not taken for claude-opus-5', () => {
  assert.equal(priceIdFor('claude-opus-5-5'), 'claude-opus-5-5')
  assert.equal(priceIdFor('claude-opus-5'), 'claude-opus-5')
  assert.equal(priceIdFor('claude-opus-4-7'), 'claude-opus-4-7')
  assert.equal(priceIdFor('claude-fable-5'), 'claude-fable-5')
  assert.equal(priceIdFor('claude-sonnet-4-6-20251001'), 'claude-sonnet-4-6')
})

test('an unknown id of a family takes the family default; an unknown family takes Opus 5.5', () => {
  assert.equal(priceIdFor('claude-fable-9'), 'claude-fable-5-2')
  assert.equal(priceIdFor('claude-opus-9-1'), 'claude-opus-5-5')
  assert.equal(priceIdFor('sonnet'), 'claude-sonnet-5-5')
  assert.equal(priceIdFor('us.anthropic.claude-haiku-7-v1:0'), 'claude-haiku-5-5')
  assert.equal(priceIdFor('some-other-model'), 'claude-opus-5-5')
  assert.equal(priceIdFor(''), 'claude-opus-5-5')
  assert.equal(priceIdFor(42), 'claude-opus-5-5')
  assert.deepEqual(priceFor('mystery'), PRICES['claude-opus-5-5'])
})

test('requestCost per family: input, output, 1 h cache write, cache read', () => {
  near(requestCost(all, 'claude-fable-5-2'), 8 + 40 + 16 + 0.2)
  near(requestCost(all, 'claude-opus-5-5'), 4 + 20 + 8 + 0.2)
  near(requestCost(all, 'claude-opus-4-6'), 5 + 25 + 10 + 0.5)
  near(requestCost(all, 'claude-sonnet-5-5'), 2 + 10 + 4 + 0.1)
  near(requestCost(all, 'claude-haiku-4-5'), 1 + 5 + 2 + 0.1)
  near(requestCost({ input_tokens: 1000, output_tokens: 500 }, 'claude-sonnet-4-6'), (1000 * 3 + 500 * 15) / M)
  near(requestCost(all, 'unknown-family'), 4 + 20 + 8 + 0.2)
})

test('Haiku 5.5 switches tier above 100K prompt tokens (input + cache read + cache write)', () => {
  const at = { input_tokens: HAIKU_TIER_TOKENS - 20, cache_read_input_tokens: 10, cache_creation_input_tokens: 10, output_tokens: 1000 }
  near(requestCost(at, 'claude-haiku-5-5'), ((HAIKU_TIER_TOKENS - 20) * 0.1 + 10 * 0.01 + 10 * 0.2 + 1000 * 0.5) / M)
  const over = { ...at, input_tokens: HAIKU_TIER_TOKENS - 19 }
  near(requestCost(over, 'claude-haiku-5-5'), ((HAIKU_TIER_TOKENS - 19) * 0.5 + 10 * 0.05 + 10 * 1 + 1000 * 2.5) / M)
})

test('zero, missing or bad usage costs 0', () => {
  assert.equal(requestCost({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 'claude-opus-5-5'), 0)
  assert.equal(requestCost(null, 'claude-opus-5-5'), 0)
  assert.equal(requestCost(undefined, 'claude-opus-5-5'), 0)
  assert.equal(requestCost({ input_tokens: Number.NaN, output_tokens: -5 }, 'claude-opus-5-5'), 0)
})

test('formatCost: two decimals, <$0.01 for tiny amounts, $0.00 for none', () => {
  assert.equal(formatCost(0.42), '$0.42')
  assert.equal(formatCost(0.4249), '$0.42')
  assert.equal(formatCost(12.5), '$12.50')
  assert.equal(formatCost(0.01), '$0.01')
  assert.equal(formatCost(0.0099), '<$0.01')
  assert.equal(formatCost(0.000001), '<$0.01')
  assert.equal(formatCost(0), '$0.00')
  assert.equal(formatCost(-1), '$0.00')
  assert.equal(formatCost(Number.NaN), '$0.00')
  assert.equal(formatCost(undefined), '$0.00')
})
