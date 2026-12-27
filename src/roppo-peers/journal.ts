import type { PermissionAction } from '../chat-permissions.ts'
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
  consent?: { id: string; fingerprint: string }
}
export const kind = 'roppo-peer-receipt'
export const key = (direction: Direction, owner: string, id: string, operationId: string) =>
  stableDigest([direction, owner, id, operationId])

// The approval ID intentionally excludes retry IDs. Bind it to this specific
// operation and payload within the original dispatch transaction. This survives
// erasure without retaining the input, approval text, or conversation metadata.
export function consentFor(action: PermissionAction, owner: string, id: string, revision: string,
  command: Pick<PeerReceipt, 'operationId' | 'action' | 'conversation' | 'runId'>, digest: string) {
  return { id: action.id, fingerprint: stableDigest([action.id, action.createdAt, action.actor.conversationId,
    action.actor.triggerId, owner, id, revision, command.operationId, command.conversation, command.action,
    command.action === 'stop' ? command.runId : undefined, digest]) }
}

// The regular reconciliation path needs the original args. Only a positively
// fenced tombstone can use the minimal binding. Never recreate args, a result
// body, a pending decision, or a runnable job in a deleted chat.
function settleErasedPermission(store: Store, row: Row) {
  if (!row.consent || row.direction !== 'sent' || !row.dispatched || !row.revision || !row.receipt.agent) return
  if (!peerReceipt.safeParse(row.receipt).success || (row.receipt.state === 'rejected' ? !row.receipt.issue
    : !row.receipt.runId || row.receipt.state !== (row.receipt.action === 'send' ? 'accepted' : 'stopped'))) return
  const fence = store.historyFence.current()
  if (!fence.planIds.length) return
  const action = store.get<PermissionAction>('chat-permission', row.consent.id)
  if (!action?.actor || action.id !== row.consent.id || action.tool !== 'roppo_remote' || action.args ||
      !['uncertain','executing'].includes(action.phase)) return
  if (!fence.records.get('chat-permission')?.has(action.id) && !fence.roots.has(action.actor.conversationId) &&
      !fence.roots.has(action.actor.triggerId)) return
  const expected = consentFor(action, row.owner, row.receipt.id, row.revision, row.receipt, row.digest)
  if (row.consent.fingerprint !== expected.fingerprint) return
  store.put('chat-permission', action.id, { ...action, phase:'complete' })
  store.audit({type:'permission.reconciled', id:action.id, tool:action.tool, deleted:true})
}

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
  settleErasedPermission(store, row)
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
  // A reply can be committed just before a reset, before the runner records
  // its outcome. Reconcile only if an erased remote approval is still open.
  if (store.historyFence.current().planIds.length) {
    const rows = store.db.prepare(`SELECT r.id,r.body FROM records r JOIN records a
      ON a.kind='chat-permission' AND a.id=json_extract(r.body,'$.consent.id')
      WHERE r.kind=? AND json_extract(a.body,'$.tool')='roppo_remote'
        AND json_extract(a.body,'$.phase') IN ('executing','uncertain') AND json_type(a.body,'$.args') IS NULL`).all(kind)
    for (const {id,body} of rows) {
      const row = JSON.parse(String(body)) as Row
      if (row.receipt && id === key('sent', row.owner, row.receipt.id, row.receipt.operationId))
        store.atomic(() => settleErasedPermission(store, row))
    }
  }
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
export function dispatchedReceipt(store: Store, owner: string, args: Record<string, unknown>, action?: PermissionAction) {
  if (!args) return
  const { peerId, revision, ...command } = args
  const parsed = peerOperation.safeParse(command)
  if (!parsed.success || typeof peerId !== 'string' || typeof revision !== 'string') return
  const write = parsed.data
  if (write.action !== 'send' && write.action !== 'stop') return
  const row = store.get<Row>(kind, key('sent', owner, peerId, write.operationId))
  if (!row?.dispatched || row.direction !== 'sent' || row.owner !== owner || row.revision !== revision ||
      row.digest !== stableDigest([write, true])) return
  if (action && (row.consent?.id !== action.id ||
      row.consent.fingerprint !== consentFor(action, owner, peerId, revision, write, row.digest).fingerprint)) return
  const receipt = peerReceipt.safeParse(row.receipt)
  if (receipt.success && receipt.data.operationId === write.operationId && receipt.data.agent &&
      receipt.data.id === peerId && receipt.data.conversation === write.conversation &&
      receipt.data.action === write.action && (write.action !== 'stop' || receipt.data.runId === write.runId))
    return receipt.data
}
