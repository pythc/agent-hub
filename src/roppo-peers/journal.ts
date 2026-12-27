import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { PermissionAction } from '../chat-permissions.ts'
import type { PublicIdentity } from '../delegation/identity.ts'
import type { Store } from '../store.ts'
import { checkpointPeerLedger, peerCheckpointId, peerRefusalsId } from '../connector-records.ts'
import { stableDigest } from '../sources.ts'
import { peerPublicIdentity } from './protocol.ts'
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

function terminal(receipt: PeerReceipt) {
  if (receipt.state === 'rejected') return !!receipt.issue &&
    receipt.issue !== 'peer_receipt_unknown' && receipt.issue !== 'peer_not_sent' &&
    (receipt.action === 'stop' ? !!receipt.runId : receipt.runId === undefined)
  return !!receipt.runId && !receipt.issue && receipt.state === (receipt.action === 'send' ? 'accepted' : 'stopped')
}

// The regular reconciliation path needs the original args. Only a positively
// fenced tombstone can use the minimal binding. Never recreate args, a result
// body, a pending decision, or a runnable job in a deleted chat.
function settleErasedPermission(store: Store, row: Row) {
  if (!row.consent || row.direction !== 'sent' || row.dispatched !== true || !row.revision || !row.receipt?.agent) return
  if (!peerReceipt.safeParse(row.receipt).success || !terminal(row.receipt)) return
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

// A damaged or pre-dispatch-era record still owns its operation ID. A crashed
// handshake can be closed only when the complete local reservation survived.
const receiptRow = z.strictObject({
  owner:z.string().min(1), digest:z.string().regex(/^[a-f0-9]{64}$/), receipt:peerReceipt,
  direction:z.enum(['sent','received']),
})
const unsent = receiptRow.extend({direction:z.literal('sent'), dispatched:z.literal(false)})
const refused = receiptRow.extend({direction:z.literal('received'), responder:peerPublicIdentity})

function exactRequest(id: string, row: Row) {
  const { id: peerId, operationId, action, conversation, runId, agent } = row.receipt
  if (id !== key(row.direction, row.owner, peerId, operationId)) return false
  // The text of a send deliberately never enters the receipt.
  return action === 'send' ? runId === undefined : !!runId &&
    row.digest === stableDigest([{action, conversation, operationId, runId}, agent])
}

export function reservation(id: string, row: Row) {
  if (row?.dispatched !== false || !unsent.safeParse(row).success || !exactRequest(id,row)) return false
  const {state, issue} = row.receipt
  return state === 'unknown' ? !issue || issue === 'peer_receipt_unknown' : state === 'rejected' && !!issue
}

// Unsigned terminal receipts from the initial peer protocol had no portable
// proof. Retain the original restore policy only for that exact envelope.
export function legacyRefusal(id: string, row: Row) {
  return row?.receipt?.state === 'rejected' && !!row.receipt.issue &&
    receiptRow.safeParse(row).success && exactRequest(id,row)
}

// Check only the original public identity. The private key is neither needed
// nor present in a native database backup. Export checks it independently.
export function verifiableRefusal(id: string, row: Row) {
  const r = row?.receipt
  return row?.direction === 'received' && r?.state === 'rejected' && terminal(r) &&
    refused.safeParse(row).success && exactRequest(id,row)
}

export function samePendingStop(previous: unknown, row: Row) {
  return row.receipt.action === 'stop' && stableDigest(previous) ===
    stableDigest({...row, receipt:{...row.receipt, state:'unknown', issue:'peer_receipt_unknown'}})
}

function appendRefusal(previous: string | undefined, id: string, row: Row): string {
  return stableDigest([previous, id, row])
}

// Restore verifies that every refusal already covered by the checkpoint is
// still present. An earlier host can append new entries without a checkpoint.
export function existingRefusals(db: DatabaseSync, required?: string) {
  let root: string | undefined
  let matched = required === undefined
  const rows = db.prepare(`SELECT id,body FROM records WHERE kind=?
    AND json_extract(body,'$.direction')='received' AND json_extract(body,'$.receipt.state')='rejected'
    AND json_type(body,'$.responder')='object' ORDER BY rowid`).iterate(kind)
  for (const {id,body} of rows) {
    const row = JSON.parse(String(body)) as Row
    if (!verifiableRefusal(String(id),row)) continue
    root = appendRefusal(root, String(id), row)
    if (required === root) matched = true
  }
  return {root, matched}
}

// Commit both rows in the same transaction. Older offline restore tools guard
// tool receipts but do not know about peer operations. The two checkpoints
// are separate so only the refusal checkpoint may advance during a restore.
export function recordReceipt(store: Store, row: Row) {
  const {direction, owner, receipt} = row
  const id = key(direction, owner, receipt.id, receipt.operationId)
  if (verifiableRefusal(id, row)) {
    const prior = store.get<Row>(kind,id)
    if (prior !== undefined && !samePendingStop(prior,row)) {
      if (stableDigest(prior) === stableDigest(row)) return
      throw Error('Remote Chat refusal conflicts with a recorded operation')
    }
    const previous = store.get<{fingerprint:string}>('tool-receipt', peerRefusalsId)
    // A stop may finish after another refusal was appended. Its terminal state
    // replaces a pending record. Rebuild in publication order only if the
    // previous sequence was intact, never discarding a missing-record guard.
    const rebuild = !previous || (prior !== undefined && existingRefusals(store.db, previous.fingerprint).matched)
    store.put(kind,id,row)
    const next = rebuild ? existingRefusals(store.db).root : appendRefusal(previous.fingerprint,id,row)
    if (!next) throw Error('Remote Chat refusal was not retained')
    checkpointPeerLedger(store, next, peerRefusalsId)
    return
  }
  store.put(kind, id, row)
  if (direction === 'sent' ? !row.dispatched : receipt.state === 'rejected' && !row.responder) return
  const previous = store.get<{fingerprint:string}>('tool-receipt', peerCheckpointId)
  checkpointPeerLedger(store, stableDigest([previous?.fingerprint, id, receipt.state]))
}

export function saveReceipt(store: Store, row: Row) {
  const { direction, owner, receipt } = row
  const { id, operationId, action, agent, state, conversation, issue } = receipt
  recordReceipt(store, row)
  settleErasedPermission(store, row)
  store.audit({ event: 'roppo-peer-command', direction, owner, id, operationId, action, agent, state, conversation, issue })
  return receipt
}

// Hosts can upgrade from journals that predate either checkpoint. Do not
// overwrite a damaged guard, change an outcome or guess missing request data.
function protectExistingLedger(store: Store) {
  const current = store.get<{fingerprint:string}>('tool-receipt', peerRefusalsId)
  const {root, matched} = existingRefusals(store.db, current?.fingerprint)
  if (matched && root && root !== current?.fingerprint)
    checkpointPeerLedger(store, root, peerRefusalsId)

  if (store.get('tool-receipt', peerCheckpointId)) return
  let fingerprint: string | undefined
  for (const {id,body} of store.db.prepare('SELECT id,body FROM records WHERE kind=? ORDER BY id').iterate(kind)) {
    const row = JSON.parse(String(body)) as Row
    if (!reservation(String(id), row) && !legacyRefusal(String(id), row) && !verifiableRefusal(String(id), row))
      fingerprint = stableDigest([fingerprint, id, body])
  }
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
      if (row?.receipt && id === key('sent', row.owner, row.receipt.id, row.receipt.operationId))
        store.atomic(() => settleErasedPermission(store, row))
    }
  }
  const pending = store.db.prepare(`SELECT id,body FROM records WHERE kind=? AND json_extract(body,'$.direction')='sent'
    AND json_type(body,'$.dispatched')='false' AND json_extract(body,'$.receipt.state')='unknown'`).all(kind)
  if (!pending.length) return
  store.atomic(() => {
    for (const { id, body } of pending) {
      const row = JSON.parse(String(body)) as Row
      if (!reservation(String(id),row)) continue
      saveReceipt(store, { ...row, receipt: { ...row.receipt, state:'rejected', issue:'peer_not_sent' } })
    }
  })
}

/** Read only local acknowledgements. No live grant, I/O or resubmission is needed after restart. */
export function dispatchedReceipt(store: Store, owner: string, action: PermissionAction) {
  const {args} = action
  if (action.tool !== 'roppo_remote' || action.remoteDispatch !== 'started' || action.approved !== true ||
      action.automatic !== false || !action.actor?.conversationId || !args || typeof args !== 'object') return
  const { peerId, revision, ...command } = args
  const parsed = peerOperation.safeParse(command)
  if (!parsed.success || typeof peerId !== 'string' || typeof revision !== 'string') return
  const write = parsed.data
  if (write.action !== 'send' && write.action !== 'stop') return
  const row = store.get<Row>(kind, key('sent', owner, peerId, write.operationId))
  if (row?.dispatched !== true || row.direction !== 'sent' || row.owner !== owner || row.revision !== revision ||
      row.digest !== stableDigest([write, true])) return
  // A legacy journal may predate both consent fingerprints and call links.
  // Once either was recorded, a broken binding must not fall back to a legacy match.
  if (row.consent !== undefined || action.remoteExecutionCallId !== undefined || action.remoteRequestCallId !== undefined) {
    if (row.consent?.id !== action.id ||
        row.consent.fingerprint !== consentFor(action, owner, peerId, revision, write, row.digest).fingerprint) return
  }
  const receipt = peerReceipt.safeParse(row.receipt)
  // An unconfirmed send still needs its operation ID for local reconciliation.
  if (!receipt.success || (receipt.data.state !== 'unknown' && !terminal(receipt.data))) return
  if (receipt.data.operationId === write.operationId && receipt.data.agent &&
      receipt.data.id === peerId && receipt.data.conversation === write.conversation &&
      receipt.data.action === write.action && (write.action !== 'stop' || receipt.data.runId === write.runId))
    return receipt.data
}
