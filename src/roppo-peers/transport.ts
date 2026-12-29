import { Agent, request, type ClientRequestArgs } from 'node:http'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import { openSshLoopback } from '#roppo-harness'
import type { InstanceIdentity, Packet } from '../delegation/identity.ts'
import { sshAddress } from '../device-settings.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import { PeerError, requirePeer, type PeerRoute } from './contract.ts'
import { operation, peerPath, proof, verifyResponse, type PeerPayload, type PeerTarget } from './protocol.ts'

// A refused keep-alive, a changed tunnel, or a reconnect must start a new handshake.
// Never reconnect or retry a command automatically.
class SinglePipe extends Agent {
  private used = false
  constructor(private readonly pipe: Duplex) {
    super({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1, timeout: 0 })
    // Agent.reuseSocket must run: Node removes its idle listeners before the
    // second response. SSH stdio stays referenced by the child and lacks ref().
    if (!('ref' in pipe)) Object.assign(pipe, { ref: () => pipe })
  }
  override createConnection(_options: ClientRequestArgs, callback?: (error: Error | null, stream: Duplex) => void) {
    if (this.used || this.pipe.destroyed) {
      callback?.(new PeerError('peer_offline'), this.pipe)
      return
    }
    this.used = true
    return this.pipe
  }
  override keepSocketAlive() { return !this.pipe.destroyed }
}

function post(agent: Agent, target: PeerTarget, body: Packet, signal: AbortSignal) {
  return new Promise<unknown>((resolve, reject) => {
    const buffer = Buffer.from(JSON.stringify(body))
    requirePeer(buffer.length <= 96 * 1024, 'peer_invalid')
    const req = request({
      agent, host: target.ipv6 ? '::1' : '127.0.0.1', port: target.offer.port, path: peerPath, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': buffer.length, 'x-roppo-peer-protocol': '1' },
      signal, maxHeaderSize: 8192,
    }, response => {
      const chunks: Buffer[] = []
      let length = 0
      response.once('error', reject)
      response.on('data', (chunk: Buffer) => {
        length += chunk.length
        if (length > 512 * 1024) response.destroy(new PeerError('peer_unverified'))
        else chunks.push(chunk)
      })
      response.once('end', () => {
        try {
          if (response.statusCode !== 200 || !response.complete) throw Error()
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch { reject(new PeerError('peer_unverified')) }
      })
    })
    req.once('error', reject)
    req.end(buffer)
  })
}

type TransportHost = {
  config: { work: { network: boolean } }
  devices: Pick<Runtime['devices'], 'active' | 'bind'>
}

export function peerRoute(host: TransportHost, owner: string, route: PeerRoute) {
  requirePeer(host.config.work.network, 'peer_network_disabled')
  if ('localPort' in route) return { revision: stableDigest(route) }
  const device = host.devices.active(owner).find(d => d.id === route.deviceId && !d.checkOnly)
  requirePeer(device, 'peer_device_unavailable')
  return { revision: stableDigest(device), device }
}

export interface PeerConnection {
  owner: string
  target: PeerTarget
  route: PeerRoute
  revision: string
}

export async function exchange(
  host: TransportHost, connection: PeerConnection, me: InstanceIdentity, payload: PeerPayload,
  cancel: AbortSignal, beforeDispatch: () => void,
) {
  const { owner, target, route } = connection
  const { revision, device } = peerRoute(host, owner, route)
  requirePeer(revision === connection.revision, 'peer_route_changed')
  const binding = device && host.devices.bind(device)
  const signal = AbortSignal.any([
    cancel, AbortSignal.timeout(binding?.password ? 45_000 : 20_000), ...(binding ? [binding.signal] : []),
  ])
  signal.throwIfAborted()
  const stream = 'localPort' in route
    ? connect({ host: '127.0.0.1', port: route.localPort, signal })
    : await openSshLoopback({ ...sshAddress(device!), ...binding! }, target.offer.port, target.ipv6, signal)
  const agent = new SinglePipe(stream)
  try {
    const send = async (p: Packet) => verifyResponse(me, target, p, await post(agent, target, p, signal))
    const challenge = await send(proof(me, target))
    requirePeer(challenge.data === true && !challenge.error, 'peer_unverified')
    signal.throwIfAborted()
    requirePeer(!binding || binding.isCurrent(), 'peer_route_changed')
    const command = operation(me, target, challenge.nonce, payload)
    beforeDispatch()
    return await send(command)
  } finally {
    agent.destroy()
    stream.destroy()
  }
}
