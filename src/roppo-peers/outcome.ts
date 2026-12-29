import type { PeerReceipt } from './contract.ts'

// Used for UI reservations as well as stored and incoming acknowledgements.
// A stop always targets a run. Only an accepted send creates a new run.
export function validPeerOutcome(row: PeerReceipt): boolean {
  const expectsRun = row.action === 'stop' || row.state === 'accepted'
  if (expectsRun ? typeof row.runId !== 'string' || !row.runId : row.runId !== undefined) return false
  if (row.state === 'unknown') return row.issue === undefined || row.issue === 'peer_receipt_unknown'
  if (row.state === 'rejected') return !!row.issue && row.issue !== 'peer_receipt_unknown'
  return row.issue === undefined && row.state === (row.action === 'send' ? 'accepted' : 'stopped')
}
