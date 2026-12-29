import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRunBoundary } from './run-boundary.mjs'

function clock(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 })
  t.mock.method(performance, 'now', () => Date.now())
  return t.mock.timers
}

test('denies all new starts immediately, waits once for every started effect', async t => {
  const time = clock(t)
  const run = createRunBoundary({ wallMs: 100, graceMs: 50 })
  let starts = 0
  const call = () => ++starts
  assert.equal(run.request(call), 1)
  const a = Promise.withResolvers(), b = Promise.withResolvers()
  const first = run.tool(() => a.promise)
  const second = run.tool(() => b.promise)
  const receipts = []
  const stopped = run.stop()
  stopped.then(value => receipts.push(value))
  assert.equal(stopped, run.done)
  assert.equal(run.closed, true)
  assert.throws(() => run.request(call), /closed/)
  await assert.rejects(run.tool(call), /closed/)
  assert.equal(starts, 1)
  time.tick(18)
  a.resolve(15)
  assert.equal(await first, 15)
  assert.equal(receipts.length, 0)
  assert.equal(run.stop(), stopped)
  time.tick(10)
  b.resolve('ok')
  assert.equal(await second, 'ok')
  const info = await stopped
  assert.deepEqual(info, { reason: 'settled', pendingAtStop: 2, unfinished: 0, waitMs: 28 })
  time.tick(300)
  assert.deepEqual(receipts, [info])
  assert.throws(() => run.request(call), /closed/)
})

test('counts admission before a synchronous reentrant close and preserves tool errors', async t => {
  clock(t)
  const run = createRunBoundary({ wallMs: 100, graceMs: 50 })
  const failure = new Error('tool failed')
  assert.equal(await run.tool(() => 'value'), 'value')
  await assert.rejects(run.tool(() => { throw failure }), error => error === failure)
  const started = run.tool(() => {
    run.stop()
    return Promise.reject(failure)
  })
  await assert.rejects(started, error => error === failure)
  assert.deepEqual(await run.done, { reason: 'settled', pendingAtStop: 1, unfinished: 0, waitMs: 0 })
})

test('a reservation obtained earlier cannot send a delayed request after stopping', async t => {
  clock(t)
  const run = createRunBoundary({ wallMs: 100, graceMs: 20 })
  const delayed = Promise.resolve().then(() => run.request(() => 7))
  const reply = Promise.withResolvers()
  const pending = run.request(() => reply.promise)
  assert.deepEqual(await run.stop(), { reason: 'settled', pendingAtStop: 0, unfinished: 0, waitMs: 0 })
  await assert.rejects(delayed, /closed/)
  reply.resolve(42)
  assert.equal(await pending, 42)
})

for (const [limit, graceMs, reason, waited] of [
  [100, 0, 'grace', 0], [100, 25, 'grace', 25], [40, 60, 'deadline', 30], [40, 30, 'deadline', 30]
]) {
  test('stalled tool, wall '+limit+' grace '+graceMs, async t => {
    const time = clock(t)
    const run = createRunBoundary({ wallMs: limit, graceMs })
    const slow = Promise.withResolvers()
    const task = run.tool(() => slow.promise)
    time.tick(10)
    const done = run.stop()
    time.tick(Math.floor(waited / 2))
    assert.equal(run.stop(), done)
    time.tick(Math.ceil(waited / 2))
    const info = await done
    assert.deepEqual(info, { reason, pendingAtStop: 1, unfinished: 1, waitMs: waited })
    slow.resolve(1)
    assert.equal(await task, 1)
    assert.equal(await run.stop(), info)
  })
}

test('hard deadline is enforced even if the timer has not run yet', async t => {
  const time = clock(t)
  const run = createRunBoundary({ wallMs: 40, graceMs: 50 })
  time.setTime(140)
  assert.throws(() => run.request(() => {}), /closed/)
  await assert.rejects(run.tool(() => {}), /closed/)
  assert.equal((await run.done).reason, 'deadline')
})

test('a late completion cannot win against a delayed timer', async t => {
  const time = clock(t)
  const run = createRunBoundary({ wallMs: 40, graceMs: 25 })
  const slow = Promise.withResolvers()
  const task = run.tool(() => slow.promise)
  run.stop()
  time.setTime(130)
  slow.resolve()
  await task
  assert.deepEqual(await run.done, { reason: 'grace', pendingAtStop: 1, unfinished: 1, waitMs: 30 })
})

test('an already cancelled or expiring run cannot admit work', async t => {
  const time = clock(t)
  const signal = AbortSignal.abort()
  const cancelled = createRunBoundary({ wallMs: 10, signal })
  assert.equal((await cancelled.done).reason, 'cancelled')
  assert.throws(() => cancelled.request(() => 1), /closed/)
  const timer = createRunBoundary({ wallMs: 30 })
  time.tick(30)
  assert.equal((await timer.done).reason, 'deadline')
  assert.equal(timer.closed, true)
})

test('external cancellation cuts short a drain and never grants further work', async t => {
  const time = clock(t)
  const cancel = new AbortController()
  const run = createRunBoundary({ wallMs: 100, graceMs: 50, signal: cancel.signal })
  const slow = Promise.withResolvers()
  const task = run.tool(() => slow.promise)
  const done = run.stop()
  time.tick(15)
  cancel.abort()
  assert.deepEqual(await done, { reason: 'cancelled', pendingAtStop: 1, unfinished: 1, waitMs: 15 })
  assert.throws(() => run.request(() => {}), /closed/)
  slow.resolve()
  await task
})

test('requires finite non-negative time limits in the timer range', () => {
  for (const bad of [undefined, '100', 0, -1, 1.01, NaN, Infinity, 2 ** 31]) {
    assert.throws(() => createRunBoundary({ wallMs: bad }), RangeError)
  }
  for (const bad of [-1, 1.01, NaN, Infinity, 2 ** 31]) {
    assert.throws(() => createRunBoundary({ wallMs: 10, graceMs: bad }), RangeError)
  }
})

test('an issued subprocess can publish after the next request is denied', { timeout: 12_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'run-boundary-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'receipt')
  const run = createRunBoundary({ wallMs: 10_000, graceMs: 6_000 })
  let child
  const task = run.tool(() => {
    child = spawn(process.execPath, ['-e',
      "process.stdin.once('data', () => require('node:fs').writeFileSync('receipt', 'ready'))"
    ], { cwd: dir, stdio: ['pipe', 'ignore', 'inherit'] })
    return once(child, 'close')
  })
  t.after(() => { if (child.exitCode == null) child.kill() })
  const done = run.stop()
  assert.equal(existsSync(target), false)
  assert.throws(() => run.request(() => {}), /closed/)
  child.stdin.end('publish')
  assert.deepEqual(await task, [0, null])
  assert.equal((await done).reason, 'settled')
  assert.equal(readFileSync(target, 'utf8'), 'ready')
})

test('a cancelled run cannot be reopened even by an earlier abort handler', async t => {
  clock(t)
  const controller = new AbortController()
  const { signal } = controller
  let admitted
  signal.addEventListener('abort', event => {
    event.stopImmediatePropagation()
    admitted = !run.closed
  })
  const run = createRunBoundary({ wallMs: 100, signal })
  controller.abort()
  assert.equal(admitted, false)
  assert.equal((await run.done).reason, 'cancelled')
})

test('a close at the hard cutoff always records the deadline', async t => {
  const time = clock(t)
  const run = createRunBoundary({ wallMs: 5, graceMs: 100 })
  time.setTime(105)
  assert.equal((await run.stop()).reason, 'deadline')
})

test('a host can select the immediate policy by omitting grace', async t => {
  clock(t)
  const run = createRunBoundary({ wallMs: 25 })
  const slow = Promise.withResolvers()
  const task = run.tool(() => slow.promise)
  assert.deepEqual(await run.stop(), { reason: 'grace', pendingAtStop: 1, unfinished: 1, waitMs: 0 })
  slow.resolve()
  await task
})
