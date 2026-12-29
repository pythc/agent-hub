import { storedPeerReceipt } from './stored-receipt.ts'
import { ChatError } from '../chat-errors.ts'
import type { InstanceIdentity, PublicIdentity } from '../delegation/identity.ts'
import { exportReceipt, verifiedReceipt } from './offline.ts'
import type { ChatRun } from '../chat.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { peerReceipt, PeerError, requirePeer, type PeerCommand, type PeerReceipt, type PeerReceiptPage, type PeerWrite } from './contract.ts'
import { submit, validateWrite, type SharedSessions } from './sessions.ts'
import { kind, key, recordReceipt, saveReceipt, type Direction, type Row } from './journal.ts'

/** The same operation ID can only name the same command, grant and author.
 * Operator text stays out of the receipt and the general audit feed. */
export class PeerReceipts {
  constructor(private host: Runtime) {}

  list(direction: Direction, owner: string) {
    const filter = "FROM records WHERE kind=? AND json_extract(body,'$.owner')=? AND json_extract(body,'$.direction')=? "
    const { db } = this.host.store
    const recent = db.prepare('SELECT rowid,id,body ' + filter + 'ORDER BY rowid DESC LIMIT 50').all(kind, owner, direction)
    // An unrelated, newer command must not hide a possibly unconfirmed write.
    const older = direction === 'sent' && recent.length === 50
      ? db.prepare('SELECT rowid,id,body ' + filter +
        "AND rowid<? AND json_extract(body,'$.receipt.state')='unknown' ORDER BY rowid DESC")
        .all(kind, owner, direction, recent.at(-1)!.rowid!)
      : []
    const receipts: PeerReceipt[] = []
    let incomplete = 0
    for (const row of recent.concat(older)) {
      const receipt = storedPeerReceipt(String(row.id), JSON.parse(String(row.body)))
      if (receipt) receipts.push(receipt)
      else incomplete++
    }
    return { receipts, incomplete }
  }

  history(owner: string, input: Extract<PeerCommand, {action:'receipt_history'}>): PeerReceiptPage {
    const { direction, before, id, operationId } = input
    const rows = this.host.store.db.prepare(`SELECT rowid,id,body
      FROM records WHERE kind=? AND rowid<? AND json_extract(body,'$.owner')=?
        AND json_extract(body,'$.direction')=?
        AND (? IS NULL OR json_extract(body,'$.receipt.id')=?)
        AND (? IS NULL OR json_extract(body,'$.receipt.operationId')=?)
      ORDER BY rowid DESC`).iterate(kind, before ?? Number.MAX_SAFE_INTEGER,
        owner, direction, id ?? null, id ?? null, operationId ?? null, operationId ?? null)
    // Count only intact records toward a page. Advance past omitted rows so a
    // damaged record cannot strand older results or show up twice.
    const receipts: PeerReceipt[] = []
    let incomplete = 0
    let cursor: number | undefined
    for (const row of rows) {
      const receipt = storedPeerReceipt(String(row.id), JSON.parse(String(row.body)))
      if (receipt && receipts.length === 30)
        return { receipts, next: cursor, ...(incomplete && {incomplete}) }
      cursor = Number(row.rowid)
      if (receipt) receipts.push(receipt)
      else incomplete++
    }
    return { receipts, ...(incomplete && {incomplete}) }
  }

  export(owner: string, id: string, operationId: string, me: InstanceIdentity) {
    const row = this.get('received', owner, id, operationId)
    requirePeer(row, 'peer_receipt_unknown')
    const result = exportReceipt(row, me)
    this.host.store.audit({ event:'roppo-peer-receipt-export', owner, id, operationId, state:row.receipt.state })
    return result
  }

  import(owner: string, id: string, operationId: string, proof: string) {
    return this.host.store.atomic(() => {
      const row = this.get('sent', owner, id, operationId)
      requirePeer(row, 'peer_receipt_unknown')
      const { receipt, revision } = verifiedReceipt(row, proof)
      const saved = this.acknowledge(owner, row.receipt, receipt)
      this.host.permissions.confirmRemoteEffect(owner, revision, saved)
      if (row.receipt.state === 'unknown')
        this.host.store.audit({ event:'roppo-peer-receipt-import', owner, id, operationId, state:saved.state })
      return saved
    })
  }

  private get(direction: Direction, owner: string, id: string, operationId: string) {
    const recordId = key(direction, owner, id, operationId)
    const row = this.host.store.get<Row>(kind, recordId)
    // A tombstoned row still owns its operation ID. Treating it as absent
    // could dispatch the same write again after a history reset on an older host.
    requirePeer(row === undefined || (storedPeerReceipt(recordId, row) && row.owner === owner && row.direction === direction &&
      row.receipt?.id === id && row.receipt.operationId === operationId), 'peer_receipt_unknown')
    return row
  }

  private save(row: Row) {
    return saveReceipt(this.host.store, row)
  }

  private row(direction: Direction, owner: string, id: string, command: PeerWrite, agent: boolean): Row {
    return {
      owner, direction, digest: stableDigest([command, agent]),
      receipt: {
        id, operationId: command.operationId, action: command.action, conversation: command.conversation,
        ...(command.action === 'stop' && { runId: command.runId }), agent, at: Date.now(), state: 'unknown',
        issue: 'peer_receipt_unknown',
      },
    }
  }

  existing(direction: Direction, owner: string, id: string, command: PeerWrite, agent: boolean) {
    const prior = this.get(direction, owner, id, command.operationId)
    if (!prior) return
    requirePeer(prior.digest === stableDigest([command, agent]), 'peer_operation_conflict')
    return prior.receipt
  }

  reserve(owner: string, id: string, command: PeerWrite, agent: boolean) {
    return this.host.store.atomic(() => {
      requirePeer(!this.existing('sent', owner, id, command, agent), 'peer_operation_conflict')
      return this.save({ ...this.row('sent', owner, id, command, agent), dispatched: false })
    })
  }

  /** One transaction binds the reservation and, for an assistant, its exact human approval. */
  begin(owner: string, id: string, command: PeerWrite, revision: string, fromRunId?: string,
    responder?: PublicIdentity) {
    this.host.store.atomic(() => {
      const row = this.get('sent', owner, id, command.operationId)
      const agent = fromRunId !== undefined
      requirePeer(row?.dispatched === false && row.receipt.state === 'unknown' && row.receipt.agent === agent &&
        row.digest === stableDigest([command, agent]), 'peer_operation_conflict')
      const consent = agent && this.host.permissions.startRemoteEffect(owner, id, revision, fromRunId, command)
      if (agent) requirePeer(consent, 'peer_scope')
      recordReceipt(this.host.store, { ...row, dispatched: true, revision, responder, ...(consent && { consent }) })
    })
  }

  lookup(direction: Direction, owner: string, id: string, operationId: string, agent: boolean) {
    const row = this.get(direction, owner, id, operationId)
    requirePeer(row && (!agent || row.receipt.agent), 'peer_receipt_unknown')
    return row.receipt
  }

  acknowledge(owner: string, pending: PeerReceipt, receipt: PeerReceipt) {
    const row = this.get('sent', owner, pending.id, pending.operationId)
    requirePeer(row && peerReceipt.safeParse(receipt).success && receipt.id === pending.id && receipt.operationId === pending.operationId &&
      [row.receipt, receipt].every(value => value.conversation === pending.conversation &&
        value.agent === pending.agent && value.action === pending.action &&
        (value.action !== 'stop' || value.runId === pending.runId)) &&
      (row.dispatched === false ? receipt.state === 'rejected' : receipt.issue !== 'peer_not_sent'),
      'peer_unverified')
    if (row.receipt.state !== 'unknown' || receipt.state === 'unknown') return row.receipt
    row.receipt = { ...receipt, at: row.receipt.at }
    return this.host.store.atomic(() => this.save(row))
  }

  async apply(link: SharedSessions, command: PeerWrite, agent: boolean, responder: PublicIdentity): Promise<PeerReceipt> {
    const { owner, grant } = link
    const existing = this.existing('received', owner, grant.id, command, agent)
    if (existing) return existing
    const row = { ...this.row('received', owner, grant.id, command, agent), responder }
    const { store } = this.host
    const pending = store.atomic(() => {
      try {
        validateWrite(this.host, link, command)
        if (command.action === 'send') {
          // Chat admission, its job, the compatibility fence, and this receipt commit together.
          const runId = submit(this.host, link, command, agent)
          row.receipt = { ...row.receipt, state: 'accepted', runId, issue: undefined }
        }
      } catch (error) {
        if (!(error instanceof PeerError)) throw error
        row.receipt = { ...row.receipt, state: 'rejected', issue: error.code }
      }
      return this.save(row)
    })
    if (command.action !== 'stop' || pending.state !== 'unknown') return pending
    // A stop may span a provider cancellation. The durable intent above
    // prevents repeats, and the terminal receipt commits with this exact stop.
    let issue: PeerReceipt['issue'] = 'peer_run_changed'
    try {
      const { cancelled } = await this.host.chat.cancel(command.conversation, owner, command.runId, () => {
        this.save({ ...row, receipt: { ...pending, state: 'stopped', issue: undefined } })
      })
      if (cancelled) return this.lookup('received', owner, grant.id, command.operationId, agent)
    } catch (error) {
      // Only explicit preflight failures before any cancellation are refusals.
      // Stopping an interjection may already have affected its parent.
      if (!(error instanceof ChatError)) return pending
      const run = store.get<ChatRun>('chat-run', command.runId)
      if (run?.cancelRequested || run?.cancelled || run?.interjection?.state === 'stop') return pending
      if (error.code === 'merge_in_progress') issue = 'peer_busy'
      else if (error.code === 'conversation_missing' || error.code === 'conversation_reset') issue = 'peer_conversation_unavailable'
      else if (error.code !== 'run_missing') return pending
    }
    return store.atomic(() => this.save({ ...row, receipt: { ...pending, state: 'rejected', issue } }))
  }
}
