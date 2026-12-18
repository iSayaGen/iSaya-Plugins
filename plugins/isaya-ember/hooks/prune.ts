// prune: removes the store keys of sessions that have gone quiet, so the
// plugin's one store file (and readEffSum, which reads every `eff:` key on
// every request) stays small over the months.
//
// Runs at session start, at most once per PRUNE_EVERY_MS. A session is old
// when its newest timestamp (cache facts, reserve entry, switch end, guard
// stop) is more than IDLE_MS ago. A session with no timestamp at all (only
// `eff:` or `reserve-off:`) is noted in `prune:seen` the first time and is old
// IDLE_MS later. This process's own session is never touched, and a switch
// still on is never old (its end lies ahead).
//
// An old session's `eff:` total moves into `eff:archived` before its key goes,
// so the sum of all `eff:` keys (the learned rate's baseline) does not jump.
// Deleting another session's keys is not atomic against that session: an
// IDLE_MS-quiet session writes nothing (keepwarm runs 12 h at most), so the
// race needs a session that wakes up in the same instant.

import type { EngineInterface } from 'claude-code'
import { num } from './cost.ts'
import { GUARD_STOP_PREFIX } from './guard.ts'
import { EFF_PREFIX, parseEntry, RESERVE_PREFIX } from './reserve.ts'

export const PRUNE_AT_KEY = 'prune:at'
export const PRUNE_SEEN_KEY = 'prune:seen'
/** Under EFF_PREFIX, so readEffSum counts it with the live sessions. */
export const EFF_ARCHIVE_KEY = `${EFF_PREFIX}archived`
export const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000
export const IDLE_MS = 48 * 60 * 60 * 1000

/** Every per-session prefix; the session id follows it. */
export const SESSION_PREFIXES: readonly string[] = [EFF_PREFIX, 'cache:', 'switch:', RESERVE_PREFIX, 'reserve-off:', GUARD_STOP_PREFIX]

type Found = { keys: string[]; last?: number; effKey?: string }

const later = (a: number | undefined, b: unknown): number | undefined =>
  typeof b === 'number' && Number.isFinite(b) ? (a === undefined ? b : Math.max(a, b)) : a

/** The newest timestamp a per-session value carries (cache facts, reserve entry, switch end, guard stop). */
export function stampOf(prefix: string, raw: unknown): number | undefined {
  if (prefix === GUARD_STOP_PREFIX) return later(undefined, raw)
  if (typeof raw !== 'object' || raw === null) return undefined
  const v = raw as Record<string, unknown>
  if (prefix === 'cache:') return later(undefined, v.lastRequestAt)
  if (prefix === 'switch:') return later(undefined, v.armedUntil)
  if (prefix === RESERVE_PREFIX) {
    const e = parseEntry(raw)
    return e ? Math.max(e.at, e.until) : undefined
  }
  return undefined
}

function parseSeen(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  return out
}

/** What one run did, for tests. */
export type PruneResult = { ran: boolean; removed: string[] }

/** Removes the keys of old sessions (see the top of this file). Never throws. */
export async function pruneStore($: EngineInterface): Promise<PruneResult> {
  const removed: string[] = []
  try {
    const now = await $.clock.now()
    const lastRun = await $.store.get(PRUNE_AT_KEY)
    if (typeof lastRun === 'number' && now >= lastRun && now - lastRun < PRUNE_EVERY_MS) return { ran: false, removed }
    const own = await $.session.id()

    const sessions = new Map<string, Found>()
    for (const key of await $.store.keys()) {
      if (key === EFF_ARCHIVE_KEY) continue
      const prefix = SESSION_PREFIXES.find(p => key.startsWith(p))
      if (prefix === undefined) continue
      const sid = key.slice(prefix.length)
      if (!sid || sid === own) continue
      const f = sessions.get(sid) ?? { keys: [] }
      f.keys.push(key)
      if (prefix === EFF_PREFIX) f.effKey = key
      else f.last = later(f.last, stampOf(prefix, await $.store.get(key)))
      sessions.set(sid, f)
    }

    const seenBefore = parseSeen(await $.store.get(PRUNE_SEEN_KEY))
    const seen: Record<string, number> = {}
    let archived = num(await $.store.get(EFF_ARCHIVE_KEY))
    for (const [sid, f] of sessions) {
      let since = f.last
      if (since === undefined) {
        since = seenBefore[sid] ?? now
        seen[sid] = since
      }
      if (!(now - since > IDLE_MS)) continue
      const eff = f.effKey ? num(await $.store.get(f.effKey)) : 0
      // The archive is written before any key goes: a failure part-way loses no tokens.
      if (eff > 0) {
        archived += eff
        await $.store.set(EFF_ARCHIVE_KEY, archived)
      }
      for (const key of f.keys) await $.store.delete(key)
      removed.push(sid)
      delete seen[sid]
    }

    if (Object.keys(seen).length > 0) await $.store.set(PRUNE_SEEN_KEY, seen)
    else if (Object.keys(seenBefore).length > 0) await $.store.delete(PRUNE_SEEN_KEY)
    await $.store.set(PRUNE_AT_KEY, now)
    return { ran: true, removed }
  } catch {
    // Housekeeping never holds up a session start.
    return { ran: false, removed }
  }
}
