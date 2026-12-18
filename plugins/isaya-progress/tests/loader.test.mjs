// Loader check: register wires the hooks, and session.start registers the
// tools and the command. Uses a fake `on` and a fake `$`; no engine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from '../hooks/register.ts'
import { stopClocks } from '../hooks/clocks.ts'
import { fakeEngine } from './fake-engine.mjs'

function wire() {
  const hooks = []
  const on = (event, ...rest) => {
    const handler = rest[rest.length - 1]
    const matcher = rest.length > 1 ? rest[0] : undefined
    hooks.push({ event, matcher, handler })
    return { catch: () => {} }
  }
  register(on, {})
  return hooks
}

test('loader: register wires session.start, both tools, the command, ui.close and the agent events', () => {
  const hooks = wire()
  const names = hooks.map(h => (h.matcher ? `${h.event}${JSON.stringify(h.matcher)}` : h.event))
  assert.deepEqual(names, [
    'session.start',
    'tool.call{"tool":"mcp__isaya-progress__progress"}',
    'tool.call{"tool":"mcp__isaya-progress__step"}',
    'tool.call',
    'command.run{"command":"isaya-progress"}',
    'ui.close',
    'agent.spawn',
    'turn.step',
    'turn.complete',
    'ui.render{"component":"AbovePrompt"}',
    'ui.render{"component":"Pane","requestId":"isaya-progress"}',
  ])
})

test('loader: session.start passes the event on, then registers the tools and the command', async () => {
  const hook = wire().find(h => h.event === 'session.start').handler
  const f = fakeEngine()
  let nextCalled = null
  const result = await hook(f.$, { type: 'session.start' }, async e => {
    nextCalled = e
    return 'ok'
  })
  assert.equal(result, 'ok')
  assert.deepEqual(nextCalled, { type: 'session.start' })
  assert.deepEqual(f.tools.map(t => t.name), ['progress', 'step'])
  assert.deepEqual(f.commands.map(c => c.name), ['isaya-progress'])
  assert.equal(f.commands[0].immediate, true)
  stopClocks()
})
