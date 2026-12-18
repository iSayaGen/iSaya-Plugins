// panel: the agents panel (the Pane `isaya-progress`, opened by visibility.ts).
// Header, finished line, Running, Finished (foldable), Planned (foldable).
//
// It only draws from the build and helpers in $.state and never writes state
// while drawing (the Clear button writes in its onPress, through command.ts).
// The engine draws the frame and its close mark: no own frame, no own close mark.
//
// Desktop (layout A): the header, every card and the finished line
// are Svgs drawn at the pane's px width with explicit width and height (the desktop stretches an
// Svg to its slot); the 6 px gap between cards is drawn into each Svg. Never `gap`.
// The terminal gets Text lines only (no boxes, no Svg).
// No JSX: plain element constructors, so Node can load this.

import type { EngineInterface, MatchedHook } from 'claude-code'
import { COLORS, formatElapsed } from './bar.ts'
import { clearFinished } from './command.ts'
import { formatCost } from './cost.ts'
import { blend, emberGlyph, emberSvg, modelFamily, svgSize, tierFamily } from './ember.ts'
import { xml } from './names.ts'
import { counts, DEFAULT_PANEL, readBuild, readHelpers, readPanel, togglePanelGroup, weightedShares } from './state.ts'
import { PANEL_ID } from './visibility.ts'
import type { Build, Helper, PanelPrefs, Task } from '../types'

/** Colours of the panel beyond the bar's (design pick, 2026-11-12). No green. */
export const PANEL_COLORS = {
  card: '#2b2a27',
  grey: '#5a5853',
  accent: '#ff5a2c',
  rose: '#ff5c8a',
} as const

/** Step strip height in px, desktop. */
export const STRIP_H = 6
/** Widest terminal strip in cells. */
export const TEXT_STRIP_CELLS = 30
/** Longest text kept before the engine's own truncation (a safety cap). */
const TEXT_MAX = 400

// ------------------------------------------------------------------ pure

const clip = (s: unknown, max = TEXT_MAX): string => {
  const t = typeof s === 'string' ? s.trim() : ''
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const share = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0)

/** `claude-sonnet-5-5` → `sonnet 5.5`; a family with no version → `opus`; unknown ids stay as given (cut). */
export function shortModel(id: string | undefined): string | undefined {
  if (typeof id !== 'string' || id.trim() === '') return undefined
  const fam = modelFamily(id)
  if (fam === undefined) return clip(id, 24)
  // Version digits only straight after the family (`opus-5-5`); a date like `-20251101` is 8 digits and skipped.
  const m = new RegExp(`${fam}[-.](\\d{1,2})(?:[-.](\\d{1,2}))?(?![\\d])`).exec(id.toLowerCase())
  return m ? `${fam} ${m[1]}${m[2] !== undefined ? `.${m[2]}` : ''}` : fam
}

/** `41k ctx` (or the plain count below 1000). */
export function formatContext(tokens: number | undefined): string | undefined {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return undefined
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k ctx` : `${Math.round(tokens)} ctx`
}

export type MetaSeg = { t: string; bold?: boolean }

/** The helper's second line as pieces (the steps count `3/6` is bold on the desktop), unknown parts left out. */
export function helperMetaSegs(h: Helper, now: number): MetaSeg[] {
  const groups: MetaSeg[][] = []
  const model = shortModel(h.model)
  if (model !== undefined) groups.push([{ t: model }])
  if (h.effort !== undefined && h.effort !== null && String(h.effort) !== '') groups.push([{ t: String(h.effort) }])
  if (h.steps && Number.isFinite(h.steps.total) && h.steps.total > 0) groups.push([{ t: `${h.steps.done}/${h.steps.total}`, bold: true }, { t: ' steps' }])
  const ctx = formatContext(h.contextTokens)
  if (ctx !== undefined) groups.push([{ t: ctx }])
  if (typeof h.costUsd === 'number' && Number.isFinite(h.costUsd)) groups.push([{ t: `${formatCost(h.costUsd)} est.` }])
  const end = h.endedAt !== undefined ? h.endedAt : now
  if (Number.isFinite(end - h.startedAt)) groups.push([{ t: formatElapsed(end - h.startedAt) }])
  const out: MetaSeg[] = []
  groups.forEach((g, i) => out.push(...(i > 0 ? [{ t: ' · ' }] : []), ...g))
  return out
}

/** The helper's second line, unknown parts left out: `sonnet 5.5 · high · 3/6 steps · 41k ctx · $0.42 est. · 6m`. */
export function helperMeta(h: Helper, now: number): string {
  return helperMetaSegs(h, now).map(x => x.t).join('')
}

/** The helper's title: its description (or a stand-in), with ` · round 2` from round 2 on. */
export function helperTitle(h: Helper, build: Build): string {
  const task = h.taskIndex !== undefined ? build.tasks[h.taskIndex] : undefined
  const base = clip(h.description) || clip(task?.title) || 'Helper'
  return h.round > 1 ? `${base} · round ${h.round}` : base
}

/** Total of the helpers' estimated costs (USD). */
export function totalCost(helpers: readonly Helper[]): number {
  let sum = 0
  for (const h of helpers) if (typeof h.costUsd === 'number' && Number.isFinite(h.costUsd)) sum += h.costUsd
  return sum
}

/** Running helpers first, then the rest; each group keeps its order. */
export function orderHelpers(helpers: readonly Helper[]): Helper[] {
  return [...helpers.filter(h => h.state === 'running'), ...helpers.filter(h => h.state !== 'running')]
}

export type PlannedRow = { n: number; title: string; tier: string | undefined; waitsFor: number[] }

/** Tasks with no helper yet, in plan order (`n` is the 1-based task number). */
export function plannedRows(build: Build, helpers: readonly Helper[]): PlannedRow[] {
  const taken = new Set<number>()
  for (const h of helpers) if (h.taskIndex !== undefined) taken.add(h.taskIndex)
  const rows: PlannedRow[] = []
  build.tasks.forEach((t: Task, i: number) => {
    if (taken.has(i)) return
    rows.push({ n: i + 1, title: clip(t.title) || `Task ${i + 1}`, tier: t.tier, waitsFor: Array.isArray(t.waitsFor) ? t.waitsFor : [] })
  })
  return rows
}

/** `light · waits for 2, 3` (parts left out when unknown). */
export function plannedMeta(p: PlannedRow): string {
  const parts: string[] = []
  if (p.tier) parts.push(p.tier)
  if (p.waitsFor.length > 0) parts.push(`waits for ${p.waitsFor.join(', ')}`)
  return parts.join(' · ')
}

export type TagKind = 'running' | 'finished' | 'failed' | 'stopped'
/** Text and colours of a state tag. Running lavender, finished accent, failed and stopped rose. */
export function tagStyle(state: string): { label: string; color: string; tint: string } {
  const kind: TagKind = state === 'running' || state === 'finished' || state === 'stopped' ? state : 'failed'
  const color = kind === 'running' ? COLORS.build : kind === 'finished' ? PANEL_COLORS.accent : PANEL_COLORS.rose
  return { label: kind, color, tint: blend(color, PANEL_COLORS.card, kind === 'finished' ? 0.12 : kind === 'running' ? 0.14 : 0.12) }
}

/** The step strip's shares for one helper: done steps, and done plus the step running now. */
export function stepShares(h: Helper): { done: number; run: number } | undefined {
  const s = h.steps
  if (!s || !Number.isFinite(s.total) || s.total <= 0) return undefined
  const done = share(s.done / s.total)
  const run = h.state === 'running' && s.done < s.total ? share((s.done + 1) / s.total) : done
  return { done, run }
}

/** A strip as an SVG document `w` x `h` px, round ends: rest grey, running brighter grey, done lavender. */
export function stripSvg(doneShare: number, runShare: number, w: number, h = STRIP_H): string {
  const width = Math.max(h * 2, Math.round(w))
  const rx = h / 2
  const layer = (s: number): number => (s > 0 ? Math.min(width, Math.max(h, Math.round(width * s))) : 0)
  const rect = (ww: number, fill: string): string => (ww > 0 ? `<rect x="0" y="0" width="${ww}" height="${h}" rx="${rx}" fill="${fill}"/>` : '')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">` +
    rect(width, COLORS.line) +
    rect(layer(Math.max(share(runShare), share(doneShare))), PANEL_COLORS.grey) +
    rect(layer(share(doneShare)), COLORS.build) +
    '</svg>'
  )
}

/** `unreported`: a finished helper's steps it never reported done (drawn hollow, dim). */
export type SegState = 'done' | 'run' | 'todo' | 'unreported'
const SEG_GAP = 2 // px between two step segments

/** One rounded segment per item (done lavender, running brighter grey, rest line grey), 2 px apart; about `w` px wide, drawn size returned. */
export function segmentsSvg(states: readonly SegState[], w: number, h = STRIP_H): { source: string; w: number; h: number } {
  const n = Math.max(1, states.length)
  const segW = Math.max(4, Math.floor((Math.max(0, w) - SEG_GAP * (n - 1)) / n))
  const width = segW * n + SEG_GAP * (n - 1)
  const fill = (st: SegState): string => (st === 'done' ? COLORS.build : st === 'run' ? PANEL_COLORS.grey : COLORS.line) // unreported: rest grey here
  const rects = states.map((st, i) => `<rect x="${i * (segW + SEG_GAP)}" y="0" width="${segW}" height="${h}" rx="${h / 2}" fill="${fill(st)}"/>`).join('')
  return { source: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">${rects}</svg>`, w: width, h }
}

/** A helper that finished with fewer steps reported done than planned. */
export function stepsUnreported(h: Helper): boolean {
  const s = h.steps
  return h.state === 'finished' && s !== undefined && Number.isFinite(s.total) && s.total > 0 && s.done < s.total
}

/** Text shown for a finished helper's steps it never reported. */
export const UNREPORTED_TEXT = 'steps not reported'

/** Per-step states of one helper: done steps, the step running now, the rest (unreported once it finished). */
export function stepStates(h: Helper): SegState[] | undefined {
  const s = h.steps
  if (!s || !Number.isFinite(s.total) || s.total <= 0) return undefined
  const total = Math.min(60, Math.round(s.total))
  const done = Math.min(total, Math.max(0, Math.round(s.done)))
  const rest: SegState = h.state === 'finished' ? 'unreported' : 'todo'
  return Array.from({ length: total }, (_, i): SegState => (i < done ? 'done' : i === done && h.state === 'running' ? 'run' : rest))
}

/** Per-task states of the build, or undefined without a task list that matches the total (the strip then falls back). */
export function taskStates(build: Build, helpers: readonly Helper[]): SegState[] | undefined {
  if (build.tasks.length === 0 || build.tasks.length !== build.total) return undefined
  return build.tasks.map((_, i): SegState => {
    if (build.finished) return 'done'
    const hs = helpers.filter(h => h.taskIndex === i)
    if (hs.some(h => h.state === 'finished') || i < build.accepted) return 'done'
    return hs.some(h => h.state === 'running') ? 'run' : 'todo'
  })
}

/** A 1 px horizontal rule `w` x 1 px (the engine has no per-side borders). */
export function lineSvg(w: number): { source: string; w: number; h: number } {
  const width = Math.max(2, Math.round(w))
  return { source: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="1" viewBox="0 0 ${width} 1"><rect x="0" y="0" width="${width}" height="1" fill="${COLORS.line}"/></svg>`, w: width, h: 1 }
}

/** The terminal strip: █ done, ▓ running, ░ rest, `cells` wide (the counts add up to `cells`). */
export function textStrip(doneShare: number, runShare: number, cells: number): { done: string; run: string; rest: string } {
  const n = Math.max(1, Math.floor(cells))
  const done = Math.min(n, Math.round(share(doneShare) * n))
  const upTo = Math.min(n, Math.max(done, Math.round(share(runShare) * n)))
  return { done: '█'.repeat(done), run: '▓'.repeat(upTo - done), rest: '░'.repeat(n - upTo) }
}

export const EMPTY_TEXT = 'No build running. This panel opens by itself when /isaya-appbuilder reports its plan.'
export const FINISHED_TEXT = 'Build finished. This stays here until you close it.'
export const FALLBACK_TEXT = 'iSaya Progress: the panel could not be drawn.'

// ------------------------------------------------------- desktop Svg builders
// Pure string builders; the pixel values below are chosen by eye for the desktop's pane.
// Every card is an Svg of the pane's px width; text lives inside the Svg (the desktop stretches an Svg to its slot).

/** The panel's colours (the dark iSaya look). */
export const SVG_COLORS = {
  block: '#232220', line: '#3a3936', ink: '#ecebe8', muted: '#9a9893', dim: '#6f6d68',
  accent: '#ff5a2c', lav: '#9e98f2', run: '#5a5853', rose: '#ff5c8a', chipText: '#1a1918',
} as const
const C = SVG_COLORS
/** The strip's heat grade (done segments). */
export const HEAT = ['#ffb020', '#ff6a2b', '#e0393e'] as const
const FONT = "system-ui, 'Segoe UI', sans-serif"
const MONO = "'JetBrains Mono', Consolas, monospace"
const MASCOT = 48 // px box of the Ember drawn at the left of a card
/** Gap drawn under every card, in px (a margin unit is a whole text row on the desktop). */
export const CARD_GAP_PX = 6
// Heights in px: the header card, a helper card (its minimum: it grows with wrapped text), a planned row, the finished line.
export const HEADER_H = 108
export const CARD_H = 78
export const PLANNED_H = 52
export const FINISHED_LINE_H = 34

const r2 = (n: number): number => Math.round(n * 100) / 100
const TAB = 'style="font-variant-numeric:tabular-nums"'

/** The panel's drawn width in px: the pane's columns are about 8 px, less one column. */
export function panelWidth(bodyColumns: unknown): number {
  const cols = Number(bodyColumns) || 40
  return Math.max(240, Math.min(900, cols * 8 - 8))
}

/** `s` cut with an ellipsis to fit `px` at about `cw` px a character. */
export function fit(s: string, px: number, cw = 5.9): string {
  const n = Math.floor(px / cw)
  return s.length <= n ? s : n <= 1 ? '' : `${s.slice(0, n - 1)}…`
}

/**
 * Estimated px width of `s` in the panel's sans font. Deliberately on the wide side
 * (an underestimate is what cuts characters): narrow, wide, capital and digit glyphs
 * get their own em share; weight 600+ adds 7 %.
 */
export function textPx(s: string, size: number, weight = 400): number {
  let em = 0
  for (const ch of s) {
    if (/[ilj.,:;'!|ft()[\]Ir ]/.test(ch)) em += 0.32
    else if (/[mwMW@%&—]/.test(ch)) em += 0.92
    else if (/[A-Z]/.test(ch)) em += 0.7
    else if (/[0-9$]/.test(ch)) em += 0.6
    else em += 0.57
  }
  return em * size * (weight >= 600 ? 1.07 : 1)
}

/** `s` broken into lines no wider than `px` (at word breaks; a word too long for a line is split). Never cut. */
export function wrapLines(s: string, px: number, size: number, weight = 400): string[] {
  const words = s.split(/\s+/).filter(w => w !== '')
  const lines: string[] = []
  let cur = ''
  const fits = (x: string): boolean => textPx(x, size, weight) <= px
  for (let w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (fits(next)) { cur = next; continue }
    if (cur) lines.push(cur)
    cur = ''
    while (!fits(w) && w.length > 1) {
      let n = w.length - 1
      while (n > 1 && !fits(w.slice(0, n))) n--
      lines.push(w.slice(0, n))
      w = w.slice(n)
    }
    cur = w
  }
  if (cur || lines.length === 0) lines.push(cur)
  return lines
}

/** The `height` of an Svg source's root element. */
export function svgHeight(source: string): number {
  const m = /^<svg [^>]*?height="([\d.]+)"/.exec(source)
  return m ? Number(m[1]) : 0
}

/** 379000 → `379k`; 1_200_000 → `1.2M`; below 1000 the plain count. */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(Math.round(n / 100_000) / 10).toString()}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(Math.round(n))
}

/** Total of the helpers' context tokens. */
export function totalTokens(helpers: readonly Helper[]): number {
  let sum = 0
  for (const h of helpers) if (typeof h.contextTokens === 'number' && Number.isFinite(h.contextTokens)) sum += h.contextTokens
  return sum
}

const svgDoc = (W: number, H: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><style>text{font-family:${FONT}}</style>${body}</svg>`

/** A small uppercase label (9 px, 700, spaced). */
export function label(s: string, x0: number, y: number, fill: string = C.muted, anchor = 'start'): string {
  return `<text x="${x0}" y="${y}" font-size="9" font-weight="700" letter-spacing="0.9" fill="${fill}" text-anchor="${anchor}">${xml(s.toUpperCase())}</text>`
}

/** Text with the card's number style. */
export function t(x0: number, y: number, s: string, o: { size?: number; w?: number | string; fill?: string; end?: boolean; ls?: number } = {}): string {
  return `<text x="${x0}" y="${y}" font-size="${o.size ?? 11}"${o.w ? ` font-weight="${o.w}"` : ''} fill="${o.fill ?? C.muted}"${o.end ? ' text-anchor="end"' : ''}${o.ls ? ` letter-spacing="${o.ls}"` : ''} ${TAB}>${s}</text>`
}

/** The sprite from ember.ts nested at its centre (`dim` = a planned card's 45 % opacity). */
export function emberAt(model: string | undefined, tier: string | undefined, cx: number, cy: number, dim = false): string {
  const s = emberSvg(model, tier, 1.3)
  const size = svgSize(s) as { width?: number; height?: number }
  const w = size.width ?? 0
  const h = size.height ?? 0
  return s.replace('<svg ', `<svg x="${r2(cx - w / 2)}" y="${r2(cy - h / 2)}"${dim ? ' opacity="0.45"' : ''} `)
}

const gradient = (id: string, x0: number, w: number): string =>
  `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x0}" y1="0" x2="${r2(x0 + w)}" y2="0">${HEAT.map((c, i) => `<stop offset="${i / (HEAT.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient></defs>`

/** One continuous strip: rest grey, the running share, the done share in the heat gradient. */
export function weightedStrip(doneShare: number, runShare: number, x0: number, y: number, w: number, h: number, id: string): string {
  const d = share(doneShare)
  const r = Math.max(d, share(runShare))
  const bar = (frac: number, fill: string): string => (frac > 0 ? `<rect x="${x0}" y="${y}" width="${r2(Math.max(h, w * frac))}" height="${h}" rx="${h / 2}" fill="${fill}"/>` : '')
  return gradient(id, x0, w) + `<rect x="${x0}" y="${y}" width="${r2(w)}" height="${h}" rx="${h / 2}" fill="${C.line}"/>` + bar(r, C.run) + bar(d, `url(#${id})`)
}

/** One segment per state (done = heat gradient, running grey, rest line grey), 3 px apart; too many for 3 px each → one continuous strip. */
export function segs(states: readonly SegState[], x0: number, y: number, w: number, h: number, id: string): string {
  const n = states.length
  if (n === 0) return ''
  const gap = 3
  const sw = (w - gap * (n - 1)) / n
  if (sw < 3) {
    const done = states.filter(s => s === 'done').length
    const run = states.filter(s => s === 'run').length
    return weightedStrip(done / n, (done + run) / n, x0, y, w, h, id)
  }
  const fill = (st: SegState): string => (st === 'done' ? `url(#${id})` : st === 'run' ? C.run : C.line)
  // Unreported: a hollow dim pill (like the planned card's dashed outline: not known, not missing).
  const seg = (st: SegState, i: number): string => st === 'unreported'
    ? `<rect x="${r2(x0 + i * (sw + gap) + 0.5)}" y="${y + 0.5}" width="${r2(Math.max(1, sw - 1))}" height="${h - 1}" rx="${(h - 1) / 2}" fill="none" stroke="${C.dim}" stroke-width="1"/>`
    : `<rect x="${r2(x0 + i * (sw + gap))}" y="${y}" width="${r2(sw)}" height="${h}" rx="${h / 2}" fill="${fill(st)}"/>`
  return gradient(id, x0, w) + states.map(seg).join('')
}

export type ChipState = 'running' | 'finished' | 'failed' | 'stopped' | 'planned'
/** The solid state chip (or the plain PLANNED word), right edge at `xr`, top at `y`. */
export function chip(state: string, xr: number, y: number): string {
  if (state === 'planned') return `<text x="${xr}" y="${y + 11}" text-anchor="end" font-size="9" font-weight="800" letter-spacing="0.8" fill="${C.dim}">PLANNED</text>`
  const word = (state === 'running' || state === 'finished' || state === 'stopped' ? state : 'failed').toUpperCase()
  const color = state === 'running' ? HEAT[0] : state === 'finished' ? C.accent : C.rose
  const h = 15
  const w = word.length * 6.3 + 12
  return `<rect x="${r2(xr - w)}" y="${y}" width="${r2(w)}" height="${h}" rx="${h / 3}" fill="${color}"/><text x="${r2(xr - w / 2)}" y="${y + 11}" text-anchor="middle" font-size="9" font-weight="800" letter-spacing="0.8" fill="${C.chipText}">${word}</text>`
}

export type HeaderData = { title: string; phase: string; done: number; total: number; cost: string; tokens: string; time: string; tasks: readonly SegState[] | undefined; doneShare: number; runShare: number }

/** Width of a `label()` (uppercase, 9 px bold, 0.9 px letter spacing). */
const labelPx = (s: string): number => textPx(s.toUpperCase(), 9, 700) + 0.9 * s.length
/** Line step of the header title (16 px). */
const HEAD_LINE = 20

/** The header Svg: build title (wrapped), phase · a/b, the COST / TOKENS / TIME block and the task strip. W x 108, plus 20 per extra title line. */
export function header(W: number, b: HeaderData, id: string): string {
  const phase = `${b.phase} · ${b.done}/${b.total}`
  const lines = wrapLines(b.title, W - labelPx(phase) - 14, 16, 700)
  const dy = (lines.length - 1) * HEAD_LINE
  const top = 30 + dy
  const bh = 56
  const sw = W / 3
  const sec = (i: number, k: string, v: string, unit: string): string => {
    const sx = r2(i * sw + 12)
    // The value shrinks (never below 13 px) rather than run into the next third.
    const room = sw - 20 - (unit ? textPx(unit, 11.5) + 4 : 0)
    const size = Math.max(13, Math.min(21, r2(21 * room / Math.max(1, textPx(v, 21, 600)))))
    return label(k, sx, top + 18) +
      `<text x="${sx}" y="${top + 43}" font-size="${size}" font-weight="600" fill="${C.ink}" ${TAB}>${xml(v)}${unit ? `<tspan font-size="11.5" font-weight="500" fill="${C.muted}" dx="4">${unit}</tspan>` : ''}</text>`
  }
  const stripY = top + bh + 12
  const strip = b.tasks && b.tasks.length > 0 ? segs(b.tasks, 0, stripY, W, 6, id) : weightedStrip(b.doneShare, b.runShare, 0, stripY, W, 6, id)
  const title = lines.map((l, i) => `<text x="0" y="${18 + i * HEAD_LINE}" font-size="16" font-weight="700" fill="${C.ink}">${xml(l)}</text>`).join('')
  return svgDoc(W, HEADER_H + dy,
    title + label(phase, W, 17, C.muted, 'end') +
    `<rect x=".5" y="${top + 0.5}" width="${W - 1}" height="${bh - 1}" rx="10" fill="${C.block}" stroke="${C.line}"/>` +
    `<rect x="${r2(sw)}" y="${top + 12}" width="1" height="${bh - 24}" fill="${C.line}"/><rect x="${r2(sw * 2)}" y="${top + 12}" width="1" height="${bh - 24}" fill="${C.line}"/>` +
    sec(0, 'Cost', b.cost, 'est.') + sec(1, 'Tokens', b.tokens, '') + sec(2, 'Time', b.time, '') + strip)
}

export type CardData = {
  title: string
  /** 1-based plan step number when the helper matches a plan task; undefined otherwise. */
  step?: number
  state: string
  tier: string | undefined
  /** The raw model id (for the sprite colour). */
  model: string | undefined
  family: string | undefined
  effort: string | undefined
  ctx: string | undefined
  cost: string | undefined
  time: string
  steps: { done: number; total: number } | undefined
  note: string
  /** One state per step; undefined = no steps reported. */
  stepStates: readonly SegState[] | undefined
  /** Finished with fewer steps reported done than planned. */
  unreported: boolean
}

/** Width of the state chip drawn by `chip()` (PLANNED is a plain word). */
const chipPx = (state: string): number => {
  const word = state === 'planned' ? 'PLANNED' : state === 'running' || state === 'finished' || state === 'stopped' ? state : 'failed'
  return state === 'planned' ? labelPx(word) : word.length * 6.3 + 12
}
/** Line step of a card's title (13–13.5 px) and of its small lines (10.5–11.5 px). */
const TITLE_LINE = 17
const SMALL_LINE = 15

/**
 * A running/finished helper card, layout A (tier shown). W x 78 when every line fits,
 * taller when the title, the meta line or the note wraps; plus the gap drawn under it.
 * Nothing is cut: long text wraps onto more lines.
 */
export function card(W: number, c: CardData, id: string): string {
  const tx = MASCOT + 6
  const tw = W - tx - 12
  const xr = W - 10
  const stats = [c.ctx, c.cost, c.time].filter(s => s !== undefined && s !== '').join(' · ')
  const rest = [c.family, c.effort].filter(s => s !== undefined && s !== '') as string[]
  const left = [...(c.tier ? [c.tier] : []), ...rest].join(' · ')
  // The step number leads the line (bold mono ink, dim dot): ~7 px a mono digit at 11 px plus ~10 px for ` · `.
  const lead = c.step !== undefined ? String(c.step) : ''
  const leadPx = lead ? lead.length * 7 + (left ? 10 : 0) : 0

  // Title: wraps beside the chip.
  const titles = wrapLines(c.title, xr - chipPx(c.state) - 8 - tx, 13.5, 600)
  let y = 23 + (titles.length - 1) * TITLE_LINE
  const parts: string[] = titles.map((l, i) => `<text x="${tx}" y="${23 + i * TITLE_LINE}" font-size="13.5" font-weight="600" fill="${C.ink}">${xml(l)}</text>`)

  // Meta: `3 · careful · opus · high` left, stats right; stats move to their own line when both do not fit.
  const statsPx = stats ? textPx(stats, 10.5) : 0
  const together = leadPx + textPx(left, 11) + 12 + statsPx <= tw
  const metaLines = left ? wrapLines(left, together ? tw - statsPx - 12 - leadPx : tw - leadPx, 11) : ['']
  if (left || lead || stats) {
    y += 17
    metaLines.forEach((l, i) => {
      if (i > 0) y += SMALL_LINE
      const first = i === 0
      const head = first && lead ? `<tspan font-family="${MONO}" fill="${C.ink}" font-weight="700">${lead}</tspan>${l ? `<tspan fill="${C.dim}"> · </tspan>` : ''}` : ''
      const body = first && c.tier && l.startsWith(c.tier) ? `<tspan fill="${C.ink}" font-weight="600">${xml(c.tier)}</tspan>${xml(l.slice(c.tier.length))}` : xml(l)
      if (head || body) parts.push(t(first ? tx : tx + leadPx, y, head + body))
    })
    if (stats) {
      if (!together && (left || lead)) y += SMALL_LINE
      parts.push(together ? t(xr, y, xml(stats), { size: 10.5, end: true }) : t(tx, y, xml(stats), { size: 10.5 }))
    }
  }

  // Steps: `4/6 · note` (the helper's own note wins; else the fallback for unreported steps), wrapped.
  if (c.steps) {
    const done = `${c.steps.done}/${c.steps.total}`
    const tail = c.note || (c.unreported ? UNREPORTED_TEXT : '')
    const tailFill = c.note ? C.muted : C.dim
    const lines = wrapLines(tail ? `${done} · ${tail}` : done, tw, 11.5, 600)
    y += 17
    lines.forEach((l, i) => {
      if (i > 0) y += SMALL_LINE
      const s = i === 0 && l.startsWith(done)
        ? `<tspan font-weight="700">${done}</tspan>${l.length > done.length ? `<tspan fill="${tailFill}">${xml(l.slice(done.length))}</tspan>` : ''}`
        : `<tspan fill="${tailFill}">${xml(l)}</tspan>`
      parts.push(`<text x="${tx}" y="${y}" font-size="11.5" fill="${C.ink}" ${TAB}>${s}</text>`)
    })
  }
  const segY = c.steps ? y + 8 : Math.max(65, y + 25)
  const H = Math.max(CARD_H, segY + 4 + 9)
  const states: readonly SegState[] = c.stepStates ?? [c.state === 'finished' ? 'done' : c.state === 'running' ? 'run' : 'todo']
  return svgDoc(W, H + CARD_GAP_PX,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10" fill="${C.block}" stroke="${C.line}"/>` +
    emberAt(c.model, c.tier, MASCOT / 2 + 5, H / 2 - 2) +
    parts.join('') + chip(c.state, xr, 11) + segs(states, tx, segY, tw, 4, id))
}

export type PlannedData = { n: number; title: string; tier: string | undefined; model: string | undefined; effort: string | undefined; waitsFor: readonly number[] }

/** A planned card: dashed border, dimmed ember. W x 52 when every line fits, taller when the title or meta wraps; plus the gap drawn under it. */
export function planned(W: number, p: PlannedData): string {
  const tx = MASCOT + 6
  const meta = [p.tier, shortModel(p.model), p.effort, p.waitsFor.length > 0 ? `waits for ${p.waitsFor.join(', ')}` : undefined].filter(s => s !== undefined && s !== '').join(' · ')
  const titles = wrapLines(`${p.n}. ${p.title}`, W - 10 - chipPx('planned') - 8 - tx, 13, 600)
  const parts = titles.map((l, i) => `<text x="${tx}" y="${22 + i * TITLE_LINE}" font-size="13" font-weight="600" fill="${C.muted}">${xml(l)}</text>`)
  let y = 22 + (titles.length - 1) * TITLE_LINE
  if (meta) {
    y += 17
    wrapLines(meta, W - tx - 12, 11).forEach((l, i) => {
      if (i > 0) y += SMALL_LINE
      parts.push(t(tx, y, xml(l), { fill: C.dim }))
    })
  }
  const H = Math.max(PLANNED_H, y + 13)
  return svgDoc(W, H + CARD_GAP_PX,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="10" fill="none" stroke="${C.line}" stroke-dasharray="4 3"/>` +
    // Colour = the model the tier will run on; the text above names no model until a helper has one.
    emberAt(p.model ?? tierFamily(p.tier), p.tier, MASCOT / 2 + 5, H / 2, true) +
    parts.join('') + chip('planned', W - 10, 9))
}

/** The lavender outline line of a finished build. W x 34 (16 more per wrapped line), plus the gap drawn under it. */
export function finishedLine(W: number, s: string): string {
  const lines = wrapLines(s, W - 32, 12.5, 700)
  const H = FINISHED_LINE_H + (lines.length - 1) * 16
  const text = lines.map((l, i) => `<text x="${W / 2}" y="${21.5 + i * 16}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${C.lav}">${xml(l)}</text>`).join('')
  return svgDoc(W, H + CARD_GAP_PX,
    `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="${lines.length > 1 ? 12 : 16.5}" fill="none" stroke="${C.lav}"/>${text}`)
}

// ------------------------------------------------------- card data (pure)

/** The model as the card shows it: the family only (`opus`). */
const familyOf = (model: string | undefined): string | undefined => (model ? modelFamily(model) ?? shortModel(model) : undefined)

/** What a helper card shows, from the helper and its planned task. Unknown parts are undefined. */
export function cardData(h: Helper, build: Build, now: number): CardData {
  const task = h.taskIndex !== undefined ? build.tasks[h.taskIndex] : undefined
  const tier = task?.tier
  const end = h.endedAt !== undefined ? h.endedAt : now
  const steps = h.steps && Number.isFinite(h.steps.total) && h.steps.total > 0 ? { done: h.steps.done, total: h.steps.total } : undefined
  const effort = h.effort !== undefined && h.effort !== null && String(h.effort) !== '' ? String(h.effort) : undefined
  return {
    title: helperTitle(h, build),
    step: task !== undefined ? (h.taskIndex as number) + 1 : undefined,
    state: h.state,
    tier: tier || undefined,
    model: h.model,
    family: familyOf(h.model),
    effort,
    ctx: formatContext(h.contextTokens),
    cost: typeof h.costUsd === 'number' && Number.isFinite(h.costUsd) ? formatCost(h.costUsd) : undefined,
    time: formatElapsed(Number.isFinite(end - h.startedAt) ? end - h.startedAt : 0),
    steps,
    note: clip(h.steps?.note),
    stepStates: stepStates(h),
    unreported: stepsUnreported(h),
  }
}

/** The terminal's second line: `3 · careful · opus · high · 96k ctx · $0.88 · 6m` (3 = plan step), unknown parts left out. */
export function cardMeta(c: CardData): string {
  return [c.step !== undefined ? String(c.step) : undefined, c.tier, c.family, c.effort, c.ctx, c.cost, c.time].filter(s => s !== undefined && s !== '').join(' · ')
}

/** Planned row → card data (the plan names a tier only; model and effort stay unknown). */
export const plannedData = (p: PlannedRow): PlannedData => ({ n: p.n, title: p.title, tier: p.tier || undefined, model: undefined, effort: undefined, waitsFor: p.waitsFor })

// ----------------------------------------------------------------- draw

type Tree = unknown
type Make = (props: Record<string, unknown>) => Tree
type Table = { Box: Make; Text: Make; Button: Make; Svg?: Make }
export type Group = 'finished' | 'planned'
type Opts = {
  cols: number
  desktop: boolean
  now: number
  onClear: () => void
  /** Which groups are folded (default none). */
  collapse?: PanelPrefs
  /** A section head was pressed. */
  onToggle?: (group: Group) => void
}

const text = (ui: Table, s: string, props: Record<string, unknown> = {}): Tree => ui.Text({ wrap: 'truncate-end', ...props, children: [s] })
const col = (ui: Table, key: string, children: Tree[], props: Record<string, unknown> = {}): Tree => ui.Box({ key, flexDirection: 'column', ...props, children })
const row = (ui: Table, key: string, children: Tree[], props: Record<string, unknown> = {}): Tree => ui.Box({ key, flexDirection: 'row', alignItems: 'center', ...props, children })
const idOf = (s: string): string => s.replace(/[^a-zA-Z0-9]/g, '') || 'x'

/** An Svg with explicit width and height equal to its drawn size (the desktop stretches an Svg to its slot). */
function svgBox(ui: Table, key: string, source: string, alt: string, W: number, H: number): Tree {
  return ui.Box({ key, flexShrink: 0, children: [ui.Svg!({ key: 'svg', source, alt, width: W, height: H })] })
}

/** The terminal's block strip. */
function textStripRow(ui: Table, key: string, doneShare: number, runShare: number, cells: number): Tree {
  const s = textStrip(doneShare, runShare, Math.min(TEXT_STRIP_CELLS, cells))
  const part = (str: string, color: string, k: string): Tree[] => (str === '' ? [] : [text(ui, str, { key: k, color, wrap: 'truncate' })])
  return row(ui, key, [...part(s.done, COLORS.build, 'done'), ...part(s.run, PANEL_COLORS.grey, 'run'), ...part(s.rest, COLORS.line, 'rest')], { flexShrink: 0 })
}

function terminalCard(ui: Table, h: Helper, build: Build, i: number, o: Opts): Tree {
  const c = cardData(h, build, o.now)
  const g = emberGlyph(h.model, c.tier)
  const st = tagStyle(h.state)
  const sh = stepShares(h)
  const kids: Tree[] = [
    row(ui, 'r1', [
      text(ui, `${g.char} `, { key: 'ember', color: g.color, bold: true, wrap: 'truncate' }),
      ui.Box({ key: 'title-box', flexShrink: 1, minWidth: 0, children: [text(ui, c.title, { color: h.state === 'running' ? COLORS.ink : COLORS.muted, bold: true, wrap: 'wrap' })] }),
      text(ui, ` [${st.label}]`, { key: 'tag', color: st.color, wrap: 'truncate' }),
    ], { alignItems: 'flex-start' }),
    text(ui, `  ${cardMeta(c)}`, { key: 'meta', color: COLORS.muted, wrap: 'wrap' }),
  ]
  if (c.steps) kids.push(text(ui, `  ${c.steps.done}/${c.steps.total}${c.note ? ` · ${c.note}` : c.unreported ? ` · ${UNREPORTED_TEXT}` : ''}`, { key: 'note', color: COLORS.muted, wrap: 'wrap' }))
  if (sh) kids.push(row(ui, 'strip-row', [text(ui, '  ', { key: 'pad', wrap: 'truncate' }), textStripRow(ui, 'strip', sh.done, sh.run, Math.max(6, o.cols - 4))]))
  return col(ui, `helper-${h.agentId || i}`, kids, { flexShrink: 0 })
}

function terminalPlanned(ui: Table, p: PlannedRow, i: number): Tree {
  const meta = plannedMeta(p)
  const kids: Tree[] = [text(ui, `· ${p.title}`, { key: 'title', color: COLORS.muted, wrap: 'wrap' })]
  if (meta !== '') kids.push(text(ui, `  ${meta}`, { key: 'meta', color: COLORS.muted, wrap: 'wrap' }))
  return col(ui, `planned-${p.n}-${i}`, kids, { flexShrink: 0 })
}

/** A foldable section head: a plain Button `▾ Finished · 2` / `▸ Finished · 2`. */
function foldHead(ui: Table, key: string, name: string, n: number, collapsed: boolean, press: () => void): Tree {
  return ui.Box({ key, flexShrink: 0, alignSelf: 'flex-start', children: [ui.Button({ key: 'btn', label: `${collapsed ? '▸' : '▾'} ${name} · ${n}`, plain: true, onPress: press })] })
}

/** The whole panel. Pure: the same inputs give the same tree. `build` null = the empty state. */
export function drawPanel(ui: Table, build: Build | null, helpers: readonly Helper[], o: Opts): Tree {
  const dsk = o.desktop && !!ui.Svg
  const frame = (children: Tree[]): Tree =>
    // No background of our own: the app's darker pane shows between the cards, as in the design.
    ui.Box({ key: PANEL_ID, flexDirection: 'column', flexGrow: 1, children })

  if (build === null) {
    const line = text(ui, EMPTY_TEXT, { key: 'line', color: COLORS.muted, wrap: 'wrap' })
    return frame([ui.Box({ key: 'empty', flexShrink: 0, ...(o.desktop ? { paddingX: 1 } : {}), children: [line] })])
  }

  const c = counts(build, helpers)
  const w = weightedShares(build, helpers)
  const W = panelWidth(o.cols)
  const fold = o.collapse ?? DEFAULT_PANEL
  const press = (g: Group) => (): void => o.onToggle?.(g)
  const end = build.finished && build.finishedAt !== undefined ? build.finishedAt : o.now
  const elapsed = formatElapsed(end - build.startedAt)
  const kids: Tree[] = []

  // Header
  const phase = build.finished ? 'finished' : clip(build.phase, 24)
  const shownDone = build.finished ? c.total : c.accepted
  const states = build.finished && build.tasks.length > 0 ? build.tasks.map((): SegState => 'done') : taskStates(build, helpers)
  const title = clip(build.title) || 'Build'
  if (dsk) {
    const src = header(W, {
      title, phase, done: shownDone, total: c.total, cost: formatCost(totalCost(helpers)), tokens: formatTokens(totalTokens(helpers)), time: elapsed,
      tasks: states, doneShare: build.finished ? 1 : w.done, runShare: build.finished ? 1 : Math.max(w.done, w.run),
    }, `${idOf(build.key)}h`)
    kids.push(svgBox(ui, 'header', src, `${title}, ${phase}, ${shownDone} of ${c.total}`, W, svgHeight(src)))
  } else {
    kids.push(row(ui, 'header', [
      text(ui, 'AGENTS', { key: 'name', color: COLORS.build, bold: true, wrap: 'truncate' }),
      text(ui, ` ${phase} · ${shownDone}/${c.total}`, { key: 'phase', color: COLORS.muted, wrap: 'truncate' }),
    ], { flexShrink: 0 }))
    const lab = (s: string, k: string): Tree => text(ui, s, { key: k, color: COLORS.muted, wrap: 'truncate' })
    const val = (s: string, k: string): Tree => text(ui, s, { key: k, color: COLORS.ink, bold: true, wrap: 'truncate' })
    const pairs: Tree[] = [
      lab('build ', 'l-build'), ui.Box({ key: 'v-build-box', flexShrink: 1, minWidth: 0, children: [text(ui, title, { key: 'v-build', color: COLORS.ink, bold: true, wrap: 'wrap' })] }),
      lab('  time ', 'l-time'), val(elapsed, 'v-time'),
      lab('  helpers ', 'l-help'), val(String(helpers.length), 'v-help'),
      lab('  cost ', 'l-cost'), val(formatCost(totalCost(helpers)), 'v-cost'), lab(' est.', 'l-est'),
    ]
    kids.push(col(ui, 'summary', [
      ui.Box({ key: 'pairs', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', children: pairs }),
      textStripRow(ui, 'strip', build.finished ? 1 : w.done, build.finished ? 1 : Math.max(w.done, w.run), Math.max(6, o.cols - 4)),
    ], { flexShrink: 0 }))
  }

  // Finished: the outline line and Clear
  if (build.finished) {
    const clear = ui.Box({ key: 'clear-box', flexShrink: 0, alignSelf: 'flex-start', children: [ui.Button({ key: 'clear', label: 'Clear', onPress: o.onClear })] })
    if (dsk) {
      const s = `Build finished · ${c.total}/${c.total} · ${elapsed}`
      const fl = finishedLine(W, s)
      kids.push(svgBox(ui, 'finished', fl, s, W, svgHeight(fl)), clear)
    } else {
      kids.push(col(ui, 'finished', [text(ui, FINISHED_TEXT, { key: 'line', color: COLORS.ink, wrap: 'wrap' }), clear], { flexShrink: 0 }))
    }
  }

  // Helpers: running, then finished (foldable)
  const running = helpers.filter(h => h.state === 'running')
  const rest = orderHelpers(helpers).filter(h => h.state !== 'running')
  const helperCard = (h: Helper, i: number): Tree => {
    if (!dsk) return terminalCard(ui, h, build, i, o)
    const cd = cardData(h, build, o.now)
    const key = `helper-${h.agentId || i}`
    const src = card(W, cd, `${idOf(build.key)}c${i}`)
    return svgBox(ui, key, src, `${cd.title}, ${h.state}`, W, svgHeight(src))
  }
  if (running.length > 0) {
    kids.push(ui.Box({ key: 'running-h', flexShrink: 0, children: [text(ui, `Running · ${running.length}`, { key: 'label', color: COLORS.muted, wrap: 'truncate' })] }))
    running.forEach((h, i) => kids.push(helperCard(h, i)))
  }
  if (rest.length > 0) {
    kids.push(foldHead(ui, 'finished-h', 'Finished', rest.length, fold.finishedCollapsed, press('finished')))
    if (!fold.finishedCollapsed) rest.forEach((h, i) => kids.push(helperCard(h, running.length + i)))
  }

  // Planned (only while the build runs)
  const plan = build.finished ? [] : plannedRows(build, helpers)
  if (plan.length > 0) {
    kids.push(foldHead(ui, 'planned-h', 'Planned', plan.length, fold.plannedCollapsed, press('planned')))
    if (!fold.plannedCollapsed) {
      plan.forEach((p, i) => {
        if (!dsk) return kids.push(terminalPlanned(ui, p, i))
        const src = planned(W, plannedData(p))
        return kids.push(svgBox(ui, `planned-${p.n}-${i}`, src, `Planned: ${p.n}. ${p.title}`, W, svgHeight(src)))
      })
    }
  }

  return frame(kids)
}

// ----------------------------------------------------------------- hook

/**
 * ui.render on the Pane `isaya-progress`. A failing drawing closes the pane, so
 * any error answers one plain Text instead of throwing.
 */
export const onPanelRender: MatchedHook<'ui.render', { component: 'Pane'; requestId: string }> = async ($, e) => {
  const ui = $.ui.resolve(e) as unknown as Table
  try {
    const now = await $.clock.now()
    const build = await readBuild($) // reads subscribe this drawing to later writes
    const helpers = build === null ? [] : await readHelpers($)
    const collapse = await readPanel($)
    return drawPanel(ui, build, helpers, {
      cols: Math.max(10, Number(e.props.bodyColumns) || 40),
      desktop: e.surface === 'desktop',
      now,
      onClear: () => clearPress($),
      collapse,
      onToggle: g => togglePress($, g),
    }) as never
  } catch {
    return ui.Text({ children: [FALLBACK_TEXT] }) as never
  }
}

/** The Clear button's press. It reads its state fresh in command.ts; a failure is dropped. */
export function clearPress($: EngineInterface): void {
  void clearFinished($).catch(() => {})
}

/** A section head's press: flips that group's folded flag (compare-and-set in state.ts); a failure is dropped. */
export function togglePress($: EngineInterface, group: Group): void {
  void togglePanelGroup($, group).catch(() => {})
}
