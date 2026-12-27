import { randomUUID } from 'node:crypto'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { assertActive, effective, type Binding, type PeerAuthority } from './authority.ts'
import {
  peerReceipt, peerTranscript, PeerError, remoteState, requirePeer,
  type PeerAgentCommand, type PeerCommand, type PeerDevice, type PeerIssue, type PeerReceipt, type PeerSnapshot,
} from './contract.ts'
import { readInvitation, type PeerPayload } from './protocol.ts'
import type { PeerReceipts } from './receipts.ts'
import { controllerRun } from './sessions.ts'
import { exchange, peerRoute, type PeerConnection } from './transport.ts'

const kind = 'roppo-peer-link'
type Outgoing = PeerConnection & Binding & { device: PeerDevice; generation: string }
type Agent = { revision: string; fromRunId: string }
export type Operator = { signal: AbortSignal; current: () => void }
const key = (owner: string, id: string) => stableDigest([owner, id])
const issue = (error: unknown): PeerIssue => error instanceof PeerError ? error.code : 'peer_offline'
const ended = (code: PeerIssue) => {
  switch (code) {
    case 'peer_revoked': return 'revoked'
    case 'peer_expired': return 'expired'
    case 'peer_denied': return 'denied'
    case 'peer_unavailable': return 'unavailable'
    default: return undefined
  }
}

export class PeerController {
  private readonly active = new Map<AbortController, string>()

  constructor(private host: Runtime, private authority: PeerAuthority, private receipts: PeerReceipts) {}

  close() {
    for (const controller of this.active.keys()) controller.abort()
  }

  private links(owner: string) {
    return this.host.store.list<Outgoing>(kind).reverse().filter(row => row.owner === owner && !!row.device?.id)
  }
  private get(owner: string, id: string) {
    const row = this.host.store.get<Outgoing>(kind, key(owner, id))
    return row?.device?.id === id && row.owner === owner ? row : undefined
  }
  private live(row: Outgoing) {
    const value = this.get(row.owner, row.device.id)
    requirePeer(value?.generation === row.generation, 'peer_unavailable')
    return value
  }

  private put(row: Outgoing, event?: string) {
    const { owner, device } = row
    this.host.store.atomic(() => {
      this.host.store.put(kind, key(owner, device.id), row)
      if (event) this.host.store.audit({
        event: 'roppo-peer-' + event, owner, id: device.id, state: device.state, fingerprint: device.fingerprint,
      })
    })
    return device
  }

  private routeIssue(row: Outgoing) {
    try {
      const route = peerRoute(this.host, row.owner, row.route)
      if (route.revision !== row.revision) return 'peer_route_changed'
    } catch (error) { return issue(error) }
  }

  list(owner: string, binding?: string) {
    return this.links(owner).map(row => {
      const device = effective(row.device, binding !== undefined && row.binding === binding)
      return { ...device, issue: this.routeIssue(row) ?? device.issue }
    })
  }

  targets(owner: string) {
    if (!this.host.config.work.network) return []
    const binding = this.authority.existing(owner)
    return this.links(owner).flatMap(row => {
      const device = effective(row.device, binding !== undefined && row.binding === binding)
      const { id, name, fingerprint, scopes, expiresAt } = device
      return device.state === 'active' && device.agent && scopes.agent && !this.routeIssue(row)
        ? [{ id, name, fingerprint, scopes, expiresAt, revision: row.generation }] : []
    })
  }

  forget(owner: string, id: string) {
    const value = key(owner, id)
    for (const [controller, current] of this.active) if (current === value) controller.abort()
    this.host.store.atomic(() => {
      this.host.store.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, value)
      this.host.store.audit({ event: 'roppo-peer-forget', owner, id })
    })
    return { ok: true }
  }

  /** Pin the route before opening it. Recheck the local caller and the saved
   * grant after the handshake, immediately before writing any private payload. */
  private async send(row: Outgoing, request: PeerPayload, operator: Operator, beforeDispatch: () => void) {
    const controller = new AbortController()
    this.active.set(controller, key(row.owner, row.device.id))
    const signal = AbortSignal.any([controller.signal, operator.signal])
    try {
      const me = this.authority.validate(row)
      return await exchange(this.host, row, me, request, signal, () => {
        operator.current()
        this.authority.validate(row)
        beforeDispatch()
      })
    } finally {
      this.active.delete(controller)
    }
  }

  async pair(owner: string, input: Extract<PeerCommand, { action: 'pair' }>, operator: Operator) {
    const { invitation, controller, agent, route } = input
    const target = readInvitation(invitation)
    const { offer } = target
    requirePeer(!agent || offer.scopes.agent, 'peer_scope')
    requirePeer(!this.get(owner, offer.id), 'peer_already_paired')
    const { revision } = peerRoute(this.host, owner, route)
    const { binding, me } = this.authority.current(owner, true)
    requirePeer(me.id !== target.target.id, 'peer_unverified')
    const row: Outgoing = {
      owner, binding, revision, route, target, generation: randomUUID(),
      device: { ...offer, controller, route, agent, state: 'pending' },
    }
    let dispatched = false
    try {
      const reply = await this.send(row, { invitation, controller, agent }, operator, () => {
        requirePeer(!this.get(owner, offer.id), 'peer_already_paired')
        requirePeer(offer.connectBy > Date.now(), 'peer_expired')
        // If the claim response is lost, refresh can recover the pending verification.
        this.put(row, 'pair')
        dispatched = true
      })
      if (reply.error) {
        this.live(row)
        this.forget(owner, offer.id)
        dispatched = false
        throw new PeerError(reply.error)
      }
      const parsed = remoteState.safeParse(reply.data)
      requirePeer(parsed.success && parsed.data.state === 'pending' && parsed.data.verification, 'peer_unverified')
      return this.snapshot(row, parsed.data).peer
    } catch (error) {
      if (dispatched) this.recordIssue(row, issue(error))
      throw new PeerError(issue(error))
    }
  }

  private recordIssue(row: Outgoing, code: PeerIssue, signed = false) {
    const fresh = this.get(row.owner, row.device.id)
    if (fresh?.generation !== row.generation) return
    const state = signed ? ended(code) : undefined
    if (!state && !['peer_offline', 'peer_unverified', 'peer_network_disabled', 'peer_route_changed', 'peer_device_unavailable'].includes(code)) return
    if (fresh.device.issue === code && (!state || state === fresh.device.state)) return
    fresh.device = { ...fresh.device, issue: code, ...(state && { state, verification: undefined }) }
    this.put(fresh, state ? 'end' : undefined)
  }

  private snapshot(row: Outgoing, raw: unknown): PeerSnapshot {
    this.authority.validate(row)
    const parsed = remoteState.safeParse(raw)
    requirePeer(parsed.success, 'peer_unverified')
    const { state, conversations, unavailable, verification, approval } = parsed.data
    const fresh = this.live(row)
    const device = effective(fresh.device, true)
    if (device.state !== 'active' && device.state !== 'pending')
      return { peer: device, conversations: [], unavailable: 0 }
    // Concurrent refresh replies cannot un-approve a link or revive a revoked one.
    requirePeer(state !== 'pending' || device.state === 'pending' && !!verification, 'peer_not_ready')
    requirePeer(conversations.length + unavailable <= device.count, 'peer_unverified')
    fresh.device = {
      ...device, state, verification: state === 'pending' ? verification : undefined,
      issue: undefined, lastSeen: Date.now(),
    }
    const peer = this.put(fresh, state === device.state ? undefined : 'status')
    return state === 'active'
      ? { peer, conversations, unavailable, approval }
      : { peer, conversations: [], unavailable: 0 }
  }

  private seen(row: Outgoing) {
    this.authority.validate(row)
    const fresh = this.live(row)
    const device = effective(fresh.device, true)
    assertActive(device)
    if (!device.issue && Date.now() - (device.lastSeen ?? 0) < 10_000) return
    fresh.device = { ...device, lastSeen: Date.now(), issue: undefined }
    this.put(fresh)
  }

  async request(owner: string, id: string, command: PeerAgentCommand, operator: Operator, agent?: Agent) {
    const row = this.get(owner, id)
    requirePeer(row, 'peer_unavailable')
    const validate = () => {
      const device = effective(this.live(row).device, true)
      if (agent) {
        requirePeer(device.agent && device.scopes.agent && agent.revision === row.generation, 'peer_scope')
        controllerRun(this.host, owner, agent.fromRunId)
      }
      if (command.action !== 'refresh' || agent) assertActive(device)
      return device
    }
    const device = validate()
    if (device.state !== 'active' && device.state !== 'pending')
      return { peer: device, conversations: [], unavailable: 0 }
    const binding = this.authority.existing(owner)
    requirePeer(binding && binding === row.binding, 'peer_unavailable')
    let pending: PeerReceipt | undefined
    if (command.action === 'send' || command.action === 'stop') {
      requirePeer(device.scopes[command.action], 'peer_scope')
      const prior = this.receipts.existing('sent', owner, id, command, !!agent)
      if (prior) return prior
      pending = this.receipts.reserve(owner, id, command, !!agent)
    }
    if (command.action === 'receipt') {
      pending = this.receipts.lookup('sent', owner, id, command.operationId, !!agent)
      if (pending.state !== 'unknown') {
        this.host.permissions.confirmRemoteEffect(owner, row.generation, pending)
        return pending
      }
    }
    let dispatched = false
    let refused = false
    try {
      const reply = await this.send(row, { command, agent: !!agent }, operator, () => {
        validate()
        if (command.action === 'send' || command.action === 'stop')
          this.receipts.begin(owner, id, command, row.generation, agent?.fromRunId, row.target.target)
        dispatched = true
      })
      if (reply.error) {
        refused = true
        throw new PeerError(reply.error)
      }
      if (command.action === 'refresh') return this.snapshot(row, reply.data)
      if (command.action === 'view') {
        const parsed = peerTranscript.safeParse(reply.data)
        requirePeer(parsed.success && parsed.data.conversation.id === command.conversation, 'peer_unverified')
        this.seen(row)
        return parsed.data
      }
      const parsed = peerReceipt.safeParse(reply.data)
      requirePeer(parsed.success && pending, 'peer_unverified')
      const receipt = this.receipts.acknowledge(owner, pending, parsed.data)
      // Reconcile the saved operation before rechecking whether the caller
      // still has permission to read it. An expiring grant can block that read.
      if (command.action === 'receipt') this.host.permissions.confirmRemoteEffect(owner, row.generation, receipt)
      // The signed outcome belongs to the original operation. Expiry, removal or
      // failure to update presence cannot undo it or reauthorize this link.
      try { this.seen(row) } catch { /* Presence is best effort for receipts. */ }
      return receipt
    } catch (error) {
      const code = issue(error)
      this.recordIssue(row, code, refused)
      if (command.action === 'refresh' && refused && ended(code))
        return { peer: this.live(row).device, conversations: [], unavailable: 0 }
      if (!pending || command.action === 'receipt') throw new PeerError(code)
      // A local receipt check may have completed while this stream was open.
      if (dispatched && (!refused || code === 'peer_receipt_unknown' || code === 'peer_not_sent'))
        return this.receipts.lookup('sent', owner, id, pending.operationId, !!agent)
      return this.receipts.acknowledge(owner, pending, { ...pending, state: 'rejected', issue: code })
    }
  }
}
