import { randomUUID } from 'node:crypto'
import { publicIdentity, type InstanceIdentity } from '../delegation/identity.ts'
import type { PersonalAccount } from '../personal-account.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { PeerError, requirePeer, type PeerDevice, type PeerGrant } from './contract.ts'
import { peerIdentity } from './protocol.ts'

export interface Binding { owner: string; binding: string }
const epoch = 'roppo-peer-epoch'
interface Epoch { generation: string; revision: string; device?: string }

export class PeerAuthority {
  private personal?: PersonalAccount
  private state?: Epoch
  private dirty = false
  constructor(private host: Runtime) {}

  private revision() {
    try { return this.personal?.fileRevision } catch { return undefined }
  }

  bind(account: PersonalAccount) {
    this.personal = account
    const previous = this.host.store.get<Epoch>('settings', epoch)
    // An account write outside this host can be a logout-all, including a
    // rollback to an older release followed by a fresh sign-in. Never revive
    // that release's old pairing. No settings are created on unpaired hosts.
    this.state = undefined
    this.dirty = false
    if (!previous || !account.configured) return
    const revision = this.revision()
    if (!revision) return
    if (previous.generation && previous.revision === revision) this.state = previous
    else this.record({ generation: randomUUID(), revision, device: previous.device })
    // Observe a replacement even on an otherwise idle startup. A temporarily
    // unreadable file cannot prove a change. Every use checks it again.
    try { this.identity(false) } catch { /* offline until a valid key is available */ }
  }
  saved(logoutAll: boolean) {
    const previous = this.state
    if (!previous) return
    this.state = undefined
    const revision = this.revision()
    requirePeer(revision, 'peer_account_required', 403)
    this.record({ generation: logoutAll ? randomUUID() : previous.generation, revision, device: previous.device })
    requirePeer(!this.dirty, 'peer_unavailable')
  }
  private record(next: Epoch) {
    this.state = next
    this.dirty = true
    // A guarded chat write can be the first observer. Its rejection rolls back
    // the surrounding transaction. Keep authority disabled until after it ends.
    if (this.host.store.db.isTransaction) queueMicrotask(() => this.flush())
    else this.flush()
  }
  flush() {
    const { store } = this.host
    if (!this.dirty || !this.state || !store.db.isOpen || store.db.isTransaction) return
    try {
      store.put('settings', epoch, this.state)
      this.dirty = false
    } catch { /* stay disabled and retry the new generation on the next observation */ }
  }
  private identity(create: boolean) {
    const previous = this.state
    // An identity observation can retire old access even when the account file
    // is offline. Only account saves can advance its revision during this run.
    const revision = create ? this.revision() : previous?.revision
    if (create) requirePeer(revision && (!previous || previous.revision === revision), 'peer_account_required', 403)
    const me = peerIdentity(this.host.config.stateDir, create)
    if (previous || create) {
      const device = stableDigest(publicIdentity(me))
      if (previous?.device === device) this.flush()
      else {
        // Older epochs already included this identity in each grant's binding.
        // Pin it in place once. Every observed change thereafter retires the
        // generation, including when an old file is put back.
        const generation = previous && previous.device === undefined ? previous.generation : randomUUID()
        requirePeer(revision, 'peer_account_required', 403)
        this.record({ generation, revision, device })
      }
    }
    return me
  }
  account(owner?: string) {
    const who = this.personal?.peerPrincipal
    requirePeer(who && (!owner || who.id === owner), 'peer_account_required', 403)
    return who
  }

  /** The signed grant survives ordinary restarts, never password resets, logout-all,
   * device key replacement, a different account or a restored database snapshot. */
  current(owner?: string, create = false) {
    const who = this.account(owner)
    const me = this.identity(create)
    requirePeer(this.state && !this.dirty, 'peer_unavailable')
    const restore = this.host.store.db.prepare(
      "SELECT id FROM records WHERE kind='restore-commit' ORDER BY rowid DESC LIMIT 1",
    ).get()?.id
    const binding = stableDigest([who, publicIdentity(me), this.state.generation, restore])
    return { owner: who.id, binding, me }
  }

  /** A backup may predate the first pairing even when a refusal was retained.
   * The journal checks the original responder and owner independently of grants. */
  receiptIdentity(owner: string) {
    this.account(owner)
    return this.identity(false)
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
