import type { ChatRun } from '../chat.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { PeerError, requirePeer, type PeerReceipt, type PeerWrite } from './contract.ts'
import { submit, validateWrite, type SharedSessions } from './sessions.ts'
import { kind, key, saveReceipt, type Direction, type Row } from './journal.ts'

/** The same operation ID can only name the same command, grant and author.
 * Operator text stays out of the receipt and the general audit feed. */
export class PeerReceipts {
  constructor(private host: Runtime) {}

  list(direction: Direction, owner: string) {
    return this.host.store.db.prepare(
      "SELECT body FROM records WHERE kind=? AND json_extract(body,'$.owner')=? AND json_extract(body,'$.direction')=? " +
      'ORDER BY rowid DESC LIMIT 50',
    ).all(kind, owner, direction).map(row => (JSON.parse(String(row.body)) as Row).receipt)
  }

  private get(direction: Direction, owner: string, id: string, operationId: string) {
    return this.host.store.get<Row>(kind, key(direction, owner, id, operationId))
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
  begin(owner: string, id: string, command: PeerWrite, revision: string, fromRunId?: string) {
    this.host.store.atomic(() => {
      const row = this.get('sent', owner, id, command.operationId)
      const agent = fromRunId !== undefined
      requirePeer(row?.dispatched === false && row.receipt.state === 'unknown' && row.receipt.agent === agent &&
        row.digest === stableDigest([command, agent]), 'peer_operation_conflict')
      if (agent) requirePeer(this.host.permissions.startRemoteEffect(owner, id, revision, fromRunId, command), 'peer_scope')
      this.host.store.put(kind, key('sent', owner, id, command.operationId), { ...row, dispatched: true, revision })
    })
  }

  lookup(direction: Direction, owner: string, id: string, operationId: string, agent: boolean) {
    const row = this.get(direction, owner, id, operationId)
    requirePeer(row && (!agent || row.receipt.agent), 'peer_receipt_unknown')
    const r = row.receipt
    if (direction === 'received' && r.state === 'unknown' && r.action === 'stop' && r.runId) {
      const run = this.host.store.get<ChatRun>('chat-run', r.runId)
      if (run?.conversationId === r.conversation && run.cancelled) {
        row.receipt = { ...r, state: 'stopped', issue: undefined }
        return this.host.store.atomic(() => this.save(row))
      }
    }
    return r
  }

  acknowledge(owner: string, pending: PeerReceipt, receipt: PeerReceipt) {
    const row = this.get('sent', owner, pending.id, pending.operationId)
    requirePeer(row && receipt.id === pending.id && receipt.operationId === pending.operationId &&
      receipt.conversation === pending.conversation && receipt.agent === pending.agent && receipt.action === pending.action &&
      (receipt.action === 'send'
        ? receipt.state !== 'stopped' && (receipt.state !== 'accepted' || !!receipt.runId)
        : receipt.state !== 'accepted' && receipt.runId === pending.runId), 'peer_unverified')
    if (row.receipt.state !== 'unknown' || receipt.state === 'unknown') return row.receipt
    row.receipt = { ...receipt, at: row.receipt.at }
    return this.host.store.atomic(() => this.save(row))
  }

  async apply(link: SharedSessions, command: PeerWrite, agent: boolean): Promise<PeerReceipt> {
    const { owner, grant } = link
    const existing = this.existing('received', owner, grant.id, command, agent)
    if (existing) return existing
    const row = this.row('received', owner, grant.id, command, agent)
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
    // A stop may span a provider cancellation. Commit the intent before invoking it.
    // On disconnect or restart lookup() can inspect that exact run without repeating a stop.
    try {
      const { cancelled } = await this.host.chat.cancel(command.conversation, owner, command.runId)
      row.receipt = cancelled
        ? { ...pending, state: 'stopped', issue: undefined }
        : { ...pending, state: 'rejected', issue: 'peer_run_changed' }
      return store.atomic(() => this.save(row))
    } catch { return pending }
  }
}
