// band: the card above the prompt (mascot Ember).
// It draws only what bandModel (view.ts) computed. One folded row: EMBER, 7D
// and 5H dot meters, the cache pill with the mascot, the keepwarm pill, Show/Hide.
// Show keeps the top row and adds a drawn detail card (desktop) or a compact list (terminal), plus the keepwarm line.
//
// No JSX here: the element constructors from $.ui.resolve are plain
// functions, so Node can load this module in tests. The desktop draws the
// mascot with Svg; the terminal has no Svg and gets a one-character stand-in.
// Only $.state writes redraw, so a calm tick (startBandClock) redraws on time.

import type { EngineInterface, MatchedHook } from 'claude-code'
import type { UsageWindow } from '../types'
import { gridSize, lookFor, mascotAlt, mascotSvg, standIn } from './mascot.ts'
import type { MascotLook } from './mascot.ts'
import type { CacheFacts } from '../types'
import { cacheKey, effectiveSwitch, fiveResetAt, parseCacheFacts, readSwitchView, readWindowsForDisplay, setSwitch, toggleEightHours } from './state.ts'
import { findWindow, percentLeft } from './usage.ts'
import { bandModel, formatTokens } from './view.ts'
import { armKeepwarm, keepwarmBand } from './keepwarm.ts'
import { checkCompacted } from './compact.ts'
import { checkGuard, readOwnReserve } from './reserve.ts'
import { bandPx, cardSvg, chip } from './card.ts'
import type { BandInput, BandModel, CacheModel, CostsModel, KeepwarmModel, MeterModel } from './view.ts'

/** Whether the details are open: per session, kept in $.state so a hot reload keeps it. A ref is module-local and literal. */
const SHOW = { plugin: 'isaya-ember', key: 'show' } as const

/**
 * The cache facts, read with the ref written at the call site on purpose: the
 * engine's loader refuses state.ts's module-level CACHE const once readCache is
 * reachable while writeCache also sets it. Same key as state.ts's CACHE.
 */
async function readCacheFacts($: EngineInterface, sid: string): Promise<CacheFacts | undefined> {
  const { value } = await $.state.get({ plugin: 'isaya-ember', key: 'cache' } as const)
  if (value && typeof value === 'object' && value.sid === sid) return value
  // A new process (app restart, after sleep) has no $.state: the stored copy still
  // gives the cold estimate of a resumed session. Display only, never keepwarm.
  try {
    return parseCacheFacts(await $.store.get(cacheKey(sid)), sid)
  } catch {
    return undefined
  }
}

/** The band design table. */
export const COLORS = {
  card: '#232220',
  card2: '#2b2a27',
  line: '#3a3936',
  ink: '#ecebe8',
  muted: '#9a9893',
  sevenDay: '#ff6a2b',
  /** The keepwarm reserve: the 5H yellow-orange (user's pick, 2026-11-12; same value as fiveHour, kept apart on purpose). */
  reserve: '#ffb020',
  fiveHour: '#ffb020',
  warm: '#d0605e',
  cold: '#5fb3d9',
  on: '#3ccf8e',
  low: '#ff5c8a',
  pillText: '#1a1918',
} as const

/** How often the band redraws on its own (minutes left, warm turning cold, the switch running out). */
export const TICK_MS = 30_000

/** The placeholder's plain line, kept for callers that need the windows as text: "5H 88% left · 7D 60% left". */
export function bandText(list: readonly UsageWindow[]): string {
  const parts: string[] = []
  const five = findWindow(list, 'five_hour')
  const seven = findWindow(list, 'seven_day')
  if (five) parts.push(`5H ${percentLeft(five)}% left`)
  if (seven) parts.push(`7D ${percentLeft(seven)}% left`)
  return parts.join(' · ')
}

// ---------------------------------------------------------------- elements

type Tree = unknown
type Make = (props: Record<string, unknown>) => Tree
type Table = { Box: Make; Text: Make; Button: Make; Svg?: Make }
type Ctx = { ui: Table; cols: number; desktop: boolean }

const text = (c: Ctx, s: string, props: Record<string, unknown> = {}): Tree => c.ui.Text({ wrap: 'truncate-end', ...props, children: [s] })
const row = (c: Ctx, children: Tree[], props: Record<string, unknown> = {}): Tree => c.ui.Box({ flexDirection: 'row', flexShrink: 0, ...props, children })
const col = (c: Ctx, children: Tree[], props: Record<string, unknown> = {}): Tree => c.ui.Box({ flexDirection: 'column', ...props, children })

/** A dot meter: `filled` of `of` dots in `color`, the rest in the line colour. Scaled down to `maxWidth` cells. */
function dots(c: Ctx, filled: number, of: number, color: string, maxWidth: number = of, size?: 'caption' | 'footnote'): Tree {
  let n = of
  let f = filled
  if (of > maxWidth && maxWidth > 0) {
    n = maxWidth
    f = Math.round((filled * maxWidth) / of)
  }
  f = Math.max(0, Math.min(n, f))
  const sz = size ? { size } : {}
  return row(c, [text(c, '●'.repeat(f), { color, wrap: 'truncate', ...sz }), text(c, '●'.repeat(n - f), { color: COLORS.line, wrap: 'truncate', ...sz })])
}


/** The mascot: Svg on the desktop, a coloured character on the terminal. */
function mascot(c: Ctx, look: MascotLook, px: number): Tree {
  if (c.desktop && c.ui.Svg) {
    const [w, h] = gridSize(look)
    return c.ui.Svg({ source: mascotSvg(look, px), alt: mascotAlt(look), width: 12 * px, height: Math.round(12 * px * (h / w) * 100) / 100 })
  }
  const s = standIn(look === 'warm')
  return text(c, s.char, { color: s.color, bold: true, wrap: 'truncate' })
}

// ------------------------------------------------------------------ the row
//
// Layout by width (e.props.bodyColumns; on the desktop one column = 12 px):
// - wide (>= WIDE_AT): one row: EMBER · 7D · 5H · Ember + chip + minutes · Show.
// - stacked (>= TIGHT_AT): the same row, each part a three-line block.
// - tight: usage on one row, Ember + cache + Show on a second.
// Spacing comes from spaces inside the texts and a margin after each group,
// never from gap props (a gap of 1 is a whole 12 px column on the desktop).
// Show keeps the top row as it is (Ember stays) and adds, on the desktop, one
// drawn card (card.ts) plus the keepwarm line; on the terminal a compact list.

/** Band width in terminal columns: from WIDE_AT one row, from TIGHT_AT up to WIDE_AT stacked blocks, below it tight. */
export const WIDE_AT = 78
export const TIGHT_AT = 42
export type Kind = 'wide' | 'stacked' | 'tight'
export const kindOf = (cols: number): Kind => (cols >= WIDE_AT ? 'wide' : cols >= TIGHT_AT ? 'stacked' : 'tight')

const small = (c: Ctx, s: string, color: string = COLORS.muted, props: Record<string, unknown> = {}): Tree => text(c, s, { color, ...props })
const label = (c: Ctx, s: string, color: string = COLORS.muted): Tree => text(c, s.toUpperCase(), { color, bold: true })
const group = (c: Ctx, key: string, children: Tree[], marginRight = 3, column = false): Tree =>
  c.ui.Box({ key, flexDirection: column ? 'column' : 'row', flexShrink: 0, marginRight, alignItems: column ? 'flex-start' : 'center', children })

/** WARM / COLD / YOU: a rounded drawn chip on the desktop, text on a colour on the terminal. */
function pill(c: Ctx, word: string, bg: string, ink: string = COLORS.pillText, after?: { text: string; color: string }): Tree {
  if (c.desktop && c.ui.Svg) {
    const ch = chip(0, 0, word, bg, 10, ink)
    // `after` (the keepwarm countdown) sits right of the chip in the same picture: fixed pixels, never cut short.
    const tail = after ? `<text x="${ch.w + 5}" y="${ch.h / 2 + 4}" font-size="11" font-weight="700" fill="${after.color}">${after.text}</text>` : ''
    const w = after ? ch.w + 5 + Math.round(after.text.length * 7.2) : ch.w
    return c.ui.Svg({ source: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${ch.h}" viewBox="0 0 ${w} ${ch.h}"><style>text{font-family:system-ui,'Segoe UI',sans-serif}</style>${ch.svg}${tail}</svg>`, alt: word, width: w, height: ch.h })
  }
  const pillText = text(c, ` ${word} `, { color: ink, backgroundColor: bg, bold: true })
  return after ? row(c, [pillText, text(c, ` ${after.text}`, { color: after.color, bold: true })]) : pillText
}

/**
 * Spacing for the one-row band, tightened as the window narrows (before the
 * band falls back to stacked blocks): the space after each group, and dots per meter.
 */
export function rowSpacing(cols: number): { after: number; cells: number } {
  if (cols >= 100) return { after: 3, cells: 10 }
  if (cols >= 90) return { after: 2, cells: 10 }
  return { after: 1, cells: 8 }
}

function meterWide(c: Ctx, m: MeterModel, color: string): Tree {
  const { after, cells } = rowSpacing(c.cols)
  const name = text(c, `${m.name} `, { color: COLORS.muted, bold: true })
  if (m.state === 'none') return group(c, m.name, [name, dots(c, 0, m.dotsOf, color, cells), small(c, ' no window yet')], after)
  const tint = m.low ? COLORS.low : color
  const status = m.reserved ? text(c, ' RESERVED', { color: COLORS.reserve, bold: true }) : text(c, ` ${m.leftText}${m.low ? ' LOW' : ''}`, { color: tint, bold: true })
  const parts: Tree[] = [name, dots(c, m.dots, m.dotsOf, tint, cells), status]
  if (m.resetText !== undefined) parts.push(small(c, ` · ${m.resetText}`))
  return group(c, m.name, parts, after)
}

function meterStacked(c: Ctx, m: MeterModel, color: string, cells: number): Tree {
  const name = text(c, `${m.name} `, { color: COLORS.muted, bold: true })
  if (m.state === 'none') return group(c, m.name, [row(c, [name, dots(c, 0, m.dotsOf, color, cells)]), small(c, 'no window yet')], 3, true)
  const tint = m.low ? COLORS.low : color
  const status = m.reserved ? text(c, 'RESERVED', { color: COLORS.reserve, bold: true }) : text(c, `${m.leftText}${m.low ? ' LOW' : ''}`, { color: tint, bold: true })
  const lines: Tree[] = [row(c, [name, dots(c, m.dots, m.dotsOf, tint, cells)]), status]
  if (m.resetText !== undefined) lines.push(small(c, `resets ${m.resetText}`))
  return group(c, m.name, lines, 3, true)
}

/**
 * Ember, the WARM / COLD chip and the time left warm (or the cold next-send cost).
 * Keepwarm on: the time until the cache goes cold if nobody comes back, pings
 * included ("5h 10m left"); off: the cache's own minutes.
 */
function cacheParts(c: Ctx, m: CacheModel, k?: KeepwarmModel): Tree[] {
  const warm = m.state === 'warm'
  const mark = mascot(c, lookFor(warm), 2.2)
  if (m.state === 'none') return [mark, small(c, ' nothing cached yet')]
  if (warm) return [mark, text(c, ' '), pill(c, 'WARM', COLORS.warm), text(c, ` ${k?.warmLeftText ?? `${m.minutesLeft}m`} left`, { color: COLORS.warm, bold: true })]
  return [mark, text(c, ' '), pill(c, 'COLD', COLORS.cold), text(c, ` ${m.nextSendText ?? ''}`, { color: COLORS.cold, bold: true })]
}

const showButton = (c: Ctx, open: boolean, onShow: () => Promise<void>): Tree =>
  c.ui.Box({ key: 'fold', flexShrink: 0, alignItems: 'flex-start', children: [c.ui.Button({ key: 'show', label: open ? 'Hide' : 'Show', onPress: () => void onShow() })] })

// -------------------------------------------------------------- the details

/** Keepwarm's state in words: on until, pings, last one; or off / no window. */
export function keepwarmText(k: KeepwarmModel): string {
  if (k.state === 'no-window') return 'keepwarm: no 5H window yet'
  if (k.state === 'off') return 'keepwarm off'
  const planned = k.pingsPlanned !== undefined ? `~${k.pingsPlanned}` : '?'
  let t = `keepwarm ${k.mode !== undefined && k.mode !== 'reset' ? k.mode : 'on'} until ${k.untilText} · ${k.pingsSent} of ${planned} pings`
  if (k.lastReceipt) t += ` · last ${k.lastReceipt.atText} ${k.lastReceipt.ok ? '✓' : '✗'}`
  if (k.warmUntilText) t += ` · warm until ${k.warmUntilText}`
  return t
}

/** Width (band columns) of the keepwarm switch's slot to the right of the card: room for [8h ✓] [Turn off]. */
export const KEEPWARM_COLS = 15

/**
 * The keepwarm switch. The desktop draws every Button in its own colours, so the
 * colour sits in a drawn tag above it: KEEPWARM ON / KEEPWARM 8H in the WARM red,
 * or KEEPWARM OFF in grey. The button itself says what a press does: Turn on /
 * Turn off (off always stops everything, 8h included). No 5H window: nothing.
 */
function keepwarmButton(c: Ctx, k: KeepwarmModel, onPress: () => Promise<void>): Tree | undefined {
  if (k.state === 'no-window') return undefined
  return c.ui.Button({ key: 'keepwarm', label: k.state === 'on' ? 'Turn off' : 'Turn on', onPress: () => void onPress() })
}

/** The 8h toggle beside Turn on / Turn off: "8h" (press: 8 hours from now), "8h ✓" while 8h runs (press: back to the 5H reset cap). No 5H window: nothing. */
function eightHoursButton(c: Ctx, k: KeepwarmModel, onPress: () => Promise<void>): Tree | undefined {
  if (k.state === 'no-window') return undefined
  return c.ui.Button({ key: 'keepwarm-8h', label: k.state === 'on' && k.mode === '8h' ? '8h ✓' : '8h', onPress: () => void onPress() })
}

/** The tag above the switch: KEEPWARM ON, 8H or 12H (red; 12H comes only from the command) with "→HH:MM" beside it in cold blue (when the cache goes cold if nobody comes back); off and the cache already cold: COLD (blue); else KEEPWARM OFF (grey). */
function keepwarmTag(c: Ctx, k: KeepwarmModel, cache: CacheModel): Tree {
  if (k.state === 'on') return pill(c, k.mode !== undefined && k.mode !== 'reset' ? `KEEPWARM ${k.mode.toUpperCase()}` : 'KEEPWARM ON', COLORS.warm, COLORS.pillText, k.warmUntilText !== undefined ? { text: `→${k.warmUntilText}`, color: COLORS.cold } : undefined)
  if (cache.state === 'cold') return pill(c, 'COLD', COLORS.cold)
  return pill(c, 'KEEPWARM OFF', COLORS.line, COLORS.muted)
}

/** The terminal's keepwarm line in Show: state and the switch. */
function keepwarmLine(c: Ctx, k: KeepwarmModel, onPress: () => Promise<void>): Tree {
  const btn = keepwarmButton(c, k, onPress)
  return row(c, [small(c, keepwarmText(k), k.state === 'on' ? COLORS.on : COLORS.muted), c.ui.Box({ flexGrow: 1 }), ...(btn ? [btn] : [])], { paddingX: 1, alignItems: 'center' })
}

/** The terminal's Show: one compact line per section. */
function detailList(c: Ctx, m: BandModel, windowTokens: number | undefined): Tree[] {
  const lines: Tree[] = []
  const cm = m.cache
  if (cm.state === 'none') {
    lines.push(row(c, [label(c, 'Idle '), small(c, 'nothing cached yet')]), row(c, [label(c, 'In cache '), small(c, '0 tokens · new session')]))
  } else {
    const warm = cm.state === 'warm'
    const tint = warm ? COLORS.warm : COLORS.cold
    lines.push(row(c, [label(c, 'Idle '), text(c, `${cm.idleText} `, { color: COLORS.ink, bold: true }), dots(c, cm.idleDots, cm.idleDotsOf, tint, Math.max(6, Math.min(24, c.cols - 30))), small(c, warm ? ` cold in ${cm.minutesLeft}m` : ' went cold', COLORS.cold)]))
    const share = cm.contextPct === undefined ? '' : ` · ${cm.contextPct}% of the ${windowTokens ? formatTokens(windowTokens) + ' ' : ''}context`
    const rsv = m.reserve ? [text(c, ` · ${m.reserve.label}`, { color: COLORS.reserve, bold: true })] : []
    lines.push(row(c, [label(c, 'In cache '), text(c, cm.tokensText, { color: COLORS.ink, bold: true }), small(c, ` tokens${share}`), ...rsv]))
  }
  if (m.costs.rows.length > 0) {
    const prices = m.costs.rows.map(r => text(c, `  ${r.name} ${r.text}${r.you ? ' (you)' : ''}`, { color: r.you ? COLORS.ink : COLORS.muted, bold: r.you }))
    lines.push(row(c, [label(c, `Next message · ${m.costs.mode === 'warm' ? 'cached' : 'cold'} · est.`), ...prices], { flexWrap: 'wrap' }))
  }
  return lines.map((l, i) => c.ui.Box({ key: `d${i}`, paddingX: 1, children: [l] }))
}

// --------------------------------------------------------------- the card

/** Draws the band from the view model. Pure: the same model and context give the same tree. */
export function drawBand(
  ui: Table,
  m: BandModel,
  opts: { show: boolean; cols: number; onKeepwarm: () => Promise<void>; onShow: () => Promise<void>; onEightHours?: () => Promise<void>; windowTokens?: number; surface?: string },
): Tree {
  // Decide by the surface, not by the table: the terminal's table carries an Svg
  // stub that draws an empty Box, so `Svg` being there does not mean it can draw.
  // No surface given (older callers, pure tests): fall back to the table.
  const canDraw = typeof ui.Svg === 'function'
  const c: Ctx = { ui, cols: opts.cols, desktop: opts.surface === undefined ? canDraw : opts.surface !== 'terminal' && canDraw }
  const kind = kindOf(c.cols)
  const cells = kind === 'tight' ? 6 : 10
  const usageLabel = c.ui.Box({ key: 'label', flexShrink: 0, marginRight: kind === 'wide' ? Math.min(2, rowSpacing(c.cols).after) : 3, children: [text(c, 'EMBER', { color: COLORS.ink, bold: true })] })
  const meters =
    kind === 'wide'
      ? [meterWide(c, m.sevenDay, COLORS.sevenDay), meterWide(c, m.fiveHour, COLORS.fiveHour)]
      : [meterStacked(c, m.sevenDay, COLORS.sevenDay, cells), meterStacked(c, m.fiveHour, COLORS.fiveHour, cells)]
  const grow = c.ui.Box({ key: 'grow', flexGrow: 1 })
  const show = showButton(c, opts.show, opts.onShow)

  let rows: Tree[]
  if (kind === 'wide') {
    rows = [row(c, [usageLabel, ...meters, group(c, 'cache', cacheParts(c, m.cache, m.keepwarm), Math.min(2, rowSpacing(c.cols).after)), grow, show], { key: 'row', paddingX: 1, alignItems: 'center' })]
  } else if (kind === 'stacked') {
    const cm = m.cache
    const parts = cacheParts(c, cm, m.keepwarm)
    const block = group(c, 'cache', [row(c, parts.slice(0, 3)), ...parts.slice(3)], 2, true)
    rows = [row(c, [usageLabel, ...meters, block, grow, show], { key: 'row', paddingX: 1 })]
  } else {
    rows = [
      row(c, [usageLabel, ...meters], { key: 'row', paddingX: 1 }),
      row(c, [...cacheParts(c, m.cache, m.keepwarm), grow, show], { key: 'cache', paddingX: 1, alignItems: 'center' }),
    ]
  }

  if (opts.show) {
    if (c.desktop && c.ui.Svg) {
      // The card and the keepwarm switch share one row: the card is drawn narrower by the
      // switch's width, so nothing is added below it and nothing reaches past the band.
      const btn = keepwarmButton(c, m.keepwarm, opts.onKeepwarm)
      const W = bandPx(c.cols) - (btn ? KEEPWARM_COLS * 12 : 0)
      const card = cardSvg(m.cache, m.costs, W, opts.windowTokens, undefined, m.reserve)
      // No fixed width: if the visible band is a little narrower than estimated, the card
      // shrinks to fit instead of pushing the switch out of view.
      const svg = c.ui.Box({ key: 'card-art', flexGrow: 1, flexShrink: 1, minWidth: 0, children: [c.ui.Svg({ source: card.source, alt: card.alt })] })
      // The slot: [tag + →HH:MM (cold if nobody comes back), while on] above [8h] [Turn on / Turn off]. The countdown is drawn in the tag's picture.
      const btn8h = eightHoursButton(c, m.keepwarm, opts.onEightHours ?? (async () => {}))
      const k = m.keepwarm
      const top = row(c, [keepwarmTag(c, k, m.cache)], { key: 'keepwarm-top', alignItems: 'center' })
      const buttons = row(c, [...(btn8h ? [c.ui.Box({ key: 'keepwarm-8h-box', flexShrink: 0, marginRight: 1, children: [btn8h] })] : []), btn as Tree], { key: 'keepwarm-buttons', alignItems: 'center' })
      const side = btn ? [c.ui.Box({ key: 'keepwarm-side', flexDirection: 'column', flexShrink: 0, width: KEEPWARM_COLS, alignItems: 'center', justifyContent: 'center', children: [top, c.ui.Box({ height: 1 }), buttons] })] : []
      rows.push(c.ui.Box({ key: 'card', flexDirection: 'row', alignItems: 'center', children: [svg, ...side] }))
    } else {
      rows.push(...detailList(c, m, opts.windowTokens), keepwarmLine(c, m.keepwarm, opts.onKeepwarm))
    }
  }
  // No border, no vertical padding: folded, the band is exactly one row, like the prompt box.
  return col(c, rows, { backgroundColor: COLORS.card })
}

// ----------------------------------------------------------- hooks and tick

/** Gathers the band's input from the engine and state. */
export async function gatherInput($: EngineInterface, now: number): Promise<BandInput> {
  const sid = await $.session.id()
  // After a reload or restart this session has no windows until its next reply: show the last ones seen.
  const input: BandInput = { sid, windows: await readWindowsForDisplay($) }
  const cache = await readCacheFacts($, sid)
  if (cache) input.cache = cache
  try {
    const model = await $.session.model()
    if (typeof model === 'string' && model) input.model = model
  } catch {
    // no model known yet: the model falls back to the cache facts'
  }
  const sw = await readSwitchView($)
  if (sw) input.switch = sw
  const five = await fiveResetAt($, now)
  if (five !== undefined) input.fiveResetAt = five
  // Keepwarm receipts, and pings planned shown as a total (sent + still ahead).
  const kw = await keepwarmBand($, sid, now)
  input.receipts = kw.receipts
  if (kw.pingsPlanned !== undefined) input.pingsPlanned = kw.receipts.length + kw.pingsPlanned
  if (kw.warmUntil !== undefined) input.warmUntil = kw.warmUntil
  // This session's reserve and the guard: a failure shows nothing, never breaks the band.
  try {
    const r = await readOwnReserve($, now)
    if (r) input.reserve = { tokens: r.tokens, measured: r.measured, percent: r.percent }
  } catch {
    // no reserve shown
  }
  try {
    if ((await checkGuard($, now)).active) input.guardActive = true
  } catch {
    // no RESERVED shown
  }
  return input
}

/** Flips this session's Show/Hide. Reads the fresh value at press time. */
export async function toggleShow($: EngineInterface): Promise<void> {
  const cur = await $.state.get(SHOW)
  await $.state.set(SHOW, cur.value !== true)
}

/** The keepwarm pill's press: this session's switch only. Turn off stops everything (8h included). A refusal (no window) is a short toast. */
export async function pressKeepwarm($: EngineInterface): Promise<void> {
  const [sid, now] = [await $.session.id(), await $.clock.now()]
  const cur = effectiveSwitch(await readSwitchView($), sid, now)
  const res = await setSwitch($, cur.state === 'on' ? 'off' : 'on')
  await armKeepwarm($) // every setSwitch caller re-arms (or stops) the engine
  if (!res.ok && res.reason === 'no-window') $.ui.toast('Keepwarm needs a running 5H window')
}

/**
 * The 8h button's press, this session only: off or on → 8h from now; 8h → back
 * to the 5H reset cap, or off when no 5H window runs (a short toast says why).
 */
export async function pressEightHours($: EngineInterface): Promise<void> {
  const { left8h, result } = await toggleEightHours($)
  await armKeepwarm($) // every setSwitch caller re-arms (or stops) the engine
  if (!result.ok && result.reason === 'no-window') $.ui.toast(left8h ? 'No 5H window running: keepwarm is off' : 'Keepwarm needs a running 5H window')
}

/**
 * ui.render on AbovePrompt. Composes with other band mods: draws what is
 * beneath first, then adds our card; a survey keeps the band to itself.
 */
export const renderBand: MatchedHook<'ui.render', { component: 'AbovePrompt' }> = async ($, e, next) => {
  const rest = await next(e)
  if (e.props.hasSurvey) return rest
  const ui = $.ui.resolve(e) as unknown as Table
  const now = await $.clock.now()
  const input = await gatherInput($, now)
  const show = (await $.state.get(SHOW)).value === true
  const card = drawBand(ui, bandModel(input, now), {
    show,
    cols: e.props.bodyColumns,
    surface: e.surface,
    onKeepwarm: () => pressKeepwarm($),
    onEightHours: () => pressEightHours($),
    onShow: () => toggleShow($),
    ...(input.cache?.contextWindow !== undefined ? { windowTokens: input.cache.contextWindow } : {}),
  }) as never
  // Nothing beneath (no other band mod): our card alone.
  const children = rest === null || rest === undefined ? [card] : [rest, card]
  return ui.Box({ flexDirection: 'column', children }) as never
}

let ticker: { cancel: () => void } | undefined

/** Starts the calm redraw tick (replaces a running one). Call from session.start. */
export function startBandClock($: EngineInterface): void {
  ticker?.cancel()
  ticker = $.clock.every(TICK_MS, () => {
    void $.ui.invalidate('ui.render')
    void checkCompacted($) // a compaction the hook missed; a write redraws the band
  })
}

/** Stops the tick. A /clear keeps the process, so the tick goes on then. */
export function stopBandClock(): void {
  ticker?.cancel()
  ticker = undefined
}
