// bar: the build bar, one row above the prompt (the AbovePrompt band).
// status dot · title · track · percent · crew · PANEL · close mark.
//
// The bar sits on top of whatever other band mods drew (iSaya Ember's band,
// for one): the hook asks `next` first, then puts its row above the result.
// It only draws from the build and helpers in $.state and never writes state
// while drawing (the buttons write, in their onPress, through visibility.ts).
//
// Desktop: the track and every ember are drawn as Svg (round shapes need it);
// the terminal has no Svg and gets block characters and glyphs.
// Spacing comes from spaces inside texts and margins, never from `gap`.
// No JSX: the element constructors are plain functions, so Node can load this.

import type { EngineInterface, MatchedHook } from 'claude-code'
import { type BarColour, heatTrack, readBarColour, setBarColour, solidColour } from './colour.ts'
import { emberGlyph, emberSvg, svgSize, tierOf } from './ember.ts'
import { xml } from './names.ts'
import { barVisible, counts, readBuild, readHelpers, weightedShares } from './state.ts'
import { hideBuild, togglePanel } from './visibility.ts'
import type { Build, Helper } from '../types'

/** The bar's colours (design pick, 2026-11-12). */
export const COLORS = {
  band: '#232220',
  line: '#3a3936',
  run: '#5a5853',
  ink: '#ecebe8',
  muted: '#9a9893',
  build: '#9e98f2',
  buildInk: '#1c1a33',
} as const

/** Below this many columns the title, percent and "×N" go and the label is short. */
export const NARROW_AT = 56
/** Track height in px (desktop). */
export const TRACK_H = 20 // 16 was too small, 21 put the label off-centre
/** One band column in CSS px (desktop). */
export const COL_PX = 12
/** Most embers drawn; the number after them still counts every running helper. */
export const MAX_CREW = 6
/** Longest title shown (characters); the rest is cut with an ellipsis. */
export const TITLE_MAX = 24
/** The terminal track's widest size in cells. */
export const TEXT_TRACK_CELLS = 18

// ------------------------------------------------------------------ pure

/** The total time as `41m`, `1h 05m` (whole minutes, never negative). */
export function formatElapsed(ms: number): string {
  const min = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 60_000))
  if (min < 60) return `${min}m`
  return `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`
}

/** The title cut to TITLE_MAX characters with an ellipsis. */
export function clipTitle(title: string): string {
  const t = typeof title === 'string' ? title.trim() : ''
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t
}

/** What the bar draws, worked out from the build and helpers. */
export type BarModel = {
  title: string
  finished: boolean
  accepted: number
  total: number
  running: number
  percent: number
  /** Shares of the track, 0..1: finished, and finished + running (never past 1). */
  doneShare: number
  runShare: number
  /** The label on the track (long, short), and the finished text. */
  label: string
  shortLabel: string
  /** `Build finished · b/b · 41m`, or `Finished` when narrow. */
  finishedLabel: string
  crew: { model: string | undefined; tier: string | undefined }[]
}

/** Numbers and words for the bar. Pure: the same inputs give the same model. */
export function barModel(build: Build, helpers: readonly Helper[], now: number): BarModel {
  const c = counts(build, helpers)
  const finished = build.finished
  const running = finished ? 0 : c.running
  const total = c.total
  const w = weightedShares(build, helpers) // tier-weighted (chosen after a live look)
  const doneShare = w.done
  const runShare = w.run
  const end = finished && build.finishedAt !== undefined ? build.finishedAt : now
  const crew = finished
    ? []
    : helpers
        .filter(h => h.state === 'running')
        .map(h => ({ model: h.model, tier: build.tasks[h.taskIndex ?? -1]?.tier }))
  return {
    title: clipTitle(build.title),
    finished,
    accepted: c.accepted,
    total,
    running,
    percent: finished ? 100 : w.percent,
    doneShare,
    runShare,
    label: running > 0 ? `Tasks ${c.accepted}/${total} · ${running} running` : `Tasks ${c.accepted}/${total}`, // no "· 0 running" (chosen after a live look)
    shortLabel: `${c.accepted}/${total}`,
    finishedLabel: `Build finished · ${total}/${total} · ${formatElapsed(end - build.startedAt)}`,
    crew,
  }
}

const r2 = (n: number): number => Math.round(n * 100) / 100

/** Px a label needs in the pill: Segoe UI 12.5 px bold is about 7.2 px a character, plus 12 px each side. */
const pillPx = (s: string): number => Math.ceil(s.length * 7.2) + 24

/** The font iSaya Ember's drawings use (WARM chip, cache card), so bar and band read as one family. */
const SANS = "system-ui, 'Segoe UI', sans-serif"

/**
 * The track as an SVG document, `w` x TRACK_H px, every end round.
 * Running: rail, running layer, finished layer, label pill at the start.
 * Finished: an empty outline with the text centred.
 */
export function trackSvg(m: BarModel, w: number, narrow: boolean, colour: BarColour = 'lavender'): string {
  const svg = lavenderTrack(m, w, narrow)
  return colour === 'heat' ? heatTrack(svg, Math.max(TRACK_H * 2, Math.round(w)), COLORS.build, COLORS.buildInk) : svg
}

function lavenderTrack(m: BarModel, w: number, narrow: boolean): string {
  const width = Math.max(TRACK_H * 2, Math.round(w))
  const h = TRACK_H
  const rx = h / 2
  const head = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}">`
  // Centred by the baseline: y = middle + 0.35 × font size (the cap height's half for Segoe UI). Image renderers
  // treat dominant-baseline differently, so it is not relied on (the label sat off-centre).
  const textAttrs = `y="${r2(h / 2 + 12.5 * 0.35)}" text-anchor="middle" font-family="${SANS}" font-size="12.5" font-weight="700"`
  if (m.finished) {
    const label = narrow || pillPx(m.finishedLabel) > width ? 'Finished' : m.finishedLabel
    return (
      head +
      `<rect x="0.5" y="0.5" width="${width - 1}" height="${h - 1}" rx="${rx - 0.5}" fill="none" stroke="${COLORS.build}" stroke-width="1"/>` +
      `<text x="${r2(width / 2)}" ${textAttrs} fill="${COLORS.build}">${xml(label)}</text></svg>`
    )
  }
  // A layer is at least as wide as it is tall, so its ends stay round.
  const layer = (share: number): number => (share > 0 ? Math.min(width, Math.max(h, Math.round(width * share))) : 0)
  const label = narrow || pillPx(m.label) > width ? m.shortLabel : m.label
  const pw = Math.min(width, pillPx(label))
  const rect = (x: number, ww: number, fill: string): string => (ww > 0 ? `<rect x="${x}" y="0" width="${ww}" height="${h}" rx="${rx}" fill="${fill}"/>` : '')
  return (
    head +
    rect(0, width, COLORS.line) +
    rect(0, layer(m.runShare), COLORS.run) +
    rect(0, layer(m.doneShare), COLORS.build) +
    rect(0, pw, COLORS.build) +
    `<text x="${r2(pw / 2)}" ${textAttrs} fill="${COLORS.buildInk}">${xml(label)}</text></svg>`
  )
}

/** The terminal track: filled █, running ▓, rest ░, `cells` wide (counts add up to `cells`). */
export function textTrack(m: BarModel, cells: number): { done: string; run: string; rest: string } {
  const n = Math.max(1, Math.floor(cells))
  const done = Math.min(n, Math.round(m.doneShare * n))
  const upTo = Math.min(n, Math.max(done, Math.round(m.runShare * n)))
  return { done: '█'.repeat(done), run: '▓'.repeat(upTo - done), rest: '░'.repeat(n - upTo) }
}

/** Columns the bar's fixed parts take, to size the track. */
export function fixedColumns(m: BarModel, narrow: boolean, desktop: boolean): number {
  let cols = 2 /* paddingX */ + 2 /* dot */ + 9 /* Panel */ + 5 /* close mark */
  if (!narrow) {
    cols += m.title === '' ? 0 : m.title.length + 1
    cols += 5 /* percent */
  }
  const shown = Math.min(m.crew.length, MAX_CREW)
  if (shown > 0) cols += (desktop ? shown * 2 : shown) + (narrow ? 0 : 4)
  return cols
}

/** Whether a node is the engine's own drawing (or nothing): not ours to nest. */
export const isEmptyBelow = (n: unknown): boolean =>
  n === null || n === undefined || (typeof n === 'object' && (n as { type?: unknown }).type === 'engine')

// ----------------------------------------------------------------- draw

type Tree = unknown
type Make = (props: Record<string, unknown>) => Tree
type Table = { Box: Make; Text: Make; Button: Make; Svg?: Make }
type Press = { onPanel: () => void; onClose: () => void; onColour?: () => void }

const text = (ui: Table, s: string, props: Record<string, unknown> = {}): Tree => ui.Text({ wrap: 'truncate-end', ...props, children: [s] })
const slot = (ui: Table, key: string, children: Tree[], marginRight = 1): Tree =>
  ui.Box({ key, flexDirection: 'row', flexShrink: 0, marginRight, alignItems: 'center', children })

/** The one row. Pure: the same model and options give the same tree. */
export function drawBar(ui: Table, m: BarModel, o: { cols: number; desktop: boolean; press: Press; colour?: BarColour }): Tree {
  const desktop = o.desktop && typeof ui.Svg === 'function'
  const narrow = o.cols < NARROW_AT
  const colour: BarColour = o.colour ?? 'lavender'
  const build = solidColour(colour, COLORS.build, m.finished) // the dot and the terminal's track
  const kids: Tree[] = []

  // Desktop: a drawn circle, centred on the row (a "●" glyph sits low in its line).
  const dot = desktop && ui.Svg
    ? ui.Svg({ source: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="${build}"/></svg>`, alt: m.finished ? 'finished' : 'running', width: 10, height: 10 })
    : text(ui, '●', { color: build, wrap: 'truncate' })
  kids.push(slot(ui, 'dot', [dot]))

  if (!narrow && m.title !== '') {
    const small = desktop ? { size: 'footnote', bold: true } : {} // bold: reads as Ember's muted text, not fainter (chosen after a live look)
    kids.push(slot(ui, 'title', [text(ui, m.title, { color: COLORS.muted, ...small })]))
  }

  const free = Math.max(0, o.cols - fixedColumns(m, narrow, desktop))
  if (desktop) {
    const svg = (ui.Svg as Make)({
      source: trackSvg(m, Math.max(TRACK_H * 4, free * COL_PX), narrow, colour),
      alt: m.finished ? m.finishedLabel : `Build progress: ${m.accepted} of ${m.total} tasks done, ${m.running} running`,
    })
    kids.push(ui.Box({ key: 'track', flexGrow: 1, flexShrink: 1, minWidth: 0, marginRight: 1, children: [svg] }))
  } else if (m.finished) {
    const line = `╶── ${narrow ? 'Finished' : m.finishedLabel} ──╴`
    kids.push(slot(ui, 'track', [text(ui, line, { color: build, wrap: 'truncate' })]))
  } else {
    const label = narrow ? m.shortLabel : m.label
    const cells = Math.max(6, Math.min(TEXT_TRACK_CELLS, free - label.length - 1))
    const t = textTrack(m, cells)
    const part = (s: string, color: string, key: string): Tree[] => (s === '' ? [] : [text(ui, s, { color, wrap: 'truncate', key })])
    kids.push(
      slot(ui, 'track', [
        text(ui, `${label} `, { color: build, wrap: 'truncate' }),
        ...part(t.done, build, 'done'),
        ...part(t.run, COLORS.run, 'run'),
        ...part(t.rest, COLORS.line, 'rest'),
      ]),
    )
  }

  // The percent is the colour switch on the desktop: a plain Button draws as bare text, so the row keeps its
  // size and spacing (live look, 2026-11-13). The terminal would draw a Button as "[ 52% ]": there it stays text,
  // and /isaya-progress colour switches.
  if (!narrow) {
    const pct = `${m.percent}%`
    kids.push(slot(ui, 'percent', [desktop
      ? ui.Button({ key: 'colour', label: pct, plain: true, dimColor: true, onPress: o.press.onColour })
      : text(ui, pct, { color: COLORS.muted, wrap: 'truncate' })]))
  }

  if (m.crew.length > 0) {
    const shown = m.crew.slice(0, MAX_CREW)
    const marks = shown.map((h, i): Tree => {
      if (desktop) {
        const fam = h.model ?? 'unknown model'
        const src = emberSvg(h.model, h.tier, 0.8)
        return (ui.Svg as Make)({ key: `ember-${i}`, source: src, alt: `Helper ${fam}, ${tierOf(h.tier)}`, ...svgSize(src) })
      }
      const g = emberGlyph(h.model, h.tier)
      return text(ui, g.char, { key: `ember-${i}`, color: g.color, bold: true, wrap: 'truncate' })
    })
    // Text takes no margin (the engine refuses the whole bar): a Box carries it on the desktop.
    const countText = text(ui, `${desktop ? '' : ' '}×${m.crew.length}`, { color: COLORS.muted, wrap: 'truncate' })
    const count = narrow ? [] : [desktop ? ui.Box({ key: 'crew-count', flexShrink: 0, marginLeft: 1, children: [countText] }) : countText]
    kids.push(slot(ui, 'crew', [...marks, ...count]))
  }

  kids.push(ui.Box({ key: 'panel-box', flexShrink: 0, marginRight: 2, children: [ui.Button({ key: 'panel', label: 'Panel', onPress: o.press.onPanel })] }))
  kids.push(ui.Box({ key: 'close-box', flexShrink: 0, children: [ui.Button({ key: 'close', label: '✕', onPress: o.press.onClose })] }))

  // Desktop: the app's Buttons are taller than a text row. Space below = one padding row + a DIVIDER_H px drawn
  // strip with a 1 px line across its middle: between one and two rows, which padding alone cannot give
  // (live look, 2026-11-12). Band colour throughout, so bar and Ember band stay one block.
  const row = ui.Box({ key: 'isaya-progress', flexDirection: 'row', flexShrink: 0, paddingX: 1, alignItems: 'center', backgroundColor: COLORS.band, ...(desktop ? { paddingBottom: 1 } : {}), children: kids })
  if (!desktop || !ui.Svg) return row
  // The line runs under the bar's content only (dot to percent), not under Panel and ✕: as Ember's own divider
  // stops before its button column (live look).
  const lineCols = o.cols - 2 /* paddingX */ - BUTTON_COLS
  // The desktop stretches a drawing to its slot whatever we pass (seen in a live look), so the slot itself is made
  // shorter: right padding as wide as the button group. The stretched line then ends where the buttons begin.
  const divider = ui.Box({ key: 'divider', flexShrink: 1, minWidth: 0, paddingLeft: 1, paddingRight: 1 + BUTTON_COLS, children: [ui.Svg({ source: dividerSvg(Math.max(24, lineCols * COL_PX)), alt: 'divider' })] })
  return ui.Box({ key: 'isaya-progress-block', flexDirection: 'column', flexShrink: 0, backgroundColor: COLORS.band, children: [row, divider] })
}

/** Height of the drawn strip under the desktop row, in px; the divider line runs across its middle. */
export const DIVIDER_H = 12

/** Columns of the button group (Panel 9 + its margin 2 + close 5): the divider stops before it. */
export const BUTTON_COLS = 16

/** Where the line sits in the strip, px from its top: 2 px above the middle (Ember's expanded card adds space of its own above). */
export const DIVIDER_Y = 3.5

/** The divider strip: `w` x DIVIDER_H px, a 1 px line in the band's line colour at DIVIDER_Y. */
export function dividerSvg(w: number): string {
  const width = Math.round(w)
  const y = DIVIDER_Y
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${DIVIDER_H}" viewBox="0 0 ${width} ${DIVIDER_H}"><rect x="0" y="${y}" width="${width}" height="1" fill="${COLORS.line}"/></svg>`
}

// ----------------------------------------------------------------- hook

/**
 * ui.render on AbovePrompt. Draws what is beneath first, then puts the bar on
 * top of it. Nothing to show, a survey, or any error: returns what is beneath.
 */
export const onBandRender: MatchedHook<'ui.render', { component: 'AbovePrompt' }> = async ($, e, next) => {
  const below = await next(e)
  if (e.props.hasSurvey) return below
  try {
    const now = await $.clock.now()
    const build = await readBuild($) // reads subscribe this drawing to later writes
    if (!barVisible(build, now) || build === null) return below
    const helpers = await readHelpers($)
    const ui = $.ui.resolve(e) as unknown as Table
    const model = barModel(build, helpers, now)
    const bar = drawBar(ui, model, {
      cols: e.props.bodyColumns,
      desktop: e.surface === 'desktop',
      press: pressHandlers($),
      colour: await readBarColour($),
    })
    return ui.Box({ flexDirection: 'column', children: isEmptyBelow(below) ? [bar] : [bar, below] }) as never
  } catch {
    return below
  }
}

/** The buttons' presses. Each reads its state fresh in visibility.ts; a failure is dropped. */
export function pressHandlers($: EngineInterface): Press {
  return {
    onPanel: () => void togglePanel($).catch(() => {}),
    onClose: () => void hideBuild($).catch(() => {}),
    onColour: () => void setBarColour($, 'toggle').catch(() => {}),
  }
}
