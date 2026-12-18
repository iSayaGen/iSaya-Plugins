// Runs the engine-kit tests (tests/*.test.tsx) with the mod toolchain's own
// runner, `claude plugin test .`, so `node --test tests` covers both.
// Skipped, not failed, where the `claude` CLI is not on PATH or while there are
// no engine-kit tests (tests/*.test.tsx) yet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const testsDir = join(root, 'tests')

test('engine kit: claude plugin test . passes', t => {
  const kitTests = readdirSync(testsDir).filter(f => f.endsWith('.test.tsx'))
  if (kitTests.length === 0) {
    t.skip('no engine-kit tests (tests/*.test.tsx) yet')
    return
  }
  const run = spawnSync('claude', ['plugin', 'test', '.'], { cwd: root, encoding: 'utf8', timeout: 180_000 })
  if (run.error && run.error.code === 'ENOENT') {
    t.skip('the claude CLI is not on PATH')
    return
  }
  assert.ifError(run.error)
  assert.equal(run.status, 0, `claude plugin test failed:\n${run.stdout}\n${run.stderr}`)
})
