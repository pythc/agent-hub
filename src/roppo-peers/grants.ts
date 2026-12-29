import { randomInt, randomUUID } from 'node:crypto'
import { publicIdentity, type PublicIdentity } from '../delegation/identity.ts'
import type { ChatConversation, ChatRun } from '../chat.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { assertActive, effective, type Binding, type PeerAuthority } from './authority.ts'
import { peerOffer, remoteState, requirePeer, type PeerCommand, type PeerGrant } from './contract.ts'
import { fingerprint, issueInvitation, type PeerPayload } from './protocol.ts'
import type { PeerReceipts } from './receipts.ts'
import { selected, session, shared, transcript, type SharedSessions } from './sessions.ts'

const kind = 'roppo-peer-grant'
interface Incoming extends SharedSessions, Binding {
  invitationDigest?: string
  caller?: PublicIdentity
  agent?: boolean
}

/** Incoming capabilities are granted by this host and re-evaluated here for every
 * command, every isolated model turn and every guarded file access. */
export class PeerGrants {
  constructor(private host: Runtime, private authority: PeerAuthority, private receipts: PeerReceipts) {}

  list(owner: string, binding?: string) {
    return this.host.store.list<Incoming>(kind).reverse().filter(r => r.owner === owner && !!r.grant?.id)
      .map(r => effective(r.grant, binding !== undefined && r.binding === binding))
  }

  private save(row: Incoming, event?: string) {
    const { id, state, controllerFingerprint, count, expiresAt, scopes } = row.grant
    return this.host.store.atomic(() => {
      this.host.store.put(kind, id, row)
      if (event) this.host.store.audit({
        event: 'roppo-peer-' + event, id, owner: row.owner, state, controllerFingerprint, count, expiresAt, scopes,
      })
      return row.grant
    })
  }

  private get(id: string, owner?: string) {
    const row = this.host.store.get<Incoming>(kind, id)
    // A pre-peer host may have replaced the record with an owner-only history tombstone.
    requirePeer(row?.grant?.id === id && (!owner || row.owner === owner), 'peer_unavailable')
    return row
  }

  invite(owner: string, command: Extract<PeerCommand, { action: 'invite' }>) {
    const { name, scopes, conversations, hours } = command
    requirePeer(this.host.config.work.network, 'peer_network_disabled')
    requirePeer(this.host.endpoint, 'peer_unavailable')
    const endpoint = new URL(this.host.endpoint)
    const now = Date.now()
    const selection = selected(this.host, owner, conversations, scopes.history)
    if (scopes.send) {
      requirePeer(this.host.chat.directApprovalMode(owner) === 'ask', 'peer_approval_required')
      requirePeer(conversations.some(id => this.host.store.get<ChatConversation>('chat-conversation', id)?.executionMode === 'direct'),
        'peer_scope')
    }
    const { binding, me } = this.authority.current(owner, true)
    const offer = peerOffer.parse({
      id: randomUUID(), name, expiresAt: now + hours * 3_600_000, connectBy: now + 600_000,
      scopes, count: selection.length, fingerprint: fingerprint(publicIdentity(me)), port: Number(endpoint.port),
    })
    const invitation = issueInvitation(me, offer, endpoint.hostname === '[::1]')
    const grant = this.save({
      owner, binding, selection, grant: { ...offer, conversations, state: 'invited' },
      invitationDigest: stableDigest(invitation),
    }, 'invite')
    return { grant, invitation }
  }

  decide(owner: string, command: Extract<PeerCommand, { action: 'decide' | 'revoke' }>) {
    const row = this.get(command.id, owner)
    const g = row.grant
    if (command.action === 'revoke') {
      // Owner-local revocation must remain possible even while the device
      // identity is missing or the grant belongs to a retired generation.
      row.invitationDigest = undefined
      row.grant = { ...g, state: 'revoked', verification: undefined }
      const grant = this.save(row, 'revoke')
      this.host.direct.reconcile()
      return grant
    }
    requirePeer(g.state === 'pending' && command.verification === g.verification, 'peer_not_ready')
    if (command.accept) {
      this.authority.validate(row)
      requirePeer(g.connectBy > Date.now(), 'peer_expired')
      if (g.scopes.send) requirePeer(this.host.chat.directApprovalMode(owner) === 'ask', 'peer_approval_required')
      for (const item of row.selection) {
        const { conversation } = session(this.host, row, item.id)
        if (!g.scopes.history) item.floor = conversation.sequence
      }
    }
    row.grant = { ...g, state: command.accept ? 'active' : 'denied', verification: undefined }
    return this.save(row, 'decide')
  }

  private claim(row: Incoming, who: PublicIdentity, request: Extract<PeerPayload, { invitation: string }>) {
    const g = effective(row.grant, true)
    requirePeer(g.state !== 'expired', 'peer_expired')
    requirePeer(g.state === 'invited' && !row.caller, 'peer_already_paired')
    requirePeer(row.invitationDigest === stableDigest(request.invitation), 'peer_unverified')
    requirePeer(!request.agent || g.scopes.agent, 'peer_scope')
    row.invitationDigest = undefined
    row.caller = who
    row.agent = request.agent
    row.grant = {
      ...g, state: 'pending', controller: request.controller, controllerFingerprint: fingerprint(who),
      verification: randomInt(1_000_000).toString().padStart(6, '0'), lastSeen: Date.now(),
    }
    this.save(row, 'claim')
    return remoteState.parse({ state: 'pending', verification: row.grant.verification, conversations: [], unavailable: 0 })
  }

  async dispatch(id: string, who: PublicIdentity, request: PeerPayload) {
    const row = this.get(id)
    const me = this.authority.validate(row)
    requirePeer(who.id !== me.id, 'peer_unverified')
    if ('invitation' in request) return this.claim(row, who, request)
    requirePeer(row.caller && stableDigest(row.caller) === stableDigest(who), 'peer_unverified')
    const { command, agent } = request
    const grant = effective(row.grant, true)
    requirePeer(!agent || grant.scopes.agent && row.agent, 'peer_scope')
    if (grant.state === 'active' && Date.now() - (grant.lastSeen ?? 0) >= 10_000) {
      row.grant.lastSeen = Date.now()
      this.save(row)
    }
    if (command.action === 'refresh') {
      const conversations = grant.state === 'active' ? shared(this.host, row) : []
      return remoteState.parse({
        state: grant.state, verification: grant.verification, conversations,
        unavailable: grant.state === 'active' ? grant.count - conversations.length : 0,
        approval: grant.state === 'active' ? this.host.chat.directApprovalMode(row.owner) : undefined,
      })
    }
    assertActive(grant)
    if (command.action === 'receipt')
      return this.receipts.lookup('received', row.owner, id, command.operationId, agent)
    if (command.action === 'view') return transcript(this.host, row, command.conversation, command.before)
    return this.receipts.apply(row, command, agent, publicIdentity(me))
  }

  admit(conversation: ChatConversation, origin: NonNullable<ChatRun['remotePeer']>) {
    const row = this.get(origin.id, conversation.owner)
    this.authority.validate(row)
    const grant = effective(row.grant, true)
    assertActive(grant)
    requirePeer(grant.scopes.send && !!row.caller && (!origin.agent || grant.scopes.agent && row.agent), 'peer_scope')
    const { summary } = session(this.host, row, conversation.id)
    requirePeer(summary.executionMode === 'direct', 'peer_scope')
    requirePeer(this.host.chat.directApprovalMode(conversation.owner) === 'ask', 'peer_approval_required')
    return row
  }
}
