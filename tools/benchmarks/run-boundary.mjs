import { addAbortListener } from 'node:events'

/**
 * Single-event-loop gate for benchmark hosts. Call request/tool at the
 * last synchronous dispatch point, after any reservation or permission checks.
 * The host owns snapshots, command timeouts, cancellation and usage receipts.
 */
export function createRunBoundary({ wallMs, graceMs = 0, signal }) {
  for (const [name, value, min] of [['wallMs', wallMs, 1], ['graceMs', graceMs, 0]]) {
    if (!Number.isInteger(value) || value < min || value > 2 ** 31 - 1) {
      throw new RangeError(name + ' is outside the timer range')
    }
  }
  const deadline = performance.now() + wallMs
  const { promise: done, resolve } = Promise.withResolvers()
  let pending = 0, pendingAtStop = 0, stoppedAt, timer, sealed = false
  let cutoff = deadline, listener

  function seal(reason, now) {
    if (sealed) return
    sealed = true
    clearTimeout(timer)
    listener?.[Symbol.dispose]()
    resolve(Object.freeze({
      reason,
      pendingAtStop: stoppedAt === undefined ? pending : pendingAtStop,
      unfinished: pending,
      waitMs: stoppedAt === undefined ? 0 : Math.round(now - stoppedAt)
    }))
  }

  function cancel() {
    check(performance.now())
  }

  // Also check time at dispatch and settlement. A delayed event loop must
  // never admit extra work or mark a late completion as timely.
  function check(now) {
    if (sealed) return
    if (now >= cutoff) seal(cutoff === deadline ? 'deadline' : 'grace', now)
    else if (signal?.aborted) seal('cancelled', now)
  }

  function alarm() {
    const now = performance.now()
    check(now)
    if (!sealed) timer = setTimeout(alarm, Math.ceil(cutoff - now))
  }

  function closed() {
    check(performance.now())
    return sealed || stoppedAt !== undefined
  }

  function admit() {
    if (closed()) throw new Error('Run admission closed')
  }

  function stop() {
    const now = performance.now()
    check(now)
    if (sealed || stoppedAt !== undefined) return done
    stoppedAt = now
    pendingAtStop = pending
    if (!pending) seal('settled', stoppedAt)
    else {
      cutoff = Math.min(deadline, stoppedAt + graceMs)
      clearTimeout(timer)
      alarm()
    }
    return done
  }

  if (signal?.aborted) cancel()
  else {
    if (signal) listener = addAbortListener(signal, cancel)
    alarm()
  }

  return Object.freeze({
    get closed() { return closed() },
    done,
    stop,
    request(start) {
      admit()
      return start()
    },
    async tool(start) {
      admit()
      pending++
      try {
        return await start()
      } finally {
        const now = performance.now()
        check(now)
        pending--
        if (!pending && stoppedAt !== undefined) seal('settled', now)
      }
    }
  })
}
