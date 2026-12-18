// state: the values the mod keeps, per session and across sessions.
//
// $.state (this session, held by the engine, redraws the band):
//   windows  the usage windows last seen
//   switch   a mirror of this session's keepwarm switch, for drawing
//   cache    facts of the last main-loop request (written by the turn hooks)
// $.store (one JSON file per plugin, shared by every Claude Code process):
//   default        the new-session default, 'off' | 'on'
//   switch:<sid>   { armedUntil, mode? } while that session's switch is on; absent = off
//                  (mode is written only as '8h' or '12h'; absent reads as 'reset')
//   five           { resetsAt } the last 5H reset seen by any session
//   windows        the last usage windows seen by any session (display only)
//
// Keepwarm rules (decision 0001):
// - Each session has its own switch, keyed by session id. Nothing here
//   changes another session's switch, and no function changes all of them.
// - A switch is on only until the 5H reset it was armed for ('reset' mode),
//   or for 8 / 12 hours from the click, across the 5H reset ('8h' / '12h'
//   mode, the timed modes; 12h only from /isaya-ember warm 12h, decision 0004).
// - A new session starts from the default; with no 5H window running it
//   starts off. A resumed session keeps its switch while armedUntil is ahead;
//   an unknown id finds no record and is off.
// - The default is one store key holding one whole value. The store has no
//   compare-and-set, so "atomic" means: one set writes one complete value,
//   and a read accepts only 'off' | 'on' (anything else reads as shipped).
//
// Rules the engine holds us to: a $.state ref is a module-local const with
// literal `plugin` and `key`, used only in $.state calls (never exported),
// and every key is declared in types/index.d.ts.

import type { EngineInterface } from 'claude-code'
import type { CacheFacts, SwitchMode, SwitchValue, SwitchView, UsageWindow } from '../types'
import { runningFiveHourReset } from './windows.ts'

const WINDOWS = { plugin: 'isaya-ember', key: 'windows' } as const
const SWITCH = { plugin: 'isaya-ember', key: 'switch' } as const
const CACHE = { plugin: 'isaya-ember', key: 'cache' } as const

/** Decision 0001: a new session starts with keepwarm off unless the user changed the default. */
export const SHIPPED_DEFAULT: SwitchValue = 'off'

/** How long the 8h mode runs from the click. */
export const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000
/** How long the 12h mode runs from the click (command only, decision 0004). */
export const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000

/** The timed modes ('8h', '12h') and how long each runs from the click. */
export const TIMED_MS: Readonly<Record<'8h' | '12h', number>> = { '8h': EIGHT_HOURS_MS, '12h': TWELVE_HOURS_MS }

/** True for a timed mode: it runs a fixed time from the click and goes on across the 5H reset. */
export function isTimed(mode: SwitchMode): mode is '8h' | '12h' {
  return mode === '8h' || mode === '12h'
}

/** Store key of the new-session default. */
export const DEFAULT_KEY = 'default'
/** Store key of the last 5H reset seen by any session. */
export const FIVE_KEY = 'five'
/** Store key of the last usage windows seen by any session (the band's fallback). */
export const WINDOWS_KEY = 'windows'
/** Store key of one session's switch record. */
export function switchKey(sid: string): string {
  return `switch:${sid}`
}

/** Store key of one session's last cache facts (survives the process: the band's display, and keepwarm's re-arm in a new process while still warm). */
export function cacheKey(sid: string): string {
  return `cache:${sid}`
}

/** A stored cache-facts record for `sid`, or undefined when it is missing, malformed or another session's. */
export function parseCacheFacts(raw: unknown, sid: string): CacheFacts | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as Record<string, unknown>
  if (v.sid !== sid || typeof v.lastRequestAt !== 'number' || !Number.isFinite(v.lastRequestAt)) return undefined
  const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)
  const f: CacheFacts = { sid, lastRequestAt: v.lastRequestAt, cacheReadTokens: n(v.cacheReadTokens), cacheWriteTokens: n(v.cacheWriteTokens) }
  if (typeof v.inputTokens === 'number' && Number.isFinite(v.inputTokens)) f.inputTokens = n(v.inputTokens)
  if (typeof v.model === 'string' && v.model) f.model = v.model
  if (typeof v.contextWindow === 'number' && Number.isFinite(v.contextWindow) && v.contextWindow > 0) f.contextWindow = v.contextWindow
  if (v.compacted === true) f.compacted = true
  return f
}

/** Why a switch could not be turned on, or a value was refused. */
export type SwitchRefusal = 'no-window' | 'bad-value'
export type SwitchResult = { ok: true; state: 'off' } | { ok: true; state: 'on'; armedUntil: number; mode?: SwitchMode } | { ok: false; reason: SwitchRefusal }
/** A switch as decided: off, or on until armedUntil (ms since epoch). `mode` is present only as '8h' or '12h' (absent = 'reset'). */
export type SwitchDecision = { state: 'off' } | { state: 'on'; armedUntil: number; mode?: SwitchMode }
/** A saved switch record as read: `mode` only as '8h' or '12h' (absent = 'reset'). */
export type SavedSwitch = { armedUntil: number; mode?: SwitchMode }
/** How a session started, as classic.SessionStart names it. */
export type StartSource = 'startup' | 'resume' | 'fork' | 'clear' | 'compact'

// ---------------------------------------------------------------- pure rules

/** The default as read from the store: only 'on' or 'off' count; anything else is the shipped default. */
export function parseDefault(raw: unknown): SwitchValue {
  return raw === 'on' || raw === 'off' ? raw : SHIPPED_DEFAULT
}

/** The mode of a record, mirror or decision: '8h' or '12h' only when it says so; anything else (old records too) is 'reset'. */
export function modeOf(x: { mode?: unknown } | undefined): SwitchMode {
  if (x === undefined) return 'reset'
  return x.mode === '8h' || x.mode === '12h' ? x.mode : 'reset'
}

/** `{ armedUntil }`, plus `mode` only in a timed mode (the one shape every writer uses). */
function onShape(armedUntil: number, mode: SwitchMode): SavedSwitch {
  return isTimed(mode) ? { armedUntil, mode } : { armedUntil }
}

/** A saved switch record, or undefined when absent or malformed. A record without `mode` (or an unknown one) reads as 'reset'. */
export function parseSaved(raw: unknown): SavedSwitch | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const until = (raw as { armedUntil?: unknown }).armedUntil
  return typeof until === 'number' && Number.isFinite(until) ? onShape(until, modeOf(raw as { mode?: unknown })) : undefined
}

/** The remembered 5H reset (ms), or undefined when absent or malformed. */
export function parseFive(raw: unknown): number | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const at = (raw as { resetsAt?: unknown }).resetsAt
  return typeof at === 'number' && Number.isFinite(at) ? at : undefined
}

/** A saved record is on while its armedUntil is still ahead (either mode); it keeps its mode. */
export function savedDecision(saved: SavedSwitch | undefined, now: number): SwitchDecision {
  return saved && saved.armedUntil > now ? { state: 'on', ...onShape(saved.armedUntil, modeOf(saved)) } : { state: 'off' }
}

/** Arming needs a running 5H window (reset known and ahead); it arms until that reset. */
export function armDecision(fiveResetAt: number | undefined, now: number): SwitchResult {
  if (fiveResetAt === undefined || !(fiveResetAt > now)) return { ok: false, reason: 'no-window' }
  return { ok: true, state: 'on', armedUntil: fiveResetAt }
}

/**
 * The switch a session starts with.
 * - startup, clear (a new session): the default; on only while a 5H window runs.
 * - resume, fork, compact, or any other source: the saved record of this id while
 *   its armedUntil is ahead (its mode kept), else off. A fork or an unknown id has no record: off.
 * A new session never starts in a timed mode (8h, 12h).
 */
export function resolveStartSwitch(input: {
  source: string
  def: SwitchValue
  saved: SavedSwitch | undefined
  fiveResetAt: number | undefined
  now: number
}): SwitchDecision {
  const { source, def, saved, fiveResetAt, now } = input
  if (source === 'startup' || source === 'clear') {
    if (def !== 'on') return { state: 'off' }
    const armed = armDecision(fiveResetAt, now)
    return armed.ok && armed.state === 'on' ? { state: 'on', armedUntil: armed.armedUntil } : { state: 'off' }
  }
  return savedDecision(saved, now)
}

/** This session's switch from its mirror: off when the mirror belongs to another id or its time has passed. */
export function effectiveSwitch(view: SwitchView | undefined, sid: string, now: number): SwitchDecision {
  if (!view || view.sid !== sid || view.state !== 'on') return { state: 'off' }
  return savedDecision(typeof view.armedUntil === 'number' ? onShape(view.armedUntil, modeOf(view)) : undefined, now)
}

// ---------------------------------------------------------------- windows

/** The usage windows last seen; empty until the first API response. */
export async function readWindows($: EngineInterface): Promise<UsageWindow[]> {
  const { value } = await $.state.get(WINDOWS)
  return Array.isArray(value) ? value : []
}

/** Plain copies of usage windows (no engine objects kept). */
function copyWindows(list: readonly UsageWindow[]): UsageWindow[] {
  return list.map(w =>
    w.resetsAt === undefined
      ? { kind: w.kind, percentUsed: w.percentUsed }
      : { kind: w.kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt },
  )
}

/** Stores plain copies of the usage windows; a write redraws the band. */
export async function writeWindows($: EngineInterface, list: readonly UsageWindow[]): Promise<void> {
  await $.state.set(WINDOWS, copyWindows(list))
}

/** Stored windows as read: only well-formed entries; anything else reads as none. */
export function parseStoredWindows(raw: unknown): UsageWindow[] {
  if (!Array.isArray(raw)) return []
  const out: UsageWindow[] = []
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const w = v as Record<string, unknown>
    if (typeof w.kind !== 'string' || typeof w.percentUsed !== 'number' || !Number.isFinite(w.percentUsed)) continue
    const kind = w.kind as UsageWindow['kind']
    out.push(typeof w.resetsAt === 'string' ? { kind, percentUsed: w.percentUsed, resetsAt: w.resetsAt } : { kind, percentUsed: w.percentUsed })
  }
  return out
}

/**
 * Keeps the last windows in the store, so a session whose $.state is empty
 * (a new process, a plugin reload, before its first reply) still shows them.
 * The windows are the account's, the same for every session. Writes only a
 * non-empty list, and only when it changed. Best effort: never throws.
 */
export async function rememberWindows($: EngineInterface, list: readonly UsageWindow[]): Promise<void> {
  if (list.length === 0) return
  try {
    const copies = copyWindows(list)
    if (JSON.stringify(parseStoredWindows(await $.store.get(WINDOWS_KEY))) === JSON.stringify(copies)) return
    await $.store.set(WINDOWS_KEY, copies)
  } catch {
    // Best effort: the band falls back to "no window yet".
  }
}

/**
 * The windows to draw: this session's, else the last ones any session saw.
 * Display only (band, usage tool, command): keepwarm and the guard read
 * readWindows alone. A stored window whose reset has passed is dropped later
 * by windowView, so an old reading never shows as running.
 */
export async function readWindowsForDisplay($: EngineInterface): Promise<UsageWindow[]> {
  const own = await readWindows($)
  if (own.length > 0) return own
  try {
    return parseStoredWindows(await $.store.get(WINDOWS_KEY))
  } catch {
    return []
  }
}

/**
 * Remembers a running 5H reset in the store, so a new session (whose first
 * response has not come yet) knows a window runs. The 5H window is the
 * account's, the same for every session. Writes only when the reset changed.
 * Best effort: never throws.
 */
export async function rememberFiveHour($: EngineInterface, list: readonly UsageWindow[]): Promise<void> {
  try {
    const now = await $.clock.now()
    const at = runningFiveHourReset(list, now)
    if (at === undefined) return
    if (parseFive(await $.store.get(FIVE_KEY)) === at) return
    await $.store.set(FIVE_KEY, { resetsAt: at })
  } catch {
    // Best effort: a store failure never holds up the windows update.
  }
}

/** The running 5H reset (ms): this session's windows first, else the one remembered in the store. */
export async function fiveResetAt($: EngineInterface, now: number): Promise<number | undefined> {
  const live = runningFiveHourReset(await readWindows($), now)
  if (live !== undefined) return live
  const held = parseFive(await $.store.get(FIVE_KEY))
  return held !== undefined && held > now ? held : undefined
}

// ---------------------------------------------------------------- default

/** The new-session default, read fresh from the store on every call. */
export async function getDefault($: EngineInterface): Promise<SwitchValue> {
  return parseDefault(await $.store.get(DEFAULT_KEY))
}

/** Sets the new-session default: one key, one whole value. Running sessions are not touched. */
export async function setDefault($: EngineInterface, v: unknown): Promise<{ ok: true; value: SwitchValue } | { ok: false; reason: 'bad-value' }> {
  if (v !== 'on' && v !== 'off') return { ok: false, reason: 'bad-value' }
  await $.store.set(DEFAULT_KEY, v)
  return { ok: true, value: v }
}

// ---------------------------------------------------------------- this session's switch

/** Mirrors a decision into $.state for the band (with the session id beside it). */
async function mirror($: EngineInterface, sid: string, d: SwitchDecision): Promise<void> {
  const view: SwitchView = d.state === 'on' ? { sid, state: 'on', ...onShape(d.armedUntil, modeOf(d)) } : { sid, state: 'off' }
  await $.state.set(SWITCH, view)
}

/**
 * Writes the mirror of `sid`'s switch from a decision the caller read from
 * the store (keepwarm's armKeepwarm), so what the band draws matches what the
 * engine does. Never touches the store.
 */
export async function mirrorSwitch($: EngineInterface, sid: string, d: SwitchDecision): Promise<void> {
  await mirror($, sid, d)
}

/** Writes this session's record (on: set; off: delete) and the mirror. Never touches another id. */
async function save($: EngineInterface, sid: string, d: SwitchDecision, hadRecord: boolean): Promise<void> {
  if (d.state === 'on') await $.store.set(switchKey(sid), onShape(d.armedUntil, modeOf(d)))
  else if (hadRecord) await $.store.delete(switchKey(sid))
  await mirror($, sid, d)
}

/** This session's switch, from the store (the truth across restarts). Read-only. */
export async function getSwitch($: EngineInterface): Promise<SwitchDecision> {
  const sid = await $.session.id()
  const now = await $.clock.now()
  return savedDecision(parseSaved(await $.store.get(switchKey(sid))), now)
}

/** The mirror of this session's switch, for drawing; undefined until first written. */
export async function readSwitchView($: EngineInterface): Promise<SwitchView | undefined> {
  const { value } = await $.state.get(SWITCH)
  return value && typeof value === 'object' ? value : undefined
}

/**
 * Sets this session's switch:
 * - 'off': off, whatever the mode (8h and 12h included).
 * - 'on': 'reset' mode, until the running 5H reset (also how 8h / 12h is left). With
 *   no 5H window running it is refused with reason 'no-window': the switch stays
 *   off, and a running timed switch is turned off (it cannot go back to the reset cap).
 * - '8h' / '12h': that timed mode, armedUntil = now + 8 h / 12 h (a new run from
 *   now when one already runs). Needs a running 5H window like 'on' (refused
 *   'no-window', nothing changed).
 */
export async function setSwitch($: EngineInterface, v: unknown): Promise<SwitchResult> {
  if (v !== 'on' && v !== 'off' && v !== '8h' && v !== '12h') return { ok: false, reason: 'bad-value' }
  const sid = await $.session.id()
  const now = await $.clock.now()
  const raw = await $.store.get(switchKey(sid))
  const hadRecord = raw !== undefined
  if (v === 'off') {
    await save($, sid, { state: 'off' }, hadRecord)
    return { ok: true, state: 'off' }
  }
  const armed = armDecision(await fiveResetAt($, now), now)
  if (!armed.ok || armed.state !== 'on') {
    const cur = savedDecision(parseSaved(raw), now)
    if (v === 'on' && cur.state === 'on' && isTimed(modeOf(cur))) await save($, sid, { state: 'off' }, hadRecord)
    return armed
  }
  if (v === '8h' || v === '12h') {
    const armedUntil = now + TIMED_MS[v]
    await save($, sid, { state: 'on', armedUntil, mode: v }, hadRecord)
    return { ok: true, state: 'on', armedUntil, mode: v }
  }
  await save($, sid, { state: 'on', armedUntil: armed.armedUntil }, hadRecord)
  return armed
}

/**
 * The band's 8h toggle for this session (read from the store, not the mirror):
 * 8h running → back to 'reset' mode until the running 5H reset (setSwitch 'on'),
 * or off when no 5H window runs; otherwise (off or 'reset' mode) → 8h from now
 * (setSwitch '8h'; a running 12h is replaced by 8h from now). `left8h` says which way it went. Callers follow it with
 * keepwarm's armKeepwarm, like every setSwitch caller.
 */
export async function toggleEightHours($: EngineInterface): Promise<{ left8h: boolean; result: SwitchResult }> {
  const cur = await getSwitch($)
  const left8h = cur.state === 'on' && modeOf(cur) === '8h'
  return { left8h, result: await setSwitch($, left8h ? 'on' : '8h') }
}

/**
 * Sets this session's switch as it starts (call from classic.SessionStart with
 * e.source): a new session takes the default, a resumed one its own record.
 * Clears this session's own record when it has run out.
 */
export async function initSwitch($: EngineInterface, source: string): Promise<SwitchDecision> {
  const sid = await $.session.id()
  const now = await $.clock.now()
  const raw = await $.store.get(switchKey(sid))
  const d = resolveStartSwitch({
    source,
    def: await getDefault($),
    saved: parseSaved(raw),
    fiveResetAt: await fiveResetAt($, now),
    now,
  })
  await save($, sid, d, raw !== undefined)
  return d
}

// ---------------------------------------------------------------- cache facts

/**
 * Facts of the last main-loop request in this session, as keepwarm uses them:
 * undefined before the first one, when they belong to another id, and after a
 * compaction until the next real reply (a ping would re-send the old transcript).
 */
export async function readCache($: EngineInterface, sid?: string): Promise<CacheFacts | undefined> {
  const facts = await readCacheAny($, sid)
  return facts && !facts.compacted ? facts : undefined
}

/** The same facts, compacted ones included (the band and the compaction check). */
export async function readCacheAny($: EngineInterface, sid?: string): Promise<CacheFacts | undefined> {
  const { value } = await $.state.get(CACHE)
  if (!value || typeof value !== 'object') return undefined
  return sid === undefined || value.sid === sid ? value : undefined
}

/** Stores the facts of the last main-loop request (plain copy); a write redraws the band. */
export async function writeCache($: EngineInterface, facts: CacheFacts): Promise<void> {
  const copy: CacheFacts = {
    sid: facts.sid,
    lastRequestAt: facts.lastRequestAt,
    cacheReadTokens: facts.cacheReadTokens,
    cacheWriteTokens: facts.cacheWriteTokens,
  }
  if (facts.inputTokens !== undefined) copy.inputTokens = facts.inputTokens
  if (facts.model !== undefined) copy.model = facts.model
  if (facts.contextWindow !== undefined) copy.contextWindow = facts.contextWindow
  if (facts.compacted === true) copy.compacted = true
  // The ref is written inline: the engine's loader refuses the shared module-level
  // CACHE const once readCache and writeCache are both reachable from the hooks.
  await $.state.set({ plugin: 'isaya-ember', key: 'cache' }, copy)
  // Also kept in $.store: $.state is gone when the process ends (app restart, laptop
  // sleep, the desktop app stopping an idle session). The band shows it for a resumed
  // session; keepwarm's armKeepwarm copies it back only while the cache is still warm.
  try {
    await $.store.set(cacheKey(facts.sid), copy)
  } catch {
    // the band falls back to "nothing cached yet"
  }
}
