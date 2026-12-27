import type { Store } from '../store.ts'
import { stableDigest } from '../sources.ts'
import { peerOperation, peerReceipt, type PeerReceipt } from './contract.ts'

export type Direction = 'sent' | 'received'
export type Row = {
  owner: string
  direction: Direction
  digest: string
  receipt: PeerReceipt
  /** Only new outgoing rows distinguish a reserved operation from a possible write. */
  dispatched?: boolean
  revision?: string
}
export const kind = 'roppo-peer-receipt'
export const key = (direction: Direction, owner: string, id: string, operationId: string) =>
  stableDigest([direction, owner, id, operationId])

export function saveReceipt(store: Store, row: Row) {
  const { direction, owner, receipt } = row
  const { id, operationId, action, agent, state, conversation, issue } = receipt
  store.put(kind, key(direction, owner, id, operationId), row)
  store.audit({ event: 'roppo-peer-command', direction, owner, id, operationId, action, agent, state, conversation, issue })
  return receipt
}

// A crashed controller cannot finish a handshake in the next process. The dispatch
// marker is committed before the payload leaves. Never assume this of older rows.
export function closeUnsentReservations(store: Store) {
  const pending = store.db.prepare(`SELECT body FROM records WHERE kind=? AND json_extract(body,'$.direction')='sent'
    AND json_type(body,'$.dispatched')='false' AND json_extract(body,'$.receipt.state')='unknown'`).all(kind)
  if (!pending.length) return
  store.atomic(() => {
    for (const { body } of pending) {
      const row = JSON.parse(String(body)) as Row
      saveReceipt(store, { ...row, receipt: { ...row.receipt, state:'rejected', issue:'peer_not_sent' } })
    }
  })
}

/** Read only local acknowledgements. No live grant, I/O or resubmission is needed after restart. */
export function dispatchedReceipt(store: Store, owner: string, args: Record<string, unknown>) {
  const { peerId, revision, ...command } = args
  const parsed = peerOperation.safeParse(command)
  if (!parsed.success || typeof peerId !== 'string' || typeof revision !== 'string') return
  const write = parsed.data
  if (write.action !== 'send' && write.action !== 'stop') return
  const row = store.get<Row>(kind, key('sent', owner, peerId, write.operationId))
  if (!row?.dispatched || row.direction !== 'sent' || row.owner !== owner || row.revision !== revision ||
      row.digest !== stableDigest([write, true])) return
  const receipt = peerReceipt.safeParse(row.receipt)
  if (receipt.success && receipt.data.operationId === write.operationId && receipt.data.agent &&
      receipt.data.id === peerId && receipt.data.conversation === write.conversation &&
      receipt.data.action === write.action && (write.action !== 'stop' || receipt.data.runId === write.runId))
    return receipt.data
}
