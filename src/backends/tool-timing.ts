import { AsyncLocalStorage } from 'node:async_hooks'
import type { EventInput } from '#roppo-harness'
import type { CallTiming } from '../chat-insight-contract.ts'

export interface ToolTiming extends CallTiming {
  callId: string
}

type TimingObserver = (timing: CallTiming) => void
const observers = new WeakMap<ToolTiming, TimingObserver>()
const active = new AsyncLocalStorage<{ row: ToolTiming; origin: number; host?: {parentId: string; name: string} }>()
const elapsed = (origin: number, at = performance.now()) => Math.round((at - origin) * 10) / 10

/** ToolDispatch preserves the submitting context. A code-mode child has its own ID. */
export function markHostToolStart(callId: string, parentId: string, name: string) {
  const current = active.getStore()
  if (current?.row.callId !== callId || current.row.hostStartAtMs !== undefined) return
  current.row.hostStartAtMs = elapsed(current.origin)
  current.host = {parentId, name}
}

/** Only the first activity actually started by this invocation can claim its timing.
 * Children, redelivery and unrelated attempts must not join by tool name or provider id. */
export function watchHostTiming(parentId: string, name: string, observer: TimingObserver) {
  const current = active.getStore()
  if (current?.host?.parentId !== parentId || current.host.name !== name ||
      current.row.returnedAtMs !== undefined) return
  current.host = undefined
  observers.set(current.row, observer)
}

function publish(row: ToolTiming) {
  const observer = observers.get(row)
  if (!observer) return
  observers.delete(row)
  const {callId: _, ...timing} = row
  // Never block a handoff on a diagnostic write or fail a successful action when storage closes.
  queueMicrotask(() => {
    try { observer(timing) } catch { /* Optional measurement unavailable. */ }
  })
}

/** One instance per activation. Never add timing fields to the wire, journal or replay inputs. */
export class ToolTimings {
  readonly rows: ToolTiming[] = []
  private readonly origin = performance.now()
  private readonly pending = new Map<string, ToolTiming>()

  queue(callId: string, arrived?: number, response?: number) {
    const row: ToolTiming = {
      callId,
      ...(arrived !== undefined && { arrivedAtMs: elapsed(this.origin, arrived) }),
      ...(response !== undefined && { responseAtMs: elapsed(this.origin, response) }),
      queuedAtMs: elapsed(this.origin),
    }
    this.pending.set(callId, row)
    this.rows.push(row)
  }

  observe({type, data}: EventInput) {
    // An interrupted or final batch might have no next inference.
    if (/^(turn|run)\.(completed|failed|cancelled)$/.test(type)) {
      for (const row of this.pending.values()) publish(row)
      this.pending.clear()
      return
    }
    const row = typeof data.callId === 'string' && this.pending.get(data.callId)
    if (!row) return
    if (type === 'tool.started') row.admittedAtMs = elapsed(this.origin)
    if (['tool.completed', 'tool.rejected', 'tool.failed', 'tool.unknown'].includes(type))
      row.receiptAtMs = elapsed(this.origin)
  }

  async invoke<T>(callId: string, run: () => Promise<T>): Promise<T> {
    const row = this.pending.get(callId)
    if (!row) return run()
    row.invokedAtMs = elapsed(this.origin)
    try {
      return await active.run({ row, origin: this.origin }, run)
    } finally {
      row.returnedAtMs = elapsed(this.origin)
    }
  }

  handoff(callId: string, native = false) {
    const row = this.pending.get(callId)
    if (!row) return
    row.handoffAtMs = elapsed(this.origin)
    if (native) publish(row)
  }

  // Only the API adapter can observe a new inference. A native SDK step can be just a handoff.
  nextInference() {
    const at = elapsed(this.origin)
    for (const row of this.pending.values()) {
      if (row.handoffAtMs !== undefined) row.nextInferenceAtMs = at
      publish(row)
    }
    this.pending.clear()
  }
}
