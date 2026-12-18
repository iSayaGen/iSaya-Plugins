// cost: what one model request of a helper would cost at API list prices.
//
// Pure: no `$`, never throws. The figures are estimates (a subscription is not
// billed per token); the UI labels them "est.".
//
// Price table: USD per million tokens, dated 2026-11-12.
// Source: Anthropic's published model pricing (input and output per model;
// cache write = 2x input for the 1 h cache, cache read = 0.1x input unless a
// rate is stated). Refresh from https://platform.claude.com/docs/en/about-claude/pricing.md
// The usage does not split cache writes by TTL; Claude Code caches for 1 hour,
// so writes are priced at the 1 h rate.

/** One model's rates, USD per million tokens. */
export type Price = { input: number; output: number; cacheWrite: number; cacheRead: number }

/** The token counts of one request (a turn.step `usage`). */
export type RequestUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

/** The date the table below was taken. */
export const PRICES_DATED = '2026-11-12'

const OPUS_OLD: Price = { input: 5, output: 25, cacheWrite: 10, cacheRead: 0.5 }

/** Rates by normalised model id (1 h cache-write column). */
export const PRICES: Readonly<Record<string, Price>> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheWrite: 16, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10, output: 50, cacheWrite: 20, cacheRead: 0.25 },
  'claude-fable-5': { input: 10, output: 50, cacheWrite: 20, cacheRead: 1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 8, cacheRead: 0.2 },
  'claude-opus-5': OPUS_OLD,
  'claude-opus-4-8': OPUS_OLD,
  'claude-opus-4-7': OPUS_OLD,
  'claude-opus-4-6': OPUS_OLD,
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 4, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite: 4, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheWrite: 6, cacheRead: 0.3 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite: 0.2, cacheRead: 0.01 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheWrite: 2, cacheRead: 0.1 },
}

/** Haiku 5.5 above HAIKU_TIER_TOKENS of prompt (input + cache read + cache write). */
export const HAIKU_55_LARGE: Price = { input: 0.5, output: 2.5, cacheWrite: 1, cacheRead: 0.05 }
export const HAIKU_TIER_TOKENS = 100_000

/** The row an id of a known family falls back to; an unknown family gets Opus 5.5. */
export const FAMILY_DEFAULT: Readonly<Record<string, string>> = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
}
export const UNKNOWN_DEFAULT = 'claude-opus-5-5'

/** An id as the table keys it: lower case, a `[1m]`-style suffix and a trailing date (`-20260101`) dropped. */
export function normalizeModelId(id: unknown): string {
  if (typeof id !== 'string') return ''
  return id
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/-\d{8}$/, '')
}

/** The table id a model is priced by: an exact id, else its family's default, else Opus 5.5. */
export function priceIdFor(modelId: unknown): string {
  const id = normalizeModelId(modelId)
  if (Object.hasOwn(PRICES, id)) return id
  for (const family of ['fable', 'opus', 'sonnet', 'haiku']) {
    if (id.includes(family)) return FAMILY_DEFAULT[family]!
  }
  return UNKNOWN_DEFAULT
}

/** The rates a model is priced at (Haiku 5.5's small-prompt tier; see requestCost for the switch). */
export function priceFor(modelId: unknown): Price {
  return PRICES[priceIdFor(modelId)]!
}

/** A whole, non-negative count; 0 for anything else. */
function n(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0
}

/** USD of one request: input, output, cache write (1 h rate) and cache read. 0 for no usage. */
export function requestCost(usage: RequestUsage | null | undefined, modelId: unknown): number {
  if (usage === null || typeof usage !== 'object') return 0
  const input = n(usage.input_tokens)
  const output = n(usage.output_tokens)
  const read = n(usage.cache_read_input_tokens)
  const write = n(usage.cache_creation_input_tokens)
  const id = priceIdFor(modelId)
  const p = id === 'claude-haiku-5-5' && input + read + write > HAIKU_TIER_TOKENS ? HAIKU_55_LARGE : PRICES[id]!
  return (input * p.input + output * p.output + write * p.cacheWrite + read * p.cacheRead) / 1_000_000
}

/** `$0.42` (2 decimals); `<$0.01` for an amount above 0 that rounds below a cent; `$0.00` for none. */
export function formatCost(usd: unknown): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return '$0.00'
  if (usd < 0.01) return '<$0.01'
  return `$${usd.toFixed(2)}`
}
