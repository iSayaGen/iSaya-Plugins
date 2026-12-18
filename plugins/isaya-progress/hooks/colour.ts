// colour: the bar's colour, lavender (the build colour) or heat (yellow-orange → orange → red,
// as the panel's strips and iSaya Ember's look). The person's choice, kept in $.store so it
// holds across sessions and restarts. Switched by pressing the bar's percent (desktop) or
// with /isaya-progress colour.

import type { EngineInterface } from 'claude-code'

export type BarColour = 'lavender' | 'heat'

/** The heat grade, left to right (the panel's strips use the same stops). */
export const HEAT = ['#ffb020', '#ff6a2b', '#e0393e'] as const

/** The $.store key (one value for all sessions of this person). */
export const COLOUR_KEY = 'barColour'

export const DEFAULT_COLOUR: BarColour = 'lavender'

const clean = (v: unknown): BarColour => (v === 'heat' ? 'heat' : 'lavender')

/** The chosen colour; lavender when unset or unreadable. */
export async function readBarColour($: EngineInterface): Promise<BarColour> {
  try {
    return clean(await $.store.get(COLOUR_KEY))
  } catch {
    return DEFAULT_COLOUR
  }
}

/** Sets the colour ('toggle' flips it), redraws, and returns the new one. */
export async function setBarColour($: EngineInterface, to: BarColour | 'toggle'): Promise<BarColour> {
  const next: BarColour = to === 'toggle' ? ((await readBarColour($)) === 'heat' ? 'lavender' : 'heat') : to
  await $.store.set(COLOUR_KEY, next)
  $.ui.invalidate('ui.render') // a $.store write does not redraw by itself
  return next
}

/**
 * Recolours a track drawn in `build` (lavender) with the heat grade across its whole width,
 * so the fill's end shows how far the build is. Label text on the pill turns dark.
 */
export function heatTrack(svg: string, width: number, build: string, buildInk: string): string {
  const stops = HEAT.map((c, i) => `<stop offset="${i / (HEAT.length - 1)}" stop-color="${c}"/>`).join('')
  const defs = `<defs><linearGradient id="isaya-heat" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${width}" y2="0">${stops}</linearGradient></defs>`
  return svg
    .replace(/(<svg[^>]*>)/, `$1${defs}`)
    .split(`fill="${build}"`).join('fill="url(#isaya-heat)"')
    .split(`stroke="${build}"`).join('stroke="url(#isaya-heat)"')
    .split(`fill="${buildInk}"`).join('fill="#1a1918"')
}

/** The single colour for the dot and terminal glyphs: lavender, or heat's start (running) / middle (finished). */
export function solidColour(colour: BarColour, lavender: string, finished: boolean): string {
  return colour === 'heat' ? (finished ? HEAT[1] : HEAT[0]) : lavender
}
