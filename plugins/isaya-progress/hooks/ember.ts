// ember: the small flame that marks a helper (bar and panel). Pure: model
// and tier in, SVG text or a terminal glyph out.
// The colour says the model family, the size says the tier.
// The terminal has no Svg: it gets one coloured character.

/** Model families the colours know. */
export type ModelFamily = 'haiku' | 'sonnet' | 'opus' | 'fable'
/** Tiers the sizes know (a task's tier as planned). */
export type Tier = 'light' | 'medium' | 'careful' | 'heavy' | 'fable'

/** 12 x 10 flame: f = tip, o = body, e = eye, . = empty. */
export const EMBER_GRID: readonly string[] = [
  '.....f......',
  '....ff......',
  '....fff..f..',
  '...ffoff.f..',
  '...foooff...',
  '..fooooof...',
  '..ooeooeo...',
  '..oooooooo..',
  '...oooooo...',
  '....oooo....',
]

const GRID_W = 12
const GRID_H = 10

/** Body and tip colour per family. */
export const FAMILY_COLOURS: Readonly<Record<ModelFamily, { body: string; tip: string }>> = {
  haiku: { body: '#fff1b8', tip: '#ffd36e' },
  sonnet: { body: '#ffb070', tip: '#ffd36e' },
  opus: { body: '#ff5a2c', tip: '#ffb347' },
  fable: { body: '#b48cff', tip: '#7fe7ff' },
}

export const EYE_COLOUR = '#1a1918'

/** An unknown model is drawn in Opus colours at this opacity. */
export const UNKNOWN_OPACITY = 0.6

/** The bar and panel background the terminal glyph of an unknown model is blended over. */
export const CARD_BG = '#232220'

/** CSS px per grid cell, by tier. */
export const TIER_PX: Readonly<Record<Tier, number>> = {
  light: 1.3,
  medium: 1.7,
  careful: 2.1,
  heavy: 2.5,
  fable: 2.5,
}

/** The model a tier is run on (mirrors the `model:` of the isaya-* agent files); colours a planned task. */
const TIER_FAMILY: Readonly<Record<Tier, ModelFamily>> = {
  light: 'haiku',
  medium: 'sonnet',
  careful: 'opus',
  heavy: 'opus',
  fable: 'fable',
}

/** The suggested model of a planned tier; undefined for no or an unknown tier (not `tierOf`, which falls back to medium). */
export function tierFamily(tier: string | undefined): ModelFamily | undefined {
  const t = typeof tier === 'string' ? tier.trim().toLowerCase() : ''
  return Object.hasOwn(TIER_FAMILY, t) ? TIER_FAMILY[t as Tier] : undefined
}

/** The family in a model id ('claude-opus-5-5', 'opus', 'Sonnet'), or undefined. */
export function modelFamily(model: string | undefined): ModelFamily | undefined {
  if (typeof model !== 'string') return undefined
  const m = model.toLowerCase().match(/haiku|sonnet|opus|fable/)
  return m ? (m[0] as ModelFamily) : undefined
}

/** The tier as known ('Careful' reads as careful); anything else is medium. */
export function tierOf(tier: string | undefined): Tier {
  const t = typeof tier === 'string' ? tier.trim().toLowerCase() : ''
  return t === 'light' || t === 'medium' || t === 'careful' || t === 'heavy' || t === 'fable' ? t : 'medium'
}

/** Body and tip for a model, and whether it is unknown (drawn faded). */
export function emberColours(model: string | undefined): { body: string; tip: string; isKnown: boolean } {
  const fam = modelFamily(model)
  const c = FAMILY_COLOURS[fam ?? 'opus']
  return { body: c.body, tip: c.tip, isKnown: fam !== undefined }
}

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * The flame as an SVG document: 12 x 10 cells, crisp pixels, a slow bob that
 * stops under prefers-reduced-motion. Cell size = the tier's px x `scale`
 * (`scale` <= 0 or not a number counts as 1). An unknown model is Opus at 60 %.
 */
/** The drawn size of an SVG document from its root `width` and `height` (px), for the Svg element's own props. */
export function svgSize(source: string): { width: number; height: number } | Record<string, never> {
  const m = /<svg[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/.exec(source)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : {}
}

export function emberSvg(model: string | undefined, tier: string | undefined, scale = 1): string {
  const { body, tip, isKnown } = emberColours(model)
  const pal: Record<string, string> = { o: body, f: tip, e: EYE_COLOUR }
  const s = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : 1
  const px = TIER_PX[tierOf(tier)] * s
  let rects = ''
  EMBER_GRID.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      const c = row[x]!
      let run = 1
      while (x + run < row.length && row[x + run] === c) run++
      const fill = pal[c]
      if (fill !== undefined) rects += `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${fill}"/>`
      x += run
    }
  })
  const style =
    '<style>@keyframes bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-0.5px)}}' +
    '.bob{animation:bob 2.2s ease-in-out infinite}' +
    '@media (prefers-reduced-motion:reduce){.bob{animation:none}}</style>'
  const fade = isKnown ? '' : ` opacity="${UNKNOWN_OPACITY}"`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${round2(GRID_W * px)}" height="${round2(GRID_H * px)}" ` +
    `viewBox="0 0 ${GRID_W} ${GRID_H}" shape-rendering="crispEdges">${style}<g class="bob"${fade}>${rects}</g></svg>`
  )
}

/** `fg` laid over `bg` at `alpha`, as #rrggbb. */
export function blend(fg: string, bg: string, alpha: number): string {
  const ch = (hex: string, i: number): number => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16)
  let out = '#'
  for (let i = 0; i < 3; i++) {
    const v = Math.round(ch(fg, i) * alpha + ch(bg, i) * (1 - alpha))
    out += v.toString(16).padStart(2, '0')
  }
  return out
}

/**
 * The terminal's stand-in: '▴' for light and medium, '▲' for careful, heavy
 * and fable, in the body colour (an unknown model: Opus body at 60 % over the card).
 */
export function emberGlyph(model: string | undefined, tier: string | undefined): { char: '▴' | '▲'; color: string } {
  const t = tierOf(tier)
  const { body, isKnown } = emberColours(model)
  return {
    char: t === 'light' || t === 'medium' ? '▴' : '▲',
    color: isKnown ? body : blend(body, CARD_BG, UNKNOWN_OPACITY),
  }
}
