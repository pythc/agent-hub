import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import { configSchema } from '../../src/config.ts'
import { identityFile } from '../../src/delegation/identity.ts'
import type { ModelRequest } from '../../src/model.ts'
import type { PeerInventory, PeerScopes } from '../../src/roppo-peers/contract.ts'
import { peerIdentity } from '../../src/roppo-peers/protocol.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'

export const path = '/api/settings/roppo-peers'
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

/** One temporary loopback server, database, local account and fixed model per host. */
export async function fixture(router: 'assessment' | 'host' = 'assessment') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-peers-')))
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const config = configSchema.parse({
    stateDir: join(root, 'state'), port: 0,
    execution: { router: { mode: router }, workers: router === 'host' ? [{ id: 'builder', backend: 'codex' }] : [] },
    work: { sandboxDriver: 'disabled', network: true },
    sources: [{
      id: 'local', kind: 'local', cwd, allowedActors: ['operator'], sandbox: 'workspace-write',
      workspace: { mode: 'source' },
    }],
  })
  const calls: ModelRequest[] = []
  let perform = async (_: ModelRequest) => '已收到，正在本机处理。'
  const open = () => serve(new Runtime(configSchema.parse(config), {
    model: {
      async run(request: ModelRequest) {
        calls.push(request)
        const threadId = request.threadId ?? randomUUID()
        request.onThread?.(threadId)
        return { threadId, turnId: randomUUID(), text: await perform(request) }
      },
    },
  }))
  let host = await open()
  cleanup.push(() => host.shutdown())
  let cookie = ''
  async function request(route: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(host.url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie, origin: host.url, connection: 'close', 'content-type': 'application/json', ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    return {
      status: res.status, data: await res.json() as any,
      cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '',
    }
  }
  const bootstrap = await request('/pair', { code: new URL(host.operatorUrl).hash.slice(6) })
  const account = { username: 'peer.user', displayName: 'Peer User', password: randomUUID(), remember: true }
  const setup = await request('/account/setup', account, { cookie: bootstrap.cookie })
  expect(setup.status).toBe(201)
  cookie = setup.cookie
  const owner: string = (await request('/account/status')).data.user.id
  const port = Number(new URL(host.url).port)
  config.port = port
  const command = async (body?: unknown, status = 200) => {
    const response = await request(path, body)
    expect(response.status, 'Unexpected peer response ' + String(response.data.code)).toBe(status)
    return response.data
  }
  const inventory = () => command() as Promise<PeerInventory>
  const create = (project = false, mode: 'direct' | 'team' = 'direct') =>
    host.runtime.chat.create(owner, project ? { cwd, sourceId: 'local' } : undefined, mode).id
  const send = (id: string, text: string, local = true) =>
    host.runtime.chat.send(id, owner, { clientMessageId: randomUUID(), text, ...(local && { localUi: true }) }).runId
  const state = (run: string) => host.runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:' + run)
  const wait = async (condition: () => boolean) => {
    for (let i = 0; i < 400; i++) {
      await host.runtime.tick()
      if (condition()) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw Error('Timed out waiting for the test turn. ' + JSON.stringify(host.runtime.store.db.prepare('SELECT kind,state,error FROM jobs').all()))
  }
  const settle = async (run: string) => {
    await wait(() => !['pending', 'running', 'background'].includes(String(state(run)?.state)))
    expect(state(run), String(state(run)?.error)).toMatchObject({ state: 'done' })
  }
  const schema = () => Number(host.runtime.store.db.prepare('PRAGMA user_version').get()?.user_version)
  const file = identityFile(join(config.stateDir, 'roppo-peers'))
  const saved = join(root, 'saved')
  return {
    file,
    epoch: () => host.runtime.store.get<{ generation: string; revision: string; device?: string }>('settings', 'roppo-peer-epoch'),
    remove: () => renameSync(file, saved),
    restore: () => renameSync(saved, file),
    replace() {
      renameSync(file, saved)
      peerIdentity(config.stateDir, true)
    },
    root, config, cwd, owner, account, port, calls, command, request, inventory, create, send, wait, state, settle, schema,
    get host() { return host },
    get runtime() { return host.runtime },
    model(fn: typeof perform) { perform = fn },
    async restart(beforeOpen?: () => void | Promise<void>) {
      await host.shutdown()
      await beforeOpen?.()
      host = await open()
    },
    async login() {
      const { username, password, remember } = account
      const result = await request('/account/login', { username, password, remember })
      expect(result.status).toBe(200)
      cookie = result.cookie
    },
  }
}

export type Host = Awaited<ReturnType<typeof fixture>>
const readOnly: PeerScopes = { history: false, agent: false, send: false, stop: false }
export async function invite(b: Host, conversations: string[], overrides: Partial<PeerScopes> = {}) {
  return b.command({ action: 'invite', hours: 1, name: '工作台 B', conversations, scopes: { ...readOnly, ...overrides } })
}
export async function claim(a: Host, b: Host, conversations: string[], scopes: Partial<PeerScopes> = {}, agent = false) {
  const { invitation, grant } = await invite(b, conversations, scopes)
  const { id } = grant
  const peer = await a.command({ action: 'pair', invitation, controller: '笔记本 A', route: { localPort: b.port }, agent })
  expect(peer).toMatchObject({ id, state: 'pending', verification: expect.stringMatching(/^\d{6}$/) })
  expect((await b.inventory()).grants.find(g => g.id === id)).toMatchObject({
    state: 'pending', verification: peer.verification, controller: '笔记本 A',
  })
  return { id, verification: peer.verification }
}
export async function pair(a: Host, b: Host, conversations: string[], scopes: Partial<PeerScopes> = {}, agent = false) {
  const { id, verification } = await claim(a, b, conversations, scopes, agent)
  await b.command({ action: 'decide', id, accept: true, verification })
  const snapshot = await a.command({ action: 'refresh', id })
  expect(snapshot.peer.state).toBe('active')
  return { id, snapshot }
}
