import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// All methods run inside the store's existing BEGIN IMMEDIATE transaction.
// One bounded copy of the last event. Never infer a tool result from an event.
const maxTailBytes = 64 * 1024
const checksum = (...parts: (string | number)[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const protectedKey = /^(?:tool|observed|join)\//
const protectedRows = "(key GLOB 'tool/*' OR key GLOB 'observed/*' OR key GLOB 'join/*')"

export function sealReceipt(db: DatabaseSync, id: string, key: string, encoded: string) {
  if (!protectedKey.test(key)) return
  db.prepare('INSERT OR REPLACE INTO receipt_checks(run_id,key,digest) VALUES(?,?,?)')
    .run(id, key, checksum(id, key, encoded))
}

export function publishTail(db: DatabaseSync, id: string, seq: number, task: string, type: string, data: string) {
  const body = JSON.stringify([task, type, data])
  db.prepare('INSERT OR REPLACE INTO run_tails(run_id,sequence,body,digest) VALUES(?,?,?,?)')
    .run(id, seq, Buffer.byteLength(body) <= maxTailBytes ? body : null, checksum(id, seq, body))
}

export function installRecoveryChecks(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_tails (
      run_id TEXT PRIMARY KEY REFERENCES runs(id), sequence INTEGER NOT NULL CHECK(sequence>0),
      body TEXT, digest TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS receipt_checks (
      run_id TEXT NOT NULL REFERENCES runs(id), key TEXT NOT NULL, digest TEXT NOT NULL,
      PRIMARY KEY(run_id,key)
    ) STRICT;
  `)
  // Legacy histories can only be attested from the point of upgrade onwards.
  for (const r of db.prepare(`SELECT run_id,key,value FROM checkpoints WHERE ` + protectedRows).iterate())
    sealReceipt(db, String(r.run_id), String(r.key), String(r.value))
  for (const r of db.prepare(`SELECT e.* FROM runs r JOIN events e ON e.run_id=r.id AND e.sequence=(
    SELECT MAX(sequence) FROM events WHERE run_id=r.id)`).iterate())
    publishTail(db, String(r.run_id), Number(r.sequence), String(r.task_id), String(r.type), String(r.data))
}

// External commands may arrive before a dead owner has been replaced.
// Do not advance the head over a torn or conflicting event.
export function nextSequence(db: DatabaseSync, id: string) {
  const head = db.prepare('SELECT sequence,digest FROM run_tails WHERE run_id=?').get(id)
  const last = db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY sequence DESC LIMIT 1').get(id)
  if (!head && !last) return 1
  if (!head || !last || head.sequence !== last.sequence ||
      checksum(id, Number(last.sequence), JSON.stringify([last.task_id, last.type, last.data])) !== head.digest)
    throw new Error('Recovery journal needs verification')
  return Number(last.sequence) + 1
}

export function checkRecovery(db: DatabaseSync, id: string) {
  const receipts = db.prepare(`SELECT key,value,digest FROM checkpoints LEFT JOIN receipt_checks
    USING(run_id,key) WHERE run_id=? AND ` + protectedRows)
  let count = 0
  for (const r of receipts.iterate(id)) {
    if (checksum(id, String(r.key), String(r.value)) !== r.digest) throw new Error('Recovery receipt mismatch')
    count++
  }
  if (db.prepare('SELECT count(*) AS n FROM receipt_checks WHERE run_id=?').get(id)!.n !== count)
    throw new Error('Missing recovery receipt')

  const head = db.prepare('SELECT * FROM run_tails WHERE run_id=?').get(id)
  if (!head) throw new Error('Missing recovery head')
  const seq = Number(head.sequence)
  const rows = db.prepare('SELECT COUNT(*) AS n,MAX(sequence) AS last FROM events WHERE run_id=?').get(id)!
  const last = Number(rows.last)
  if (last !== rows.n || (last !== seq && last !== seq - 1)) throw new Error('Recovery journal gap')
  if (head.body !== null && checksum(id, seq, String(head.body)) !== head.digest)
    throw new Error('Damaged recovery head')
  if (last === seq) {
    const e = db.prepare('SELECT task_id,type,data,json_valid(data) AS valid FROM events WHERE run_id=? AND sequence=?').get(id, seq)!
    if (e.valid) {
      if (checksum(id, seq, JSON.stringify([e.task_id, e.type, e.data])) !== head.digest)
        throw new Error('Conflicting recovery tail')
      return
    }
  }
  if (typeof head.body !== 'string') throw new Error('Recovery tail unavailable')
  const [task, type, data] = JSON.parse(head.body)
  db.prepare(`INSERT OR REPLACE INTO events(run_id,sequence,task_id,type,data) VALUES(?,?,?,?,?)`)
    .run(id, seq, task, type, data)
}
