// A fake `$` for Node tests: versioned $.state with compare-and-set, a clock
// whose timers are recorded (and fired only when a test says so), pane ops
// that record opens and closes, tool and command registration.
// Not a test file itself (no .test. in the name).

export const NOW = Date.parse('2026-11-12T10:00:00Z')

/** Throws when a value holds `undefined` anywhere ($.state values must be JSON). */
export function assertJson(value, path = 'value') {
  if (value === undefined) throw new Error(`${path} is undefined`)
  if (Array.isArray(value)) value.forEach((v, i) => assertJson(v, `${path}[${i}]`))
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertJson(v, `${path}.${k}`)
  }
}

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

/**
 * @param {{ now?: number, placeOpens?: boolean, agents?: { id: string, status: string }[] }} opts
 *   placeOpens: what ui.open answers for isPlaced (default true).
 *   agents: what $.agent.list() answers (default []); change f.agents in a test.
 */
export function fakeEngine(opts = {}) {
  const st = new Map()
  const f = {
    now: opts.now ?? NOW,
    placeOpens: opts.placeOpens ?? true,
    opens: [],
    closes: [],
    invalidates: 0,
    timers: [],
    panes: [],
    tools: [],
    commands: [],
    stateWrites: 0,
    agents: opts.agents ?? [],
    agentLists: 0,
    store: new Map(),
  }
  const timer = (kind, ms, fn) => {
    const t = { kind, ms, fn, at: f.now + ms, cancelled: false }
    f.timers.push(t)
    return { cancel: () => void (t.cancelled = true) }
  }
  f.live = kind => f.timers.filter(t => !t.cancelled && (kind === undefined || t.kind === kind))
  f.read = key => clone(st.get(key)?.value)
  f.$ = {
    clock: {
      now: async () => f.now,
      every: (ms, fn) => timer('every', ms, fn),
      after: (ms, fn) => timer('after', ms, fn),
    },
    state: {
      get: async ref => {
        const s = st.get(ref.key) ?? { value: undefined, version: 0 }
        return { value: clone(s.value), version: s.version }
      },
      set: async (ref, value, options) => {
        assertJson(value)
        const s = st.get(ref.key) ?? { value: undefined, version: 0 }
        if (options?.ifVersion !== undefined && options.ifVersion !== s.version) return { isSet: false, version: s.version }
        const version = s.version + 1
        st.set(ref.key, { value: clone(value), version })
        f.stateWrites++
        return { isSet: true, version }
      },
    },
    ui: {
      open: async args => {
        f.opens.push(args)
        const placed = f.placeOpens
        const p = f.panes.find(x => x.id === args.id)
        if (p) p.isPlaced = p.isPlaced || placed
        else f.panes.push({ id: args.id, title: args.title ?? args.id, isShown: placed, isFocused: false, isPlaced: placed })
        return placed ? { isPlaced: true } : { isPlaced: false, reason: 'narrow' }
      },
      close: async ({ id }) => {
        f.closes.push(id)
        f.panes = f.panes.filter(p => p.id !== id)
      },
      panes: async () => f.panes.map(p => ({ ...p })),
      invalidate: () => void f.invalidates++,
    },
    agent: {
      list: async () => {
        f.agentLists++
        return clone(f.agents)
      },
    },
    store: {
      get: async key => clone(f.store.get(key)),
      set: async (key, value) => {
        assertJson(value)
        f.store.set(key, clone(value))
      },
      delete: async key => void f.store.delete(key),
    },
    tool: { register: async spec => void f.tools.push(spec) },
    command: { register: async spec => void f.commands.push(spec) },
  }
  return f
}

/** Lets fire-and-forget promises settle. */
export const flush = () => new Promise(r => setImmediate(r))
