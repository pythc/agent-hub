import { hostname } from 'node:os'
import type { ChatConversation, ChatRun } from '../chat.ts'
import type { PersonalAccount } from '../personal-account.ts'
import type { Runtime } from '../runtime.ts'
import { REMOTE_CHAT_DB_SCHEMA } from '../store.ts'
import { PeerAuthority } from './authority.ts'
import {
  peerCommand, peerLabel, peerOperation, requirePeer, type PeerAgentCommand, type PeerInventory,
  type PeerReceipt, type PeerSnapshot, type PeerTranscript,
} from './contract.ts'
import { PeerController, type Operator } from './controller.ts'
import { PeerGrants } from './grants.ts'
import { PeerProtocol, readInvitation } from './protocol.ts'
import { PeerReceipts } from './receipts.ts'
import { shareable, transcript } from './sessions.ts'

export { PeerError } from './contract.ts'

export class RoppoPeers {
  readonly receipts: PeerReceipts
  private authority: PeerAuthority
  private incoming: PeerGrants
  private outgoing: PeerController
  private protocol = new PeerProtocol()

  constructor(private host: Runtime) {
    this.receipts = new PeerReceipts(host)
    this.authority = new PeerAuthority(host)
    this.incoming = new PeerGrants(host, this.authority, this.receipts)
    this.outgoing = new PeerController(host, this.authority, this.receipts)
  }

  bindAccount(account: PersonalAccount) { this.authority.bind(account) }
  accountSaved(logoutAll: boolean) {
    // The account file is already committed. A separate failure saving the
    // peer revision invalidates remote access, not the user's local login.
    try { this.authority.saved(logoutAll) }
    catch { this.accountChanged() }
  }

  close() {
    this.outgoing.close()
    this.protocol = new PeerProtocol()
    this.authority.flush()
  }

  accountChanged() {
    this.close()
    this.host.direct.reconcile()
  }

  inventory(owner: string): PeerInventory {
    this.authority.account(owner)
    const binding = this.authority.existing(owner)
    const name = peerLabel.safeParse(hostname().split('.')[0]?.slice(0, 60))
    const devices = this.host.devices.inventory(owner).devices.map(({ id, label, enabled, checkOnly }) =>
      ({ id, label, enabled, checkOnly }))
    const sent = this.receipts.list('sent', owner)
    const received = this.receipts.list('received', owner)
    const incompleteReceipts = sent.incomplete + received.incomplete
    return {
      offlineReceipts: true,
      name: name.success ? name.data : 'Roppo', network: this.host.config.work.network, devices,
      upgradeOnSend: Number(this.host.store.db.prepare('PRAGMA user_version').get()?.user_version) < REMOTE_CHAT_DB_SCHEMA,
      approval: this.host.chat.directApprovalMode(owner), conversations: shareable(this.host, owner),
      grants: this.incoming.list(owner, binding), peers: this.outgoing.list(owner, binding),
      receipts: sent.receipts, received: received.receipts, ...(incompleteReceipts && {incompleteReceipts}),
    }
  }

  async command(owner: string, raw: unknown, operator: Operator) {
    operator.current()
    this.authority.account(owner)
    const parsed = peerCommand.safeParse(raw)
    requirePeer(parsed.success, 'peer_invalid', 400)
    const input = parsed.data
    switch (input.action) {
      case 'invite': return this.incoming.invite(owner, input)
      case 'preview': return readInvitation(input.invitation).offer
      case 'pair': return this.outgoing.pair(owner, input, operator)
      case 'decide':
      case 'revoke': return this.incoming.decide(owner, input)
      case 'forget': return this.outgoing.forget(owner, input.id)
      case 'receipt_history': return this.receipts.history(owner, input)
      case 'export_receipt': return this.receipts.export(owner, input.id, input.operationId, this.authority.receiptIdentity(owner))
      case 'import_receipt': return this.receipts.import(owner, input.id, input.operationId, input.proof)
      default: {
        const { id, ...request } = input
        return this.outgoing.request(owner, id, request, operator)
      }
    }
  }

  receive(socket: object, raw: unknown) {
    const { me } = this.authority.current()
    return this.protocol.receive(socket, me, raw, (id, caller, request) => this.incoming.dispatch(id, caller, request))
  }

  admit(conversation: ChatConversation, origin: NonNullable<ChatRun['remotePeer']>) {
    const { grant } = this.incoming.admit(conversation, origin)
    return { expiresAt: grant.expiresAt, workspace: grant.scopes.workspace === true }
  }

  /** Never supply this turn with a wider local session, memory or delivery context. */
  history(conversation: ChatConversation, run: ChatRun) {
    requirePeer(run.remotePeer, 'peer_scope')
    const grant = this.incoming.admit(conversation, run.remotePeer)
    return transcript(this.host, grant, conversation.id).messages.filter(m => m.runId !== run.id)
      .map(({ role, text }) => ({ role, text }))
  }

  agentTargets(owner: string) { return this.outgoing.targets(owner) }
  async agentRequest(
    owner: string, id: string, revision: string, fromRunId: string, command: PeerAgentCommand, signal: AbortSignal,
  ): Promise<PeerSnapshot | PeerTranscript | PeerReceipt> {
    signal.throwIfAborted()
    const parsed = peerOperation.safeParse(command)
    requirePeer(parsed.success, 'peer_invalid')
    const operator = { signal, current: () => signal.throwIfAborted() }
    const result = await this.outgoing.request(owner, id, parsed.data, operator, { revision, fromRunId })
    signal.throwIfAborted()
    return result
  }
}
