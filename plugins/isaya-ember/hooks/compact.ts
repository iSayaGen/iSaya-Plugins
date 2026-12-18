// compact: the cache facts after a compaction of the main conversation.
//
// A compaction swaps the conversation for a much smaller one that was never
// sent. Without this, the band kept the last reply's facts (the old, large
// prefix) and priced the next send from them. After a compaction the facts say:
// cold (nothing of the new conversation is cached), sized like the new
// conversation, `compacted: true`. Keepwarm treats such facts as "no request
// yet" (state.readCache), so no ping re-sends the old transcript; the next real
// reply writes normal facts again.

import type { EngineInterface, Hook } from 'claude-code'
import type { CacheFacts } from '../types'
import { readCacheAny, writeCache } from './state.ts'
import { armKeepwarm } from './keepwarm.ts'

/** The tick's check waits this long after the last request (a reply's context reading may land a moment after its facts). */
export const COMPACT_CHECK_AFTER_MS = 2 * 60 * 1000

function count(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0
}

/**
 * The facts after a compaction, or undefined when the new size is unknown.
 * `newSize`: the conversation's size afterwards. When the counts are given,
 * the part the compaction left alone (old prefix − tokensBefore: system
 * prompt, tools) is added to tokensAfter, so the result is the whole prefix
 * whether the counts cover the messages only or the whole context.
 */
export function compactedFacts(
  prev: CacheFacts | undefined,
  sid: string,
  now: number,
  sizes: { tokensBefore?: number; tokensAfter?: number; measured?: number },
): CacheFacts | undefined {
  let size: number | undefined
  const after = count(sizes.tokensAfter)
  if (after > 0) {
    const before = count(sizes.tokensBefore)
    const old = prev ? count(prev.cacheReadTokens) + count(prev.cacheWriteTokens) + count(prev.inputTokens) : 0
    size = before > 0 && old > 0 ? Math.max(0, old - before) + after : after
  } else if (count(sizes.measured) > 0) {
    size = count(sizes.measured)
  }
  if (size === undefined) return undefined
  const f: CacheFacts = {
    sid,
    lastRequestAt: prev ? prev.lastRequestAt : now,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: Math.round(size),
    compacted: true,
  }
  if (prev?.model !== undefined) f.model = prev.model
  if (prev?.contextWindow !== undefined) f.contextWindow = prev.contextWindow
  return f
}

/**
 * session.compact: after the main conversation's compaction, writes the new
 * facts and re-arms keepwarm (which then waits for the next real reply).
 * Never throws after next; it catches its own errors, so it needs no .catch
 * (one would be safe: next is replay-safe in a .catch handler, so it would not
 * run a second summarizer request). A subagent's or a precompute's compaction is left alone.
 */
export const onCompact: Hook<'session.compact'> = async ($, e, next) => {
  const result = await next(e)
  if (e.agentId !== undefined || e.trigger === 'precompute') return result
  try {
    if (!result || result.skip !== undefined) return result
    const sid = await $.session.id()
    const now = await $.clock.now()
    const prev = await readCacheAny($, sid)
    const sizes: { tokensBefore?: number; tokensAfter?: number } = {}
    if (typeof result.tokensBefore === 'number') sizes.tokensBefore = result.tokensBefore
    if (typeof result.tokensAfter === 'number') sizes.tokensAfter = result.tokensAfter
    const facts = compactedFacts(prev, sid, now, sizes)
    // No sizes: the band's tick measures the new conversation once it is installed.
    if (facts) {
      await writeCache($, facts)
      await armKeepwarm($)
    }
  } catch {
    // the band keeps the old facts until the next reply
  }
  return result
}

/**
 * The band tick's check, for a compaction the hook did not see (it ran before
 * this code was loaded, or gave no sizes): this process's facts are normal,
 * yet the engine has no context reading, which it drops only right after a
 * compaction (or before a live window's first reply). Then the new size is
 * measured once (the /context estimate) and compacted facts are written.
 * Only $.state facts count: a fresh process has none (its band reads the
 * store's copy), so an absent reading after a restart never triggers this.
 */
export async function checkCompacted($: EngineInterface): Promise<boolean> {
  try {
    const sid = await $.session.id()
    const prev = await readCacheAny($, sid)
    if (!prev || prev.compacted) return false
    const now = await $.clock.now()
    if (now - prev.lastRequestAt < COMPACT_CHECK_AFTER_MS) return false
    const u = await $.session.usage()
    if (typeof u.context.tokens === 'number') return false
    const measured = (await $.session.usage({ breakdown: 'summary' })).context.breakdown?.totalTokens
    const facts = compactedFacts(prev, sid, now, { measured: count(measured) })
    if (!facts) return false
    // Re-read: a reply that landed meanwhile wins.
    const latest = await readCacheAny($, sid)
    if (!latest || latest.lastRequestAt !== prev.lastRequestAt || latest.compacted) return false
    await writeCache($, facts)
    await armKeepwarm($)
    return true
  } catch {
    return false
  }
}
