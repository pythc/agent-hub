import { AsyncLocalStorage } from 'node:async_hooks'
import type { EventInput } from '#roppo-harness'

/** Monotonic offsets in milliseconds from activation start. Missing phases were not observed. */
export interface ToolTiming {
  callId: string
  arrivedAtMs?: number
  responseAtMs?: number
  queuedAtMs: number
  admittedAtMs?: number
  invokedAtMs?: number
  hostStartAtMs?: number
  returnedAtMs?: number
  receiptAtMs?: number
  handoffAtMs?: number
  nextInferenceAtMs?: number
}

const active = new AsyncLocalStorage<{ row: ToolTiming; origin: number }>()
const elapsed = (origin: number, at = performance.now()) => Math.round((at - origin) * 10) / 10

/** ToolDispatch preserves the submitting context. A code-mode child has its own ID. */
export function markHostToolStart(callId: string) {
  const current = active.getStore()
  if (current?.row.callId === callId) current.row.hostStartAtMs ??= elapsed(current.origin)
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

  handoff(callId: string) {
    const row = this.pending.get(callId)
    if (row) row.handoffAtMs = elapsed(this.origin)
  }

  // Only the API adapter can observe a new inference. A native SDK step can be just a handoff.
  nextInference() {
    const at = elapsed(this.origin)
    for (const row of this.pending.values()) if (row.handoffAtMs !== undefined) row.nextInferenceAtMs = at
    this.pending.clear()
  }
}
