import { peerReceipt } from './contract.ts'
import { key, type Row } from './journal.ts'

// A damaged record still owns its ID. Never turn it into a new operation,
// return its unvalidated data to the UI, or count it as a settled effect.
export function storedPeerReceipt(recordId: string, row: Partial<Row> | null | undefined) {
  if (!row || !row.owner || typeof row.owner !== 'string' ||
      (row.direction !== 'sent' && row.direction !== 'received') ||
      typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)) return
  const parsed = peerReceipt.safeParse(row.receipt)
  if (!parsed.success) return
  const receipt = parsed.data
  if (key(row.direction, row.owner, receipt.id, receipt.operationId) !== recordId) return
  if (row.dispatched !== undefined && (row.direction !== 'sent' || typeof row.dispatched !== 'boolean')) return
  if (row.dispatched === false && receipt.state !== 'unknown' && receipt.state !== 'rejected') return
  if (receipt.issue === 'peer_not_sent' && row.dispatched !== false) return
  return receipt
}
