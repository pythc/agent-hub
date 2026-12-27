import { z } from 'zod'
import { publicIdentity, signature, verifies, type InstanceIdentity, type PublicIdentity } from '../delegation/identity.ts'
import { stableDigest } from '../sources.ts'
import { peerReceiptFields, PeerError, requirePeer } from './contract.ts'
import type { Row } from './journal.ts'

// Both local journals already hold the exact request digest. The operator
// transfers only the signed outcome, never the request, route or pairing data.
// Never take a key from the copied text or from a later pairing.
const purpose = 'roppo-peer/v1/offline-receipt'
const prefix = 'roppo-receipt-v1.'
const outcome = peerReceiptFields.pick({ operationId: true, state: true, runId: true, issue: true }).refine(
  r => r.state === 'rejected' ? !!r.issue : (r.state === 'accepted' || r.state === 'stopped') && !!r.runId && !r.issue,
)
const proof = z.strictObject({ outcome, signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) })

function claim(row: Row, issuer: PublicIdentity, result: z.infer<typeof outcome>) {
  const { id, action, conversation, agent } = row.receipt
  return { purpose, issuer, id, action, conversation, agent, digest: row.digest, result }
}

export function exportReceipt(row: Row, me: InstanceIdentity) {
  const issuer = publicIdentity(me)
  requirePeer(row.direction === 'received' && row.responder && stableDigest(row.responder) === stableDigest(issuer),
    'peer_unavailable')
  const { operationId, state, runId, issue } = row.receipt
  const result = outcome.safeParse({ operationId, state, runId, issue })
  requirePeer(result.success, 'peer_receipt_unknown')
  const data = { outcome: result.data, signature: signature(me, claim(row, issuer, result.data)) }
  const code = prefix + Buffer.from(JSON.stringify(data)).toString('base64url')
  requirePeer(code.length <= 4096, 'peer_unavailable')
  return { proof: code }
}

export function verifiedReceipt(row: Row, code: string) {
  requirePeer(row.direction === 'sent' && row.dispatched && row.responder && row.revision, 'peer_unavailable')
  let signed: z.infer<typeof proof>
  try {
    const encoded = code.slice(prefix.length)
    if (!code.startsWith(prefix) || code.length > 4096 || !/^[\w-]+$/.test(encoded)) throw Error()
    const bytes = Buffer.from(encoded, 'base64url')
    if (bytes.toString('base64url') !== encoded) throw Error()
    signed = proof.parse(JSON.parse(bytes.toString('utf8')))
    if (Buffer.from(signed.signature, 'base64').toString('base64') !== signed.signature) throw Error()
  } catch { throw new PeerError('peer_invalid', 400) }
  const result = signed.outcome
  requirePeer(result.operationId === row.receipt.operationId, 'peer_operation_conflict')
  requirePeer(verifies(row.responder, claim(row, row.responder, result), signed.signature), 'peer_unverified')
  const receipt = { ...row.receipt, state: result.state, issue: result.issue, runId: result.runId }
  // Import is idempotent even if the online reply arrived during the copy.
  requirePeer(row.receipt.state === 'unknown' || stableDigest(receipt) === stableDigest(row.receipt),
    'peer_operation_conflict')
  return { receipt, revision: row.revision }
}
