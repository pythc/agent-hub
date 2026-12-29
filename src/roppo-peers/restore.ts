import type { DatabaseSync } from 'node:sqlite'
import { peerCheckpoint, peerRefusalsId } from '../connector-records.ts'
import { stableDigest } from '../sources.ts'
import { existingRefusals, kind, legacyRefusal, reservation, samePendingStop, verifiableRefusal, type Row } from './journal.ts'

function checkpoint(db: DatabaseSync) {
  return db.prepare("SELECT body FROM records WHERE kind='tool-receipt' AND id=?").get(peerRefusalsId)?.body
}

function checkedRefusals(db: DatabaseSync) {
  const body = checkpoint(db)
  if (body === undefined) return
  const head = JSON.parse(String(body))
  if (typeof head?.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(head.fingerprint) ||
      JSON.stringify(peerCheckpoint(head.fingerprint, peerRefusalsId)) !== body ||
      !existingRefusals(db, head.fingerprint).matched)
    throw Error('Remote Chat refusal history is inconsistent; reconcile before restore')
  return String(body)
}

/** Called with the exclusive restore lock. Plan against read-only databases.
 * Apply only to the temporary copy, never the live database or verified backup. */
export function peerRestorePlan(live: DatabaseSync, old: DatabaseSync) {
  const retain: {id:string; body:string; prior?:string}[] = []
  const saved = old.prepare('SELECT body FROM records WHERE kind=? AND id=?')
  let unchanged = true
  for (const entry of live.prepare('SELECT id,body FROM records WHERE kind=? ORDER BY rowid').iterate(kind)) {
    const id = String(entry.id), body = String(entry.body)
    const prior = saved.get(kind,id)?.body
    if (prior === body) continue
    unchanged = false
    const row = JSON.parse(body) as Row
    if (legacyRefusal(id,row) || (reservation(id,row) && row.receipt.state === 'rejected')) {
      if (prior === undefined) continue
      const pending = JSON.parse(String(prior)) as Row
      if (reservation(id,pending) && pending.receipt.state === 'unknown' &&
          stableDigest({...pending,receipt:{...pending.receipt,state:'rejected',issue:row.receipt.issue}}) === stableDigest(row))
        continue
      throw Error('Remote Chat receipt conflicts with backup; reconcile before restore')
    }
    if (!verifiableRefusal(id,row))
      throw Error('Remote Chat receipts advanced after backup; reconcile before restore')
    // Only an exact pending stop can progress to refused. All previously
    // recorded fields, including its owner and responding identity, must match.
    if (prior !== undefined && !samePendingStop(JSON.parse(String(prior)), row))
      throw Error('Remote Chat receipt conflicts with backup; reconcile before restore')
    retain.push({id,body,prior:prior === undefined ? undefined : String(prior)})
  }
  // An older program may have explicitly erased a receipt. If the whole
  // ledger and its checkpoint are identical, retain that exact tombstone.
  // A settings-only restore must not reconstruct it or newly attest to it.
  if (unchanged && checkpoint(live) !== undefined && checkpoint(live) === checkpoint(old)) {
    const count = (db: DatabaseSync) => db.prepare('SELECT COUNT(*) AS n FROM records WHERE kind=?').get(kind)!.n
    if (count(live) === count(old)) return
  }
  checkedRefusals(live)
  checkedRefusals(old)
  return retain
}

export function restorePeerRefusals(staged: DatabaseSync, retain: ReturnType<typeof peerRestorePlan>) {
  if (!retain) return
  const before = checkedRefusals(staged)
  const write = staged.prepare(`INSERT INTO records VALUES(?,?,?) ON CONFLICT(kind,id)
    DO UPDATE SET body=excluded.body WHERE records.body=?`)
  for (const {id,body,prior} of retain) {
    if (write.run(kind,id,body,prior ?? null).changes !== 1) throw Error('Remote Chat receipt changed during restore')
  }
  const {root} = existingRefusals(staged)
  if (!root) return
  const after = JSON.stringify(peerCheckpoint(root, peerRefusalsId))
  if (before !== after && write.run('tool-receipt',peerRefusalsId,after,before ?? null).changes !== 1)
    throw Error('Remote Chat receipt checkpoint changed during restore')
}
