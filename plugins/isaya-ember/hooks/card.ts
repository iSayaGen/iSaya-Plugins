// card: the Show view's detail card, drawn as one SVG for the desktop (pure).
// Three zones: idle, in cache, next message costs. Wide bands put them side by
// side; narrower bands stack them. The keepwarm line and its button stay real
// elements under the card (an SVG cannot hold a button).
//
// Sizes: the desktop band is (bodyColumns + 5) * 12 CSS pixels wide.

import type { CacheModel, CostsModel, ReserveModel } from './view.ts'

/** The band's width in CSS pixels for a column count (desktop). */
export const bandPx = (columns: number): number => (columns + 5) * 12

/** From this width the three zones sit side by side. */
export const CARD_WIDE_PX = 720 // the card stays one row down to 70 columns with the 15-column keepwarm slot beside it

const C = {
  ink: '#ecebe8',
  muted: '#9a9893',
  empty: '#4a4844',
  line: '#3a3936',
  warm: '#d0605e',
  cold: '#5fb3d9',
  you: '#ff6a2b',
  /** The keepwarm reserve: the band's 5H yellow-orange (user's pick, 2026-11-12). */
  reserve: '#ffb020',
  chipText: '#1a1918',
} as const

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

type TextOpts = { size?: number; weight?: number; fill?: string; ls?: number; anchor?: 'start' | 'middle' | 'end' }
const txt = (x: number, y: number, s: string, o: TextOpts = {}): string =>
  `<text x="${x}" y="${y}" font-size="${o.size ?? 11}" font-weight="${o.weight ?? 700}" fill="${o.fill ?? C.muted}" letter-spacing="${o.ls ?? 0}" text-anchor="${o.anchor ?? 'start'}">${esc(s)}</text>`
const dot = (x: number, y: number, fill: string, r = 2.3): string => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`
const ring = (x: number, y: number, stroke: string): string => `<circle cx="${x}" cy="${y}" r="3.6" fill="none" stroke="${stroke}" stroke-width="1.5"/>`
const vline = (x: number, y: number, h: number): string => `<rect x="${x}" y="${y}" width="1" height="${h}" fill="${C.line}"/>`
const hline = (x: number, y: number, w: number): string => `<rect x="${x}" y="${y}" width="${w}" height="1" fill="${C.line}"/>`

/** A rounded chip with a word on it (WARM, COLD, YOU). Returns its width too. */
export function chip(x: number, y: number, word: string, bg: string, size = 10, ink: string = C.chipText): { svg: string; w: number; h: number } {
  const w = Math.round(word.length * size * 0.72 + 12)
  const h = Math.round(size + 7)
  const svg =
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.round(h / 3)}" fill="${bg}"/>` +
    txt(x + w / 2, y + h / 2 + size * 0.36, word, { size, weight: 800, fill: ink, ls: 0.6, anchor: 'middle' })
  return { svg, w, h }
}

/** Dot size and spacing in the card (sized to be easy to read at a glance). */
const R = 3.3
const STEP = 11

/** A row of `of` dots, `lit` of them coloured, fitting `width`. */
function dotRow(x: number, y: number, width: number, lit: number, of: number, fill: string): string {
  const n = Math.max(4, Math.min(of, Math.floor(width / STEP)))
  const on = of > 0 ? Math.round((lit * n) / of) : 0
  let d = ''
  for (let i = 0; i < n; i++) d += dot(x + R + i * STEP, y, i < on ? fill : C.empty, R)
  return d
}

/** The idle track: the time since the last reply as a solid bar, the rest as dots, a ring where the cache goes cold. */
function idleTrack(x: number, y: number, width: number, lit: number, of: number, fill: string): string {
  const n = Math.max(4, Math.min(of, Math.floor((width - 12) / STEP)))
  const on = of > 0 ? Math.max(0, Math.min(n, Math.round((lit * n) / of))) : 0
  let d = ''
  if (on > 0) d += `<rect x="${x}" y="${y - R}" width="${Math.max(2 * R, (on - 1) * STEP + 2 * R)}" height="${2 * R}" rx="${R}" fill="${fill}"/>`
  for (let i = on; i < n; i++) d += dot(x + R + i * STEP, y, C.empty, R)
  return d + ring(x + R + n * STEP + 3, y, C.cold)
}

/** The cache as a two-row dot grid: the share of the context window, the top row filled first, then the second. */
function cacheGrid(x: number, y: number, width: number, share: number, fill: string, reserve?: ReserveModel, windowTokens?: number): { svg: string; right: number } {
  const cols = Math.max(6, Math.floor(width / STEP))
  const lit = Math.max(share > 0 ? 1 : 0, Math.round(share * cols * 2))
  // The reserve takes dots from the END of the grid (last dot of row 2 backwards), over grey and, if they meet, over cache dots.
  // Measured: tokens / (window / (2 * cols)) dots, at least 1; no window size: none. Flat start value: one hollow dot.
  let rd = 0
  if (reserve) {
    if (!reserve.measured) rd = 1
    else if (windowTokens && windowTokens > 0 && reserve.tokens > 0) rd = Math.min(cols * 2, Math.max(1, Math.round((reserve.tokens * 2 * cols) / windowTokens)))
  }
  let d = ''
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < cols; i++) {
      const k = r * cols + i
      const cx = x + R + i * STEP
      const cy = y + r * STEP
      if (k >= cols * 2 - rd) {
        d += reserve && !reserve.measured ? `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${C.reserve}" stroke-width="1.4"/>` : dot(cx, cy, C.reserve, R)
      } else d += dot(cx, cy, k < lit ? fill : C.empty, R)
    }
  }
  return { svg: d, right: x + 2 * R + (cols - 1) * STEP }
}

/**
 * How many of a price stack's rows light up: an absolute scale (log), so cheap
 * cached messages show one row and a cold send of a big context fills the stack.
 * Never relative to the dearest model (that made every stack look full).
 */
export function priceRows(usd: number, rows = 6): number {
  if (!(usd > 0)) return 0
  return Math.max(1, Math.min(rows, Math.ceil(Math.log10(usd / 0.005) * 2)))
}

// ------------------------------------------------------------------ zones

function zoneIdle(x: number, y: number, w: number, m: CacheModel, compact: boolean): string {
  let g = txt(x, y + 14, 'IDLE', { size: 11, ls: 1.4 })
  if (m.state === 'none') return g + txt(x, y + 50, '—', { size: 32, weight: 600, fill: C.ink }) + txt(x, y + 96, 'nothing cached yet', { size: 11.5, weight: 500 })
  const warm = m.state === 'warm'
  const tint = warm ? C.warm : C.cold
  if (compact) {
    g += txt(x + 50, y + 14, m.idleText, { size: 16, weight: 700, fill: C.ink })
    g += idleTrack(x, y + 32, w - 110, m.idleDots, m.idleDotsOf, tint)
    g += txt(x + w, y + 36, warm ? `cold in ${m.minutesLeft}m` : 'went cold', { size: 11.5, weight: 600, fill: C.cold, anchor: 'end' })
    return g
  }
  g += txt(x, y + 50, m.idleText, { size: 34, weight: 600, fill: C.ink })
  g += idleTrack(x, y + 72, w - 4, m.idleDots, m.idleDotsOf, tint)
  g += txt(x, y + 96, 'last reply', { size: 11.5, weight: 500 })
  g += txt(x + w, y + 96, warm ? `cold in ${m.minutesLeft}m` : 'went cold', { size: 11.5, weight: 600, fill: C.cold, anchor: 'end' })
  return g
}

function zoneCache(x: number, y: number, w: number, m: CacheModel, windowTokens: number | undefined, compact: boolean, reserve?: ReserveModel): string {
  let g = txt(x, y + 14, 'IN CACHE', { size: 11, ls: 1.4 })
  if (m.state === 'none') return g + txt(x, y + 50, '0', { size: 32, weight: 600, fill: C.ink }) + txt(x, y + 96, 'new session', { size: 11.5, weight: 500 })
  const tint = m.state === 'warm' ? C.warm : C.cold
  const share = (m.contextPct ?? 0) / 100
  const shareText = m.contextPct === undefined ? 'context size unknown' : `${m.contextPct}% of the ${windowTokens ? fmtTokens(windowTokens) + ' ' : ''}context`
  if (compact) {
    g += txt(x + 80, y + 14, `${m.tokensText} tokens`, { size: 16, weight: 700, fill: C.ink })
    g += cacheGrid(x, y + 28, w - 170, share, tint, reserve, windowTokens).svg
    const tail = reserve ? `<tspan font-weight="700" fill="${C.reserve}">${esc(` · ${reserveText(reserve)}`)}</tspan>` : ''
    g += `<text x="${x + w}" y="${y + 36}" font-size="11.5" font-weight="500" fill="${C.muted}" letter-spacing="0" text-anchor="end">${esc(shareText)}${tail}</text>`
    return g
  }
  g += `<text x="${x}" y="${y + 50}" font-weight="600" fill="${C.ink}"><tspan font-size="34">${esc(m.tokensText)}</tspan><tspan font-size="14" font-weight="500" fill="${C.muted}" dx="7">tokens</tspan></text>`
  const grid = cacheGrid(x, y + 67, w - 6, share, tint, reserve, windowTokens)
  g += grid.svg
  g += txt(x, y + 96, shareText, { size: 11.5, weight: 500 })
  if (reserve) g += txt(grid.right, y + 96, reserveText(reserve), { size: 11.5, weight: 700, fill: C.reserve, anchor: 'end' })
  return g
}

function zoneCosts(x: number, y: number, w: number, m: CostsModel): string {
  const head = `NEXT MESSAGE COSTS, ${m.mode === 'warm' ? 'CACHED' : 'COLD'} · ${m.label.toUpperCase()}`
  let g = txt(x, y + 14, head, { size: 11, ls: 1.4 })
  if (m.rows.length === 0) return g + txt(x, y + 52, 'Appears after the first reply.', { size: 11.5, weight: 500 })
  const tint = m.mode === 'warm' ? C.warm : C.cold
  const colW = Math.max(70, Math.min(104, Math.floor(w / m.rows.length)))
  const base = y + 96 // bottom line (model names)
  const rows = 6
  const step = 7.5
  const r0 = 2.8
  m.rows.forEach((r, i) => {
    const cx = x + i * colW
    // 3 x 6 dot stack, filled from the bottom on an absolute scale
    const lit = priceRows(r.usd, rows)
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < 3; col++) {
        const on = row < lit
        g += dot(cx + r0 + col * step, base - r0 - row * step, on ? (r.you ? tint : C.muted) : C.empty, r0)
      }
    }
    const tx = cx + 27
    if (r.you) g += chip(tx, base - 44, 'YOU', C.warm, 9).svg
    g += txt(tx, base - 15, r.text, { size: 14.5, weight: 700, fill: r.you ? C.ink : C.muted })
    g += txt(tx, base, r.name.toUpperCase(), { size: 10, weight: 800, fill: r.you ? C.you : C.muted, ls: 0.8 })
  })
  return g
}

/** The reserve's label in the card: "~75k reserve" (the card's own token format) or "5% reserve · learning". */
function reserveText(r: ReserveModel): string {
  return r.measured ? `~${fmtTokens(r.tokens)} reserve` : `${r.percent}% reserve · learning`
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M`.replace('.0M', 'M')
  if (n >= 1_000) return `${Math.round(n / 100) / 10}k`.replace('.0k', 'k')
  return String(n)
}

// ------------------------------------------------------------------ the card

/** The detail card for a band `W` px wide. Wide: three zones in a row; else stacked. */
export function cardSvg(cache: CacheModel, costs: CostsModel, W: number, windowTokens?: number, keepwarm?: { text: string; on: boolean }, reserve?: ReserveModel): { source: string; w: number; h: number; alt: string } {
  let g: string
  let H: number
  if (W >= CARD_WIDE_PX) {
    H = 122
    const pad = 13
    // idle and cache take a quarter each; the costs get the rest (4 models need about 330 px)
    const zoneW = Math.floor((W - 2 * pad) * 0.25)
    const x2 = pad + zoneW + 24
    const x3 = x2 + zoneW + 24
    g =
      hline(pad, 4, W - 2 * pad) +
      zoneIdle(pad, 12, zoneW, cache, false) + vline(pad + zoneW + 12, 22, 92) +
      zoneCache(x2, 12, zoneW, cache, windowTokens, false, reserve) + vline(x2 + zoneW + 12, 22, 92) +
      zoneCosts(x3, 12, W - x3 - pad, costs)
  } else {
    H = 222
    const pad = 13
    const w = W - 2 * pad
    g =
      hline(pad, 4, w) +
      zoneIdle(pad, 8, w, cache, true) + hline(pad, 52, w) +
      zoneCache(pad, 58, w, cache, windowTokens, true, reserve) + hline(pad, 108, w) +
      zoneCosts(pad, 114, w, costs)
  }
  // Keepwarm's state, one small line in the top-right corner (the switch itself is the dot in the band's top row).
  if (keepwarm) {
    g = `<g transform="translate(0 16)">${g}</g>` + txt(W - 13, 13, keepwarm.text.toUpperCase(), { size: 10, ls: 1.2, fill: keepwarm.on ? '#3ccf8e' : C.muted, anchor: 'end' })
    H += 16
  }
  const source =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<style>text{font-family:system-ui,'Segoe UI',sans-serif}</style>` + g + '</svg>'
  const alt = cache.state === 'none' ? 'Nothing cached yet' : `${cache.state === 'warm' ? 'Warm' : 'Cold'}, idle ${cache.idleText}, ${cache.tokensText} tokens in cache`
  return { source, w: W, h: H, alt }
}
