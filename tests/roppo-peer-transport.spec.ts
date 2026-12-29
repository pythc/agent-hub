import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { openSshLoopback } from '../packages/harness/src/connectors/ssh.ts'
import { exchange, peerRoute } from '../src/roppo-peers/transport.ts'
import { publicIdentity } from '../src/delegation/identity.ts'
import {
  fingerprint, operation, peerIdentity, PeerProtocol, proof, verifyResponse, type PeerTarget,
} from '../src/roppo-peers/protocol.ts'

const launch = vi.hoisted(() => vi.fn())
// Never launch an actual SSH client in this suite.
vi.mock('node:child_process', async load => ({ ...await load<typeof import('node:child_process')>(), spawn: launch }))

afterEach(() => { launch.mockReset() })

it('uses standard I/O forwarding to exactly one loopback port with no SSH command or forwarded agent', async () => {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdin, stdout })
  launch.mockReturnValue(child)
  const stop = new AbortController()
  const client = { identityFile: fileURLToPath(import.meta.url), acceptNewHostKeys: true }
  const config = { client, hostAlias: 'remote-fixture', directory: '/no-access', username: 'guest', port: 2222, isCurrent: () => true }
  const missing = { ...config, client: { identityFile: join(tmpdir(), randomUUID()) } }
  await expect(openSshLoopback(missing, 4337, false, stop.signal)).rejects.toThrow('SSH identity file unavailable')
  expect(launch).not.toHaveBeenCalled()
  const stream = await openSshLoopback(config, 4337, false, stop.signal)
  const [, args, options] = launch.mock.calls[0]!
  expect(args.slice(-4)).toEqual(['-W', '127.0.0.1:4337', '--', config.hostAlias])
  expect(args).toEqual(expect.arrayContaining(['-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', '-oForwardAgent=no']))
  expect(args).not.toContain('-oStrictHostKeyChecking=accept-new')
  expect(args).toContain('-oIdentitiesOnly=yes')
  expect(args[args.indexOf('-i') + 1]).toBe(client.identityFile)
  expect(args).not.toContain(config.directory)
  expect(options.stdio).toEqual(['pipe', 'pipe', 'ignore'])
  const request = once(stdin, 'data')
  stream.write(Buffer.from('request'))
  expect((await request)[0].toString()).toBe('request')
  const response = once(stream, 'data')
  stdout.write(Buffer.from('response'))
  expect((await response)[0].toString()).toBe('response')
  stop.abort()
  expect(stream.destroyed).toBe(true)
  child.emit('close')
  await expect(openSshLoopback(config, 80, false, new AbortController().signal)).rejects.toThrow()
  await expect(openSshLoopback(config, 4337, false, stop.signal)).rejects.toThrow()
  await expect(openSshLoopback({ ...config, isCurrent: () => false }, 4337, false, new AbortController().signal)).rejects.toThrow()
  expect(launch).toHaveBeenCalledTimes(1)
})

it('binds each mutually signed request and reply to one handshake and one stream', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-peer-wire-'))
  try {
    const a = peerIdentity(join(dir, 'a'), true), b = peerIdentity(join(dir, 'b'), true)
    const target: PeerTarget = {
      target: publicIdentity(b), ipv6: false, offer: {
        id: randomUUID(), name: 'Target', count: 1, fingerprint: fingerprint(publicIdentity(b)), port: 4337,
        scopes: { send: false, stop: false, history: false, agent: false }, connectBy: Date.now() + 1000, expiresAt: Date.now() + 2000,
      },
    }
    const wire = new PeerProtocol(), socket = {}
    const receive = vi.fn(async () => ({ ok: true }))
    const hello = proof(a, target)
    const response = await wire.receive(socket, b, hello, receive)
    const challenge = verifyResponse(a, target, hello, response)
    const request = operation(a, target, challenge.nonce, { command: { action: 'refresh' }, agent: false })
    await expect(wire.receive({}, b, request, receive)).rejects.toThrow()
    const result = await wire.receive(socket, b, request, receive)
    expect(verifyResponse(a, target, request, result).data).toEqual({ ok: true })
    expect(() => verifyResponse(a, target, hello, result)).toThrow()
    await expect(wire.receive(socket, b, request, receive)).rejects.toThrow()
    const next = proof(a, target)
    await wire.receive(socket, b, next, receive)
    await expect(wire.receive(socket, b, request, receive)).rejects.toThrow()
    expect(receive).toHaveBeenCalledTimes(1)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})

it.each(['loopback', 'ssh'])('uses a single %s connection for the handshake and command, without a retry', async routeKind => {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-peer-ssh-'))
  const wire = new PeerProtocol(), a = peerIdentity(join(dir, 'a'), true), b = peerIdentity(join(dir, 'b'), true)
  const received: object[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    received.push(req.socket)
    const result = await wire.receive(req.socket, b, JSON.parse(Buffer.concat(chunks).toString()), async () => true)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(result))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { port } = server.address() as { port: number }
    launch.mockImplementation(() => {
      const socket = connect({ host: '127.0.0.1', port })
      const stdin = new PassThrough(), stdout = new PassThrough()
      stdin.pipe(socket).pipe(stdout)
      stdin.once('close', () => socket.destroy())
      const child = Object.assign(new EventEmitter(), { stdin, stdout })
      socket.once('close', () => child.emit('close'))
      return child
    })
    const owner = 'fixture'
    const route = routeKind === 'loopback' ? { localPort: port } : { deviceId: 'lab' }
    const target: PeerTarget = {
      target: publicIdentity(b), ipv6: false, offer: {
        id: randomUUID(), name: 'Target', count: 1, fingerprint: fingerprint(publicIdentity(b)), port,
        scopes: { send: false, stop: false, history: false, agent: false }, connectBy: Date.now() + 1000, expiresAt: Date.now() + 2000,
      },
    }
    const { signal } = new AbortController()
    const device = {
      id: 'lab', owner, managed: true, hostAlias: 'test-fixture', directory: '/test', label: 'SSH',
      generation: randomUUID(), checkOnly: false, enabled: true, tags: [], purpose: '', auth: 'key' as const,
    }
    const host = {
      config: { work: { network: true } },
      devices: { active: () => [device], bind: () => ({ isCurrent: () => true, signal, client: undefined, password: undefined }) },
    }
    const { revision } = peerRoute(host, owner, route)
    const current = vi.fn()
    const send = () => exchange(host, { owner, target, route, revision }, a, {
      command: { action: 'refresh' }, agent: false,
    }, signal, current)
    expect((await send()).data).toBe(true)
    expect(current).toHaveBeenCalledTimes(1)
    expect(received).toHaveLength(2)
    expect(received[1]).toBe(received[0])
    if (routeKind === 'loopback') {
      expect(launch).not.toHaveBeenCalled()
      return
    }
    device.generation = randomUUID()
    await expect(send()).rejects.toMatchObject({ code: 'peer_route_changed' })
    device.checkOnly = true
    await expect(send()).rejects.toMatchObject({ code: 'peer_device_unavailable' })
    expect(launch).toHaveBeenCalledTimes(1)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(dir, { force: true, recursive: true })
  }
})
