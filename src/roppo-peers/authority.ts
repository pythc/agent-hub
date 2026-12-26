import { randomUUID } from 'node:crypto'
import { publicIdentity, type InstanceIdentity } from '../delegation/identity.ts'
import type { PersonalAccount } from '../personal-account.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { PeerError, requirePeer, type PeerDevice, type PeerGrant } from './contract.ts'
import { peerIdentity } from './protocol.ts'

export interface Binding { owner: string; binding: string }
const epoch = 'roppo-peer-epoch'

export class PeerAuthority {
  private principal?: () => PersonalAccount['peerPrincipal']
  constructor(private host: Runtime) {}

  bind(principal: () => PersonalAccount['peerPrincipal']) { this.principal = principal }
  reset() { this.host.store.put('settings', epoch, randomUUID()) }
  account(owner?: string) {
    const who = this.principal?.()
    requirePeer(who && (!owner || who.id === owner), 'peer_account_required', 403)
    return who
  }

  /** The signed grant survives ordinary restarts, never password resets, logout-all,
   * device key replacement, a different account or a restored database snapshot. */
  current(owner?: string, create = false) {
    const who = this.account(owner)
    const me = peerIdentity(this.host.config.stateDir, create)
    const restore = this.host.store.db.prepare(
      "SELECT id FROM records WHERE kind='restore-commit' ORDER BY rowid DESC LIMIT 1",
    ).get()?.id
    const binding = stableDigest([who, publicIdentity(me), this.host.store.get('settings', epoch), restore])
    return { owner: who.id, binding, me }
  }

  existing(owner: string) {
    try { return this.current(owner).binding } catch { return undefined }
  }

  validate(link: Binding): InstanceIdentity {
    requirePeer(this.host.config.work.network, 'peer_network_disabled')
    const { binding, me } = this.current(link.owner)
    requirePeer(link.binding === binding, 'peer_unavailable')
    return me
  }
}

export function effective<T extends PeerDevice | PeerGrant>(row: T, valid: boolean): T {
  if (row.state === 'revoked' || row.state === 'denied' || row.state === 'expired') return row
  if (!valid) return { ...row, state: 'unavailable', verification: undefined }
  // The controller may have been offline while the target approved the claim.
  // Only the target can declare a pending claim expired at connectBy.
  const expires = row.state === 'active' || 'route' in row ? row.expiresAt : row.connectBy
  return expires > Date.now() ? row : { ...row, state: 'expired', verification: undefined }
}
export function assertActive(row: PeerDevice | PeerGrant) {
  switch (row.state) {
    case 'active': return
    case 'denied': throw new PeerError('peer_denied')
    case 'revoked': throw new PeerError('peer_revoked')
    case 'expired': throw new PeerError('peer_expired')
    case 'unavailable': throw new PeerError('peer_unavailable')
    default: throw new PeerError('peer_not_ready')
  }
}
