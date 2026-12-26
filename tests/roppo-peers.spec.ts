import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { REMOTE_CHAT_DB_SCHEMA } from '../src/store.ts'
import { peerPath } from '../src/roppo-peers/protocol.ts'
import type { PeerInventory, PeerScopes } from '../src/roppo-peers/contract.ts'

const path = '/api/settings/roppo-peers'
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-peers-')))
  const cwd = join(root, 'project')
  mkdirSync(cwd)
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const config = configSchema.parse({
    stateDir: join(root, 'state'), port: 0,
    execution: { router: { mode: 'assessment' }, workers: [] },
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
      headers: { cookie, origin: host.url, 'content-type': 'application/json', ...headers },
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
  return {
    root, config, cwd, owner, account, port, calls, command, request, inventory, create, send, wait, state, settle, schema,
    get host() { return host },
    get runtime() { return host.runtime },
    model(fn: typeof perform) { perform = fn },
    async restart(beforeOpen?: () => Promise<void>) {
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

type Host = Awaited<ReturnType<typeof fixture>>
const readOnly: PeerScopes = { history: false, agent: false, send: false, stop: false }
async function invite(b: Host, conversations: string[], overrides: Partial<PeerScopes> = {}) {
  return b.command({ action: 'invite', hours: 1, name: '工作台 B', conversations, scopes: { ...readOnly, ...overrides } })
}
async function pair(a: Host, b: Host, conversations: string[], scopes: Partial<PeerScopes> = {}, agent = false) {
  const { invitation, grant } = await invite(b, conversations, scopes)
  const { id } = grant
  const peer = await a.command({ action: 'pair', invitation, controller: '笔记本 A', route: { localPort: b.port }, agent })
  expect(peer).toMatchObject({ id, state: 'pending', verification: expect.stringMatching(/^\d{6}$/) })
  expect((await b.inventory()).grants.find(g => g.id === id)).toMatchObject({
    state: 'pending', verification: peer.verification, controller: '笔记本 A',
  })
  await b.command({ action: 'decide', id, accept: true, verification: peer.verification })
  const snapshot = await a.command({ action: 'refresh', id })
  expect(snapshot.peer.state).toBe('active')
  return { id, snapshot }
}

it('pairs two registered runtimes, confirms on the target and keeps control limited to the selected Direct conversation', async () => {
  const a = await fixture(), b = await fixture()
  const id = b.create(), other = b.create()
  const previous = b.send(id, '私密历史，配对前。')
  await b.settle(previous)
  expect((await b.inventory()).upgradeOnSend).toBe(true)
  const initialSchema = b.schema()
  const { id: grant, snapshot } = await pair(a, b, [id], { send: true, stop: true })
  expect(snapshot.conversations.map((row: any) => row.id)).toEqual([id])
  expect(b.schema()).toBe(initialSchema)
  const read = { action: 'view', id: grant, conversation: id }
  expect((await a.command(read)).messages).toEqual([])
  expect(await a.command({ ...read, conversation: other }, 409)).toEqual({ code: 'peer_scope' })
  const send = { ...read, action: 'send', operationId: randomUUID(), text: '/plan 接下来检查项目' }
  const receipt = await a.command(send)
  expect(receipt).toMatchObject({ id: grant, operationId: send.operationId, action: 'send', state: 'accepted' })
  await b.settle(receipt.runId)
  expect(b.calls).toHaveLength(2)
  const model = b.calls[1]!
  expect(model).toMatchObject({ directTurn: true, ephemeral: true, managed: true, tools: [], sandbox: 'read-only' })
  expect(model.threadId).toBeUndefined()
  expect(model.input).toContain(send.text)
  expect(model.input).not.toContain('私密历史')
  const page = await a.command(read)
  expect(page.run).toMatchObject({ id: receipt.runId, state: 'completed' })
  expect(page.messages.map((m: any) => m.text)).toEqual(['[Remote operator · 笔记本 A]\n' + send.text, '已收到，正在本机处理。'])
  expect(b.schema()).toBe(REMOTE_CHAT_DB_SCHEMA)
  expect((await b.inventory()).upgradeOnSend).toBe(false)
  expect(a.schema()).toBeLessThan(REMOTE_CHAT_DB_SCHEMA)
  expect((await a.inventory()).receipts[0]).toEqual(receipt)
  expect((await b.inventory()).received[0]).toMatchObject({ operationId: send.operationId, state: 'accepted' })
  expect(await a.command(send)).toEqual(receipt)
  expect(await a.command({ ...send, text: 'changed content' }, 409)).toEqual({ code: 'peer_operation_conflict' })
  await b.command({ action: 'revoke', id: grant })
  expect((await a.command({ action: 'refresh', id: grant })).peer.state).toBe('revoked')
  expect(await a.command(read, 409)).toEqual({ code: 'peer_revoked' })
  expect(await a.command({ action: 'forget', id: grant })).toEqual({ ok: true })
  expect((await a.inventory()).peers).toEqual([])
}, 30_000)

it('requires a local account, both network switches, a one-time ticket and an explicit matching confirmation', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const bearer = 'Bearer ' + readFileSync(a.host.tokenPath, 'utf8').trim()
  expect((await a.request(path, undefined, { cookie: '' })).status).toBe(401)
  expect((await a.request(path, undefined, { cookie: '', authorization: bearer })).status).toBe(403)
  expect((await a.request(path, {}, { origin: 'http://localhost:1234' })).status).toBe(403)
  expect((await a.request(path, undefined, { 'x-forwarded-for': '127.0.0.1' })).status).toBe(403)
  expect((await b.request(peerPath, { action: 'shell' })).status).toBe(403)
  expect(existsSync(join(b.config.stateDir, 'roppo-peers'))).toBe(false)
  const { invitation, grant } = await invite(b, [conversation])
  const { id } = grant
  expect(JSON.stringify(await b.inventory())).not.toContain(invitation)
  expect(await a.command({ action: 'preview', invitation })).toMatchObject({ id, count: 1, name: grant.name })
  expect(await a.command({ action: 'preview', invitation: invitation.slice(0, -3) }, 400)).toEqual({ code: 'peer_invalid' })
  const input = { action: 'pair', invitation, controller: 'Controller A', route: { localPort: b.port }, agent: false }
  expect(await a.command({ ...input, agent: true }, 409)).toEqual({ code: 'peer_scope' })
  expect(await a.command({ ...input, route: { url: b.host.url } }, 400)).toEqual({ code: 'peer_invalid' })
  a.runtime.config.work.network = false
  expect(await a.command(input, 409)).toEqual({ code: 'peer_network_disabled' })
  a.runtime.config.work.network = true
  b.runtime.config.work.network = false
  expect(await a.command(input, 409)).toEqual({ code: 'peer_network_disabled' })
  b.runtime.config.work.network = true
  const pending = await a.command(input)
  expect(await a.command(input, 409)).toEqual({ code: 'peer_already_paired' })
  expect((await a.command({ action: 'refresh', id })).conversations).toEqual([])
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_not_ready' })
  const decide = { action: 'decide', id, verification: pending.verification, accept: false }
  const mismatch = pending.verification === '000000' ? '111111' : '000000'
  expect(await b.command({ ...decide, verification: mismatch, accept: true }, 409)).toEqual({ code: 'peer_not_ready' })
  expect((await b.command(decide)).state).toBe('denied')
  expect((await a.command({ action: 'refresh', id })).peer.state).toBe('denied')
  await a.command({ action: 'forget', id })
  expect(await a.command(input, 409)).toEqual({ code: 'peer_already_paired' })
}, 30_000)

it('offers a paired assistant only in foreground local runs, requires per-send consent and never relays a relay', async () => {
  const a = await fixture(), b = await fixture()
  const target = b.create(), local = a.create()
  a.runtime.chat.setApprovalMode(a.owner, 'full')
  const { id } = await pair(a, b, [target], { agent: true, send: true, stop: true }, true)
  const tool = 'roppo_remote'
  const available = (request: ModelRequest) => request.tools?.some(item => item.name === tool) ?? false
  const remote = { action: 'send', peerId: id, conversation: target, text: '整理这次实验的步骤' }
  const results: { success: boolean }[] = []
  const nonLocal = a.send(local, '非桌面请求', false)
  await a.settle(nonLocal)
  expect(available(a.calls.at(-1)!)).toBe(false)
  a.model(async request => {
    if (!available(request)) return 'Unavailable'
    const list = await request.onTool!(tool, { action: 'list' }, 'paired-local')
    results.push(list)
    if (!list.contentItems[0]?.text?.includes(id)) return 'Missing grant'
    const snapshot = await request.onTool!(tool, { action: 'refresh', peerId: id }, 'shared')
    results.push(snapshot)
    if (!snapshot.contentItems[0]?.text?.includes(target)) return 'Missing conversation'
    results.push(await request.onTool!(tool, remote, 'one-send'))
    return '已取得操作回执。'
  })
  const run = a.send(local, '让另一台设备上的 Roppo 整理这次实验的步骤')
  const permission = () => a.runtime.permissions.forChat(local).find(item => item.tool === tool && item.actor.runId === run)
  await a.wait(() => !!permission() || a.state(run)?.state === 'done')
  expect(available(a.calls.at(-1)!)).toBe(true)
  expect(results.map(result => result.success)).toEqual([true, true])
  const pending = permission()!
  expect(pending).toMatchObject({ automatic: false, phase: 'pending', args: { text: remote.text, conversation: target } })
  expect((await b.inventory()).received).toEqual([])
  const approved = await a.request('/api/chat/conversations/' + local + '/approvals', { id: pending.id, value: 'accept' })
  expect(approved.status).toBe(200)
  await a.settle(run)
  expect(results.at(-1)?.success).toBe(true)
  const receipts = (await b.inventory()).received
  expect(receipts).toHaveLength(1)
  expect(receipts[0]).toMatchObject({ operationId: pending.args.operationId, action: 'send', agent: true, state: 'accepted' })
  await b.settle(receipts[0]!.runId!)
  expect(available(b.calls.at(-1)!)).toBe(false)
  expect(b.calls.at(-1)?.input).toContain(remote.text)
  expect(permission()).toMatchObject({ phase:'complete', receipt:{ success:true } })
}, 60_000)
