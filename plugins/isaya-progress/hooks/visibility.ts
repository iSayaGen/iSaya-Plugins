// visibility: opening and closing the Agents panel, and the bar's close mark.
//
// - The panel opens by itself once per build, on the first plan report, never
//   after the person closed it during that build, never taking the keys.
// - An open pane that no surface draws yet (an unasked open on a narrow
//   terminal) counts as closed: the person's toggle opens (and places) it.
// - The bar's close mark hides a running build (and closes the panel) and
//   clears a finished one. The next progress report shows a hidden build again.
// The panel only shows: nothing here starts agents or changes files.

import type { EngineInterface, Hook } from 'claude-code'
import { armClocks } from './clocks.ts'
import { updateBuild, updateHelpers } from './state.ts'

/** The panel's pane id. */
export const PANEL_ID = 'isaya-progress'
/** Tab label (shown only while several panes are open). */
export const PANEL_TITLE = 'Agents'
/** Columns asked for when docked (the engine caps and the person's drag wins). */
export const PANEL_COLUMNS = 56

const openArgs = () => ({ id: PANEL_ID, title: PANEL_TITLE, columns: PANEL_COLUMNS })

/**
 * Opens the panel without waiting and without taking the keys (no focus, no
 * holdToasts, no closeOnEscape). A refusal or failure is swallowed.
 */
export function autoOpenPanel($: EngineInterface): void {
  void Promise.resolve()
    .then(() => $.ui.open(openArgs()))
    .catch(() => {})
}

/** Opens the panel and waits; resolves whether a surface draws it now. */
export async function openPanel($: EngineInterface): Promise<boolean> {
  try {
    const r = await $.ui.open(openArgs())
    return r.isPlaced
  } catch {
    return false
  }
}

/** Closes the panel (an id that is not open is left alone). Never throws. */
export async function closePanel($: EngineInterface): Promise<void> {
  try {
    await $.ui.close({ id: PANEL_ID })
  } catch {
    // Another plugin's ui.close hook refused it.
  }
}

/** Whether the panel is open and drawn (open but undrawn counts as closed). */
export async function panelShown($: EngineInterface): Promise<boolean> {
  try {
    return (await $.ui.panes()).some(p => p.id === PANEL_ID && p.isPlaced)
  } catch {
    return false
  }
}

/** The person's toggle: closes a drawn panel, otherwise opens (and so places) it. */
export async function togglePanel($: EngineInterface): Promise<'opened' | 'closed'> {
  if (await panelShown($)) {
    await closePanel($)
    return 'closed'
  }
  await openPanel($)
  return 'opened'
}

/**
 * The bar's close mark (the bar's onPress calls this): a running build is
 * hidden and the panel closed; a finished build is cleared with its helpers.
 * Resolves what it did. Never throws.
 */
export async function hideBuild($: EngineInterface): Promise<'hidden' | 'cleared' | 'none'> {
  try {
    let did = 'none' as 'hidden' | 'cleared' | 'none'
    await updateBuild($, b => {
      if (b === null) {
        did = 'none'
        return b
      }
      if (b.finished) {
        did = 'cleared'
        return null
      }
      did = 'hidden'
      return b.hidden ? b : { ...b, hidden: true }
    })
    if (did === 'cleared') await updateHelpers($, rows => (rows.length === 0 ? rows : []))
    if (did !== 'none') await closePanel($) // ✕ hides bar and panel, running or finished
    await armClocks($)
    return did
  } catch {
    return 'none'
  }
}

/**
 * ui.close: when the person closes our panel, the panel does not open by
 * itself again for this build. Always passes the close on (without next the
 * pane would stay open).
 */
export const onUiClose: Hook<'ui.close'> = async ($, e, next) => {
  const r = await next(e)
  if (e.id === PANEL_ID && e.origin?.kind === 'person') {
    try {
      await updateBuild($, b => (b === null || b.panelClosedByPerson ? b : { ...b, panelClosedByPerson: true }))
    } catch {
      // The panel only watches: never fail a close.
    }
  }
  return r
}
