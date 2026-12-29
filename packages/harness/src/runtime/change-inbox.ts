import { createHash } from 'node:crypto'
import { z } from 'zod'

const token = z.string().regex(/^[A-Za-z0-9._-]{1,96}$/)
const ids = z.array(token).min(1).max(64).refine(values => new Set(values).size === values.length)
const watch = z.strictObject({ source: token, cursor: token, ids })
const event = z.strictObject({ id: token, kind: token, affected: ids, replaced: token, replacement: token })
const page = z.strictObject({
  source: token, cursor: token, reset: z.boolean(), more: z.boolean(),
  events: z.array(event).max(50),
})
export type ChangeEvent = z.infer<typeof event>
export type ChangeWatch = z.infer<typeof watch>
export type ChangePage = z.infer<typeof page>

/** A single immutable watch, scoped to one recipient and connection by the host. */
export interface ChangeInbox extends ChangeWatch {
  pending: ChangeEvent[]
  seen: { id: string; digest: string }[]
  revoked: boolean
  resetCursor?: string
  lastReset?: string
}

export function createChangeInbox(input: unknown): ChangeInbox {
  const result = watch.safeParse(input)
  if (!result.success) throw new Error('Invalid change watch')
  return { ...result.data, pending: [], seen: [], revoked: false }
}

function digest({ id, kind, affected, replaced, replacement }: ChangeEvent) {
  const fields = [id, kind, affected.toSorted(), replaced, replacement]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

/**
 * Re-read the inbox inside a host transaction. Commit the entire returned value
 * together, so a cursor cannot advance without its undelivered notifications.
 */
export function appendChanges(state: ChangeInbox, expectedCursor: string, input: unknown): ChangeInbox {
  if (state.revoked || state.cursor !== expectedCursor) return state
  const result = page.safeParse(input)
  if (!result.success) throw new Error('Invalid change page')
  const { source, cursor, reset, more, events } = result.data
  if (source !== state.source) throw new Error('Change source mismatch')
  if (more && cursor === expectedCursor) throw new Error('Change cursor did not advance')

  const scope = new Set(state.ids)
  const known = new Map(state.seen.map(item => [item.id, item.digest]))
  // Reset starts an authoritative snapshot. Keep acknowledged receipts, but
  // replace unconfirmed entries from the obsolete stream with the new pages.
  const rebuild = reset && !(cursor === expectedCursor && cursor === state.lastReset)
  const pending = rebuild ? [] : state.pending.slice()
  for (const item of pending) known.set(item.id, digest(item))
  for (const item of events) {
    if (item.affected.some(id => !scope.has(id))) throw new Error('Change outside watch scope')
    const previous = known.get(item.id)
    const hash = digest(item)
    if (previous && previous !== hash) throw new Error('Conflicting change event ID')
    if (previous) continue
    if (cursor === expectedCursor && !rebuild) throw new Error('Change cursor did not advance')
    if (pending.length >= 128) throw new Error('Change inbox full. Deliver pending events before retrying.')
    known.set(item.id, hash)
    pending.push(item)
  }
  if (cursor === expectedCursor && !rebuild) return state
  return { ...state, pending, cursor, ...(rebuild && { resetCursor: cursor, lastReset: cursor }) }
}

/** Taking a batch is a read. It remains available after a restart until acknowledged. */
export function takeChanges(state: ChangeInbox, limit = 10): ChangeEvent[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('Invalid change batch size')
  return state.revoked ? [] : structuredClone(state.pending.slice(0, limit))
}

/** Acknowledge only the notices the host delivered. This makes no claim about their use. */
export function ackChanges(state: ChangeInbox, batch: readonly ChangeEvent[], resetCursor?: string): ChangeInbox {
  if (state.revoked) return state
  if (batch.length > 50) throw new Error('Invalid change batch size')
  const sent = new Map(batch.map(item => [item.id, digest(item)]))
  const seen = state.seen.slice()
  const pending = state.pending.filter(item => {
    const hash = sent.get(item.id)
    if (!hash || hash !== digest(item)) return true
    seen.push({ id: item.id, digest: hash })
    return false
  })
  const clear = resetCursor !== undefined && resetCursor === state.resetCursor
  if (pending.length === state.pending.length && !clear) return state
  const next = { ...state, pending, seen: seen.slice(-256) }
  if (clear) delete next.resetCursor
  return next
}

export function revokeChangeInbox(state: ChangeInbox): ChangeInbox {
  if (state.revoked) return state
  return { source: state.source, cursor: state.cursor, ids: [], pending: [], seen: [], revoked: true }
}
