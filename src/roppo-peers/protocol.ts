import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  packet, packetSchema, publicIdentity, publicIdentitySchema, readIdentity, signature,
  validatePacket, verifies, type InstanceIdentity, type Packet, type PublicIdentity,
} from '../delegation/identity.ts'
import { stableDigest } from '../sources.ts'
import { peerIssue, peerLabel, peerOffer, peerOperation, PeerError, requirePeer, type PeerOffer } from './contract.ts'

export const peerPath = '/roppo-peer/v1'
const hello = 'roppo-peer/v1/hello'
const execute = 'roppo-peer/v1/request'
const invitePrefix = 'roppo-peer-v1.'
const key = publicIdentitySchema.extend({ id: z.string().uuid() }).refine(value => {
  try {
    const k = createPublicKey(value.publicKey)
    return k.asymmetricKeyType === 'ed25519' && k.export({ type: 'spki', format: 'pem' }) === value.publicKey
  } catch { return false }
})
export { key as peerPublicIdentity }
const descriptor = z.strictObject({
  offer: peerOffer, target: key, ipv6: z.boolean(), code: z.string().regex(/^[a-f0-9]{64}$/),
})
const ticket = z.strictObject({ descriptor, signature: z.string().max(200) })
const challenge = z.strictObject({ id: z.string().uuid(), caller: key })
const payload = z.strictObject({
  nonce: z.string().uuid(),
  request: z.union([
    z.strictObject({ invitation: z.string().max(4096), controller: peerLabel, agent: z.boolean() }),
    z.strictObject({ command: peerOperation, agent: z.boolean() }),
  ]),
})
const reply = z.strictObject({
  requestNonce: z.string().uuid(), error: peerIssue.optional(), data: z.unknown().optional(),
})
export type PeerPayload = z.infer<typeof payload>['request']
export type PeerTarget = Pick<z.infer<typeof descriptor>, 'offer' | 'ipv6' | 'target'>
export const fingerprint = (who: PublicIdentity) => stableDigest(who).slice(0, 16).toUpperCase()

/** Separate from managed delegation. The private key is excluded from native database backups. */
export function peerIdentity(state: string, create: boolean) {
  const home = join(state, 'roppo-peers')
  try {
    if (create) mkdirSync(home, { recursive: true, mode: 0o700 })
    requirePeer(lstatSync(home).isDirectory(), 'peer_unavailable')
    const identity = readIdentity(home, create)
    // createPublicKey also accepts a public PEM. A public-only copy cannot
    // sign anything, so it cannot count as a valid replacement device.
    requirePeer(createPrivateKey(identity.privateKey).asymmetricKeyType === 'ed25519', 'peer_unavailable')
    key.parse(publicIdentity(identity))
    return identity
  } catch { throw new PeerError('peer_unavailable') }
}

export function issueInvitation(identity: InstanceIdentity, offer: PeerOffer, ipv6: boolean) {
  const value = { offer, target: publicIdentity(identity), ipv6, code: randomBytes(32).toString('hex') }
  const text = JSON.stringify({ descriptor: value, signature: signature(identity, value) })
  return invitePrefix + Buffer.from(text).toString('base64url')
}
export function readInvitation(input: string): PeerTarget {
  let value: z.infer<typeof ticket>
  try {
    const bytes = input.slice(invitePrefix.length)
    if (!input.startsWith(invitePrefix) || !/^[\w-]+$/.test(bytes)) throw Error()
    value = ticket.parse(JSON.parse(Buffer.from(bytes, 'base64url').toString('utf8')))
  } catch { throw new PeerError('peer_invalid', 400) }
  const { target, offer, ipv6 } = value.descriptor
  requirePeer(verifies(target, value.descriptor, value.signature) &&
    offer.fingerprint === fingerprint(target) && offer.connectBy < offer.expiresAt, 'peer_unverified')
  requirePeer(offer.connectBy > Date.now(), 'peer_expired')
  return { target, offer, ipv6 }
}

const unsignedError = () => new PeerError('peer_unverified', 403)
function verified(value: unknown, issuer: PublicIdentity, me: InstanceIdentity, operation: string) {
  try {
    const p = validatePacket(value, issuer, me.id)
    if (p.operation !== operation) throw unsignedError()
    return p
  } catch { throw unsignedError() }
}
export function respond(me: InstanceIdentity, request: Packet, data: unknown, error?: PeerError) {
  return packet(me, request.issuer, request.operation + '/response',
    error ? { requestNonce: request.nonce, error: error.code } : { requestNonce: request.nonce, data })
}
export function proof(me: InstanceIdentity, target: PeerTarget) {
  return packet(me, target.target.id, hello, { id: target.offer.id, caller: publicIdentity(me) })
}
export function operation(me: InstanceIdentity, target: PeerTarget, nonce: string, request: PeerPayload) {
  return packet(me, target.target.id, execute, { nonce, request })
}
export function verifyResponse(me: InstanceIdentity, target: PeerTarget, request: Packet, raw: unknown) {
  const p = verified(raw, target.target, me, request.operation + '/response')
  const result = reply.safeParse(p.body)
  if (!result.success || result.data.requestNonce !== request.nonce) throw unsignedError()
  return { nonce: p.nonce, data: result.data.data, error: result.data.error }
}

/** The handshake authorizes exactly one request on this same stream. No invitation or
 * message is sent before the target has proved its identity, including after a port change. */
export class PeerProtocol {
  private readonly pending = new WeakMap<object, { caller: PublicIdentity; id: string; nonce: string }>()
  async receive(
    stream: object, me: InstanceIdentity, raw: unknown,
    dispatch: (id: string, who: PublicIdentity, action: PeerPayload) => Promise<unknown>,
  ) {
    const previous = this.pending.get(stream)
    if (!previous) {
      const { id, caller } = challenge.parse(packetSchema.parse(raw).body)
      const response = respond(me, verified(raw, caller, me, hello), true)
      this.pending.set(stream, { id, caller, nonce: response.nonce })
      return response
    }
    this.pending.delete(stream)
    const p = verified(raw, previous.caller, me, execute)
    const body = payload.parse(p.body)
    if (body.nonce !== previous.nonce) throw unsignedError()
    try {
      return respond(me, p, await dispatch(previous.id, previous.caller, body.request))
    } catch (error) {
      // Unexpected failures cannot prove whether a write took effect.
      if (error instanceof PeerError) return respond(me, p, undefined, error)
      throw error
    }
  }
}
