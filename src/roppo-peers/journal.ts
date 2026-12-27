import type { PublicIdentity } from '../delegation/identity.ts'
import type { Store } from '../store.ts'
import { checkpointPeerLedger, peerCheckpointId } from '../connector-records.ts'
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
  /** Only the original public identity can attest to a lost receipt after removal. */
  responder?: PublicIdentity
}
export const kind = 'roppo-peer-receipt'
export const key = (direction: Direction, owner: string, id: string, operationId: string) =>
  stableDigest([direction, owner, id, operationId])

// Called inside the transaction that can make an effect externally visible.
// Older offline restore binaries compare tool receipts, but do not recognize
// peer receipts and do not check whether a live database is too new for them.
export function recordReceipt(store: Store, row: Row) {
  const { direction, owner, receipt } = row
  const record = key(direction, owner, receipt.id, receipt.operationId)
  store.put(kind, record, row)
  if (direction === 'sent' ? !row.dispatched : receipt.state === 'rejected') return
  const previous = store.get<{ fingerprint:string }>('tool-receipt', peerCheckpointId)
  checkpointPeerLedger(store, stableDigest([previous?.fingerprint, record, receipt.state]))
}

export function saveReceipt(store: Store, row: Row) {
  const { direction, owner, receipt } = row
  const { id, operationId, action, agent, state, conversation, issue } = receipt
  recordReceipt(store, row)
  store.audit({ event: 'roppo-peer-command', direction, owner, id, operationId, action, agent, state, conversation, issue })
  return receipt
}

// A host can be upgraded with receipts written before the offline-restore
// guard existed. Do not rewrite the operations or guess their missing results.
// Only a known unstarted reservation or explicit refusal can be skipped.
function protectExistingLedger(store: Store) {
  if (store.get('tool-receipt', peerCheckpointId)) return
  const rows = store.db.prepare(`SELECT id,body FROM records WHERE kind=?
    AND json_type(body,'$.dispatched') IS NOT 'false'
    AND json_extract(body,'$.receipt.state') IS NOT 'rejected' ORDER BY id`).iterate(kind)
  let fingerprint: string | undefined
  for (const {id, body} of rows) fingerprint = stableDigest([fingerprint, id, body])
  if (fingerprint) checkpointPeerLedger(store, fingerprint)
}

// A crashed controller cannot finish a handshake in the next process. The dispatch
// marker is committed before the payload leaves. Never assume this of older rows.
export function recoverPeerLedger(store: Store) {
  protectExistingLedger(store)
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
