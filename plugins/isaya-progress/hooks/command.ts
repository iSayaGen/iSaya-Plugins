// command: /isaya-progress. No option: show or hide the Agents panel.
// open / close: the panel. clear: remove a finished build and its helpers
// (a running build is left alone). Replies are short: a plugin command's
// text also reaches the model.

import type { CommandSpec, EngineInterface, MatchedHook } from 'claude-code'
import { armClocks } from './clocks.ts'
import { setBarColour } from './colour.ts'
import { updateBuild, updateHelpers } from './state.ts'
import { closePanel, openPanel, togglePanel } from './visibility.ts'

export const COMMAND = 'isaya-progress'

export const COMMAND_SPEC: CommandSpec = {
  name: 'isaya-progress',
  description: 'iSaya Progress: show or hide the Agents panel, or clear a finished build',
  argumentHint: '[open | close | clear | colour]',
  // Runs at once, even mid-turn, so the panel can be shown during a long build.
  immediate: true,
}

/** Registers /isaya-progress; call from session.start. */
export async function registerCommand($: EngineInterface): Promise<void> {
  await $.command.register(COMMAND_SPEC)
}

export const HELP_TEXT = [
  '/isaya-progress options:',
  '  (none)   show or hide the Agents panel',
  '  open     show the Agents panel',
  '  close    hide the Agents panel',
  '  clear    remove a finished build from the bar and panel',
  '  colour   switch the bar between lavender and heat (or: colour lavender | colour heat)',
].join('\n')

export const TEXT = {
  opened: 'Agents panel shown.',
  closed: 'Agents panel hidden.',
  cleared: 'Finished build cleared.',
  running: 'The build is still running: nothing cleared.',
  noBuild: 'No build to clear.',
} as const

/** The option as typed: trimmed, lower case, spaces folded. */
export function normalize(args: unknown): string {
  return typeof args === 'string' ? args.trim().toLowerCase().replace(/\s+/g, ' ') : ''
}

/** Clears a finished build and its helpers; a running build is left alone. */
export async function clearFinished($: EngineInterface): Promise<'cleared' | 'running' | 'none'> {
  let did = 'none' as 'cleared' | 'running' | 'none'
  await updateBuild($, b => {
    if (b === null) {
      did = 'none'
      return b
    }
    if (!b.finished) {
      did = 'running'
      return b
    }
    did = 'cleared'
    return null
  })
  if (did === 'cleared') {
    await updateHelpers($, rows => (rows.length === 0 ? rows : []))
    await armClocks($)
  }
  return did
}

/** Runs one option and returns the reply text. */
export async function runOption($: EngineInterface, args: unknown): Promise<string> {
  const opt = normalize(args)
  switch (opt) {
    case '':
      return (await togglePanel($)) === 'opened' ? TEXT.opened : TEXT.closed
    case 'open':
      await openPanel($)
      return TEXT.opened
    case 'close':
      await closePanel($)
      return TEXT.closed
    case 'clear': {
      const did = await clearFinished($)
      return did === 'cleared' ? TEXT.cleared : did === 'running' ? TEXT.running : TEXT.noBuild
    }
    case 'colour':
    case 'color':
    case 'colour lavender':
    case 'color lavender':
    case 'colour heat':
    case 'color heat': {
      const to = opt.endsWith('heat') ? 'heat' : opt.endsWith('lavender') ? 'lavender' : 'toggle'
      return `Bar colour: ${await setBarColour($, to)}.`
    }
    default:
      return `Unknown option: ${opt}\n${HELP_TEXT}`
  }
}

/** command.run on /isaya-progress. */
export const onCommand: MatchedHook<'command.run', { command: 'isaya-progress' }> = async ($, e) => {
  try {
    return { text: await runOption($, e.args) }
  } catch {
    return { text: 'isaya-progress: that did not work; nothing changed.' }
  }
}
