// mascot: Ember, the band's pixel-art mascot. Pure: grids in, SVG text out.
// Warm = a small orange flame (12x10). Cold = the same flame turned blue,
// eyes closed (the user's pick, 2026-11-11: "Blue Ember").
// The terminal cannot draw Svg (its table only has an empty stub): it gets a one-character stand-in.

export type MascotLook = 'warm' | 'blue'

/** The look for a cache state. */
export function lookFor(warm: boolean): MascotLook {
  return warm ? 'warm' : 'blue'
}

export const WARM_GRID: readonly string[] = [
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

/** The same flame, eyes closed ('-' draws a thin lid line). */
export const BLUE_GRID: readonly string[] = [
  '.....f......',
  '....ff......',
  '....fff..f..',
  '...ffoff.f..',
  '...foooff...',
  '..fooooof...',
  '..o-oo-oo...',
  '..oooooooo..',
  '...oooooo...',
  '....oooo....',
]

export function gridFor(look: MascotLook): readonly string[] {
  return look === 'warm' ? WARM_GRID : BLUE_GRID
}

/** Colours per grid letter, by look. A missing letter is transparent. */
export function paletteFor(look: MascotLook): Readonly<Record<string, string>> {
  if (look === 'warm') return { o: '#ff6a2b', f: '#ffd36e', e: '#1a1918' }
  return { o: '#4f9fd6', f: '#bfe6ff', '-': '#1a1918' }
}

/** The look's pixel size as [columns, rows]. */
export function gridSize(look: MascotLook): [number, number] {
  const g = gridFor(look)
  return [g[0]!.length, g.length]
}

/**
 * The look as an SVG document (crisp pixels; horizontal runs merged). Display
 * width is 12 * px. A warm flame bobs slowly; the motion stops under
 * prefers-reduced-motion. A '-' pixel is a closed eye: a thin line, not a square.
 */
export function mascotSvg(look: MascotLook, px = 2.4): string {
  const grid = gridFor(look)
  const pal = paletteFor(look)
  const [W, H] = gridSize(look)
  let rects = ''
  grid.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      const c = row[x]!
      const fill = pal[c]
      let run = 1
      while (x + run < row.length && row[x + run] === c) run++
      if (fill) {
        rects += c === '-'
          ? `<rect x="${x}" y="${y + 0.3}" width="${run}" height="0.4" fill="${fill}"/>`
          : `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${fill}"/>`
      }
      x += run
    }
  })
  const width = 12 * px
  const height = Math.round(12 * px * (H / W) * 100) / 100
  const bob =
    look === 'warm'
      ? '<style>@keyframes b{50%{transform:translateY(-0.6px)}}.b{animation:b 2.4s ease-in-out infinite}@media (prefers-reduced-motion:reduce){.b{animation:none}}</style>'
      : ''
  const open = look === 'warm' ? '<g class="b">' : '<g>'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges">${bob}${open}${rects}</g></svg>`
}

/** What a mascot says when it cannot be seen. */
export function mascotAlt(look: MascotLook): string {
  return look === 'warm' ? 'Ember, awake: the cache is warm' : 'Ember, blue and asleep: the cache is cold'
}

/** The terminal's stand-in: one coloured character. */
export function standIn(warm: boolean): { char: string; color: string } {
  return warm ? { char: '▲', color: '#ff6a2b' } : { char: '▲', color: '#4f9fd6' }
}
