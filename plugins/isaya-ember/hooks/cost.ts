// cost: estimated cost of the next message. Pure: no engine calls, and
// prices are never fetched at run time.
//
// Every figure is an estimate from token counts, never billing data, and
// carries COST_LABEL. It covers the input side of the next request only:
// the prefix read from the cache (warm) or written to it again (cold), plus
// any new input tokens given. Output tokens are not included.

import { CACHE_TTL_MS } from './cache.ts'

/** The label every cost figure carries. */
export const COST_LABEL = 'est.'

/** USD per million tokens. write1h / write5m: cache writes at that lifetime. */
export type Rate = { input: number; write5m: number; write1h: number; read: number }
export type ModelFamily = 'fable' | 'opus' | 'sonnet' | 'haiku'
export type PriceEntry = {
  /** Display name of the family. */
  name: string
  /** The model id these prices are for; other versions of the family are priced the same (est.). */
  id: string
  rate: Rate
  /** A second rate card for prompts longer than `aboveTokens`. */
  above?: { aboveTokens: number; rate: Rate }
}

/**
 * THE price table. Estimates: Anthropic first-party API list prices per
 * million tokens, as cached in the claude-api skill on PRICES_AS_OF.
 * Cache writes cost 1.25x input (5 min) or 2x input (1 h). Subscription
 * usage is not billed per token; these show what the tokens are worth.
 * Older versions in a family (Opus 5, Fable 5.1, ...) differ: a family match
 * that is not the listed id is marked `exact: false`.
 */
export const PRICES_AS_OF = '2026-11-03'
export const PRICE_TABLE: Readonly<Record<ModelFamily, PriceEntry>> = {
  fable: { name: 'Fable', id: 'claude-fable-5-2', rate: { input: 8, write5m: 10, write1h: 16, read: 0.2 } },
  opus: { name: 'Opus', id: 'claude-opus-5-5', rate: { input: 4, write5m: 5, write1h: 8, read: 0.2 } },
  sonnet: { name: 'Sonnet', id: 'claude-sonnet-5-5', rate: { input: 2, write5m: 2.5, write1h: 4, read: 0.1 } },
  haiku: {
    name: 'Haiku',
    id: 'claude-haiku-5-5',
    rate: { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01 },
    above: { aboveTokens: 100_000, rate: { input: 0.5, write5m: 0.625, write1h: 1, read: 0.05 } },
  },
}

/** The families in the order the detail view lists them. */
export const FAMILIES: readonly ModelFamily[] = ['fable', 'opus', 'sonnet', 'haiku']

/** Cold sends write at the lifetime CACHE_TTL_MS assumes (1 h: 2x input). */
const COLD_WRITE: keyof Rate = CACHE_TTL_MS > 5 * 60 * 1000 ? 'write1h' : 'write5m'

/** The family a model id or name belongs to, or undefined when unknown. Survives prefixes, [1m] suffixes, aliases and display names. */
export function familyOf(model: string | undefined): ModelFamily | undefined {
  if (typeof model !== 'string') return undefined
  const m = model.toLowerCase()
  if (m.includes('fable') || m.includes('mythos')) return 'fable'
  if (m.includes('opus')) return 'opus'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('haiku')) return 'haiku'
  return undefined
}

/** The rate card for a family at a prompt size. */
export function rateFor(family: ModelFamily, promptTokens: number): Rate {
  const e = PRICE_TABLE[family]
  return e.above && promptTokens > e.above.aboveTokens ? e.above.rate : e.rate
}

export type CostEstimate = {
  family: ModelFamily
  name: string
  /** The priced id, and whether the model asked for is exactly that id. */
  id: string
  exact: boolean
  /** USD, the prefix read from cache. */
  warm: number
  /** USD, the prefix written to cache again (full cache write). */
  cold: number
  label: typeof COST_LABEL
}

export type CostResult = ({ known: true } & CostEstimate) | { known: false; model: string; label: typeof COST_LABEL }

/** A positive finite number as is, anything else 0 (token counts, sums; shared by keepwarm and reserve). */
export function num(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

function estimate(family: ModelFamily, prefixTokens: number, newTokens: number, model?: string): CostEstimate {
  const prefix = num(prefixTokens)
  const fresh = num(newTokens)
  const r = rateFor(family, prefix + fresh)
  const e = PRICE_TABLE[family]
  const extra = (fresh * r.input) / 1e6
  return {
    family,
    name: e.name,
    id: e.id,
    exact: typeof model === 'string' && model.toLowerCase().includes(e.id),
    warm: (prefix * r.read) / 1e6 + extra,
    cold: (prefix * r[COLD_WRITE]) / 1e6 + extra,
    label: COST_LABEL,
  }
}

/** Estimated cost of the next message for `model`; an unknown model gives `known: false` (no figures). */
export function nextMessageCost(model: string | undefined, prefixTokens: number, newTokens = 0): CostResult {
  const family = familyOf(model)
  if (!family) return { known: false, model: typeof model === 'string' ? model : '', label: COST_LABEL }
  return { known: true, ...estimate(family, prefixTokens, newTokens, model) }
}

/** The same estimate for every family, in FAMILIES order; `you` marks the current model's family. */
export function allModelCosts(model: string | undefined, prefixTokens: number, newTokens = 0): (CostEstimate & { you: boolean })[] {
  const mine = familyOf(model)
  return FAMILIES.map(f => ({ ...estimate(f, prefixTokens, newTokens, f === mine ? model : undefined), you: f === mine }))
}

/** USD as the band shows it: "$1.84", "$0.05", "<$0.01" for a small non-zero sum, "$0.00" for none. */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00'
  if (usd < 0.005) return '<$0.01'
  return `$${usd.toFixed(2)}`
}
