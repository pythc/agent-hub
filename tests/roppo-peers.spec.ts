import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { backupState, restoreState } from '../src/backup.ts'
import { ChatError } from '../src/chat-errors.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { REMOTE_CHAT_DB_SCHEMA } from '../src/store.ts'
import { peerIdentity, peerPath } from '../src/roppo-peers/protocol.ts'
import { exchange, type PeerConnection } from '../src/roppo-peers/transport.ts'
import type { PeerInventory, PeerScopes } from '../src/roppo-peers/contract.ts'

const path = '/api/settings/roppo-peers'
const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

async function fixture(router: 'assessment' | 'host' = 'assessment') {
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
  expect(page.messages[0].remotePeer).toBe(true)
  expect(page.messages[1].remotePeer).toBeUndefined()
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
  expect(JSON.stringify(b.runtime.store.list('roppo-peer-grant'))).not.toContain(invitation)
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

it.each(['ok','dropped','offline','erased'])('requires foreground per-send consent and never relays a relay (reply %s)', async replyState => {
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
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  const disconnected = replyState !== 'ok'
  const intercept = vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const reply = await receive(socket, raw)
    if (disconnected && reply.operation.endsWith('/request/response'))
      throw Error('Drop the acknowledgement after commit')
    return reply
  })
  const approved = await a.request('/api/chat/conversations/' + local + '/approvals', { id: pending.id, value: 'accept' })
  expect(approved.status).toBe(200)
  await a.settle(run)
  intercept.mockRestore()
  expect(results.at(-1)?.success).toBe(!disconnected)
  const receipts = (await b.inventory()).received
  expect(receipts).toHaveLength(1)
  expect(receipts[0]).toMatchObject({ operationId: pending.args.operationId, action: 'send', agent: true, state: 'accepted' })
  await b.settle(receipts[0]!.runId!)
  expect(available(b.calls.at(-1)!)).toBe(false)
  expect(b.calls.at(-1)?.input).toContain(remote.text)
  if (disconnected) {
    expect(permission()).toMatchObject({ phase:'uncertain' })
    expect(a.runtime.chat.workCenter(a.owner, {view:'approvals'}).items).toMatchObject([
      {id: pending.id, state:'approved', execution:'uncertain'},
    ])
    const before = a.runtime.chat.workDetail(local, a.owner, 'decision', pending.id)
    expect(before).toMatchObject({peer:{id, operationId:pending.args.operationId, state:'unknown', agent:true}})
    const operation = { id, operationId: pending.args.operationId }
    const offline = replyState === 'offline' || replyState === 'erased'
    if (offline) {
      await b.command({action:'revoke', id})
      expect(await a.command({action:'receipt', ...operation}, 409)).toEqual({code:'peer_revoked'})
      await a.command({action:'forget', id})
      // No valid grant, route or network is needed to verify the original receipt.
      a.runtime.config.work.network = b.runtime.config.work.network = false
    }
    if (replyState === 'erased') {
      for (const host of [a,b]) {
        expect((await host.request('/api/chat/reset', {operationId:randomUUID()})).status).toBe(202)
        await host.restart()
      }
      expect(a.runtime.permissions.get(pending.id)?.phase).toBe('uncertain')
    }
    const verified = offline
      ? await a.command({action:'import_receipt', ...operation, ...await b.command({action:'export_receipt', ...operation})})
      : await a.command({action:'receipt', ...operation})
    expect(verified).toMatchObject({state:'accepted',runId:receipts[0]!.runId})
  }
  expect(b.calls).toHaveLength(1)
  expect((await b.inventory()).received).toHaveLength(1)
  if (replyState === 'erased') {
    const erased = a.runtime.permissions.get(pending.id)
    expect(erased?.phase).toBe('complete')
    expect(erased?.args).toBeUndefined()
    expect(erased?.receipt).toBeUndefined()
    expect(JSON.stringify(erased)).not.toContain(remote.text)
    expect(a.runtime.chat.workCenter(a.owner, {view:'approvals'}).items).toEqual([])
    expect(()=>a.runtime.chat.workDetail(local, a.owner, 'decision', pending.id)).toThrow()
    return
  }
  expect(permission()).toMatchObject({ phase:'complete', receipt:{ success:true } })
  const history = a.runtime.chat.workCenter(a.owner, { view:'approvals' })
  expect(history.items).toMatchObject([{id: pending.id, state:'approved', execution:'remote_accepted'}])
  expect(history.items[0]?.title).toContain('工作台 B')
  expect(a.runtime.chat.workCenter(a.owner, {view:'approvals', q:'工作台 B'}).items).toEqual(history.items)
  for (const q of [remote.text, String(pending.args.operationId)]) {
    expect(JSON.stringify(history.items)).not.toContain(q)
    expect(a.runtime.chat.workCenter(a.owner,{view:'approvals',q}).items).toEqual([])
  }
  const decision = a.runtime.chat.workDetail(local, a.owner, 'decision', pending.id)
  expect(decision).toMatchObject({
    kind:'approval', peer:{ id, conversation:target, operationId:pending.args.operationId, agent:true, state:'accepted' },
  })
  expect(JSON.stringify(decision)).not.toMatch(/localPort|privateKey|generation/)
  expect(() => a.runtime.chat.workDetail(local, 'other', 'decision', pending.id)).toThrow()
}, 60_000)

it('confines opt-in file tools to the managed project and requires a fresh local approval for each patch', async () => {
  const a = await fixture(), b = await fixture()
  writeFileSync(join(b.cwd, 'hello.txt'), 'before\n')
  const conversation = b.create(true)
  const { id } = await pair(a, b, [conversation], { send: true, workspace: true })
  const send = { action: 'send', id, conversation, operationId: randomUUID(), text: '请更新 hello.txt' }
  const denials: boolean[] = []
  let edited = false
  b.model(async req => {
    const invoke = (name: string, args: object) => req.onTool!(name, args, randomUUID())
    for (const [name, args] of [
      ['workspace_shell', { command: 'false' }], ['direct_delegate', {}], ['roppo_manage', {}],
      ['direct_read', { path: join(b.cwd, 'hello.txt') }], ['direct_list', { directory: '..' }],
      ['direct_search', { query: 'before', paths: ['../hello.txt'] }], ['direct_read', { path: '.env' }],
      ['file_patch', { path: join(b.root, 'escape.txt'), revision: 'new', edits: [{ oldText: '', newText: 'bad' }] }],
    ] as const) denials.push(!(await invoke(name, args)).success)
    const view = await invoke('direct_read', { path: 'hello.txt' })
    const text = (view.contentItems[0] as { text: string }).text
    const { revision } = JSON.parse(text)
    const result = await invoke('file_patch', { path: 'hello.txt', revision, edits: [{ oldText: 'before', newText: 'after' }] })
    edited = result.success
    return result.success ? '完成' : '未执行'
  })
  const started = await a.command(send)
  expect(started.state).toBe('accepted')
  const pending = () => b.runtime.permissions.forChat(conversation).find(p => p.phase === 'pending')
  await b.wait(() => !!pending())
  expect(b.calls[0]!.tools?.map(tool => tool.name).sort()).toEqual(['direct_list', 'direct_read', 'direct_search', 'file_patch'])
  expect(denials).toEqual(Array(8).fill(true))
  const preview = await a.command({ action: 'view', id, conversation })
  expect(preview.pending).toBeGreaterThan(0)
  expect(preview).toMatchObject({ canSend: false, sendIssue: 'peer_input_pending' })
  expect(JSON.stringify(preview)).not.toContain('before')
  expect(JSON.stringify(preview)).not.toContain(b.root)
  expect((await a.command({ action: 'approve', id, conversation, approvalId: pending()!.id }, 400)).code).toBe('peer_invalid')
  expect((await a.command({ ...send, operationId: randomUUID() })).issue).toBe('peer_input_pending')
  const file = join(b.runtime.direct.workspaces.manager.path(conversation), 'hello.txt')
  expect(readFileSync(file, 'utf8')).toBe('before\n')
  b.runtime.chat.answerApproval(conversation, b.owner, pending()!.id, 'accept')
  await b.settle(started.runId)
  expect(edited).toBe(true)
  expect(readFileSync(file, 'utf8')).toBe('after\n')
  expect(readFileSync(join(b.cwd, 'hello.txt'), 'utf8')).toBe('before\n')
  expect(existsSync(join(b.root, 'escape.txt'))).toBe(false)
}, 30_000)

it('persists unknown outcomes without resending, including concurrent submissions and restart on both sides', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  const input = { action: 'send', id, conversation, operationId: randomUUID(), text: '不可重复发送的动作' }
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  let attempts = 0
  const lost = vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const reply = await receive(socket, raw)
    if (reply.operation.endsWith('/request/response')) {
      attempts++
      throw Error('Simulate a disconnected reply after commit')
    }
    return reply
  })
  const replies = await Promise.all([a.command(input), a.command(input), a.command(input)])
  for (const receipt of replies) expect(receipt).toMatchObject({ state: 'unknown', operationId: input.operationId })
  expect(attempts).toBe(1)
  lost.mockRestore()
  const accepted = (await b.inventory()).received[0]!
  expect(accepted.state).toBe('accepted')
  await b.settle(accepted.runId!)
  expect(JSON.stringify((await a.inventory()).receipts)).not.toContain(input.text)
  await b.restart()
  await a.restart()
  expect(await a.command(input)).toMatchObject({ state: 'unknown' })
  expect((await a.command({ ...input, text: 'replace' }, 409)).code).toBe('peer_operation_conflict')
  const recovered = await a.command({ action: 'receipt', id, operationId: input.operationId })
  expect(recovered).toMatchObject({ state: 'accepted', runId: accepted.runId, operationId: input.operationId })
  expect(await a.command(input)).toEqual(recovered)
  expect((await b.inventory()).received).toHaveLength(1)
  expect(b.calls).toHaveLength(1)
}, 30_000)

it('checks the exact active run before cancelling and never converts a second send into steering', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true, stop: true })
  const stop = { action: 'stop', conversation, id, operationId: randomUUID() }
  const send = { action: 'send', conversation, id, operationId: randomUUID(), text: 'wait' }
  const first = b.send(conversation, 'first')
  await b.settle(first)
  b.model(async req => new Promise<string>((_resolve, reject) => {
    req.signal!.addEventListener('abort', () => reject(Error('Stopped')), { once: true })
  }))
  const current = await a.command(send)
  await b.wait(() => b.calls.length === 2)
  expect(await a.command({ ...stop, runId: first })).toMatchObject({ state: 'rejected', issue: 'peer_run_changed' })
  expect(await a.command({ ...send, operationId: randomUUID() })).toMatchObject({ state: 'rejected', issue: 'peer_busy' })
  expect(b.state(current.runId)?.state).toBe('running')
  const exact = { ...stop, runId: current.runId, operationId: randomUUID() }
  const stopped = await a.command(exact)
  expect(stopped).toMatchObject({ state: 'stopped', runId: current.runId })
  expect(b.state(current.runId)?.state).toBe('cancelled')
  expect(await a.command(exact)).toEqual(stopped)
  expect(b.calls).toHaveLength(2)
}, 30_000)

it('raises the compatibility fence only with an accepted send and quarantines restored grants', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  const send = { action: 'send', id, conversation, text: 'accounting', operationId: randomUUID() }
  const before = b.schema()
  b.runtime.chat.setApprovalMode(b.owner, 'full')
  expect(await a.command(send)).toMatchObject({ state: 'rejected', issue: 'peer_approval_required' })
  expect(b.schema()).toBe(before)
  b.runtime.chat.setApprovalMode(b.owner, 'ask')
  vi.spyOn(b.runtime.routerIngress, 'admit').mockImplementationOnce(() => { throw new ChatError('fixture', 'Admission failed') })
  expect(await a.command({ ...send, operationId: randomUUID() })).toMatchObject({ state: 'rejected', issue: 'peer_send_failed' })
  expect(b.schema()).toBe(before)
  const oldA = join(a.root, 'before'), oldB = join(b.root, 'before'), current = join(b.root, 'current')
  await backupState(a.config, oldA)
  await backupState(b.config, oldB)
  const receipt = await a.command({ ...send, operationId: randomUUID() })
  await b.settle(receipt.runId)
  expect(b.schema()).toBe(REMOTE_CHAT_DB_SCHEMA)
  await a.restart(async () => {
    await expect(restoreState(a.config, oldA)).rejects.toThrow('Remote Chat receipts advanced')
  })
  await b.restart(async () => {
    await expect(restoreState(b.config, oldB)).rejects.toThrow('Older backup cannot preserve remote Chat')
    await backupState(b.config, current)
    expect((await restoreState(b.config, current)).restored).toBe(true)
  })
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect((await a.command({ action: 'refresh', id })).peer.state).toBe('unavailable')
  expect((await a.command({ ...send, operationId: randomUUID() }, 409)).code).toBe('peer_unavailable')
}, 40_000)

it('invalidates access when a session is withdrawn or an account signs out everywhere', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create(), second = b.create()
  const { id } = await pair(a, b, [conversation, second])
  b.runtime.chat.delete(conversation, b.owner)
  const snapshot = await a.command({ action: 'refresh', id })
  expect(snapshot.unavailable).toBe(1)
  expect(snapshot.conversations.map((c: any) => c.id)).toEqual([second])
  expect(await a.command({ action: 'view', id, conversation }, 409)).toMatchObject({ code: 'peer_conversation_unavailable' })
  expect(await a.command({ action: 'send', id, conversation: second, text: 'no', operationId: randomUUID() }, 409))
    .toEqual({ code: 'peer_scope' })
  expect((await b.request('/account/logout-all', {})).status).toBe(200)
  expect((await a.command({ action: 'refresh', id })).peer.state).toBe('unavailable')
  await b.login()
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
}, 30_000)

it('transmits no private command when the target proof is invalid or the initiating browser logs out mid-handshake', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  const input = { action: 'send', id, conversation, operationId: randomUUID(), text: 'never transmitted' }
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  const spy = vi.spyOn(b.runtime.peers, 'receive').mockImplementationOnce(async (socket, raw) => {
    const result = await receive(socket, raw)
    return { ...result, signature: 'invalid' }
  })
  expect(await a.command(input)).toMatchObject({ state: 'rejected', issue: 'peer_unverified' })
  spy.mockImplementationOnce(async (socket, raw) => {
    const result = await receive(socket, raw)
    expect((await a.request('/account/logout', {})).status).toBe(200)
    return result
  })
  expect(await a.command({ ...input, operationId: randomUUID() }, 403)).toEqual({ code: 'peer_account_required' })
  expect(spy.mock.calls).toHaveLength(2)
  expect(JSON.stringify(spy.mock.calls.map(([, packet]) => packet))).not.toContain(input.text)
  expect((await b.inventory()).received).toEqual([])
  expect(b.calls).toEqual([])
}, 30_000)

it('requires a live local interactive run and two explicit agent opt-ins, never relays a remotely initiated turn', async () => {
  const a = await fixture(), b = await fixture()
  const ca = a.create(), cb = b.create()
  const toB = await pair(a, b, [cb], { agent: true })
  expect(a.runtime.peers.agentTargets(a.owner)).toEqual([])
  const allowed = await pair(a, b, [cb], { agent: true }, true)
  const back = await pair(b, a, [ca], { send: true })
  const target = a.runtime.peers.agentTargets(a.owner)[0]!
  expect(target.id).toBe(allowed.id)
  const use = (run: string, id = target.id, revision = target.revision) =>
    a.runtime.peers.agentRequest(a.owner, id, revision, run, { action: 'refresh' }, new AbortController().signal)
  const nonlocal = a.send(ca, 'not an interactive UI', false)
  await a.settle(nonlocal)
  await expect(use(nonlocal)).rejects.toMatchObject({ code: 'peer_scope' })
  const local = a.send(ca, 'ordinary UI')
  await a.settle(local)
  await expect(use(local)).rejects.toMatchObject({ code: 'peer_run_changed' })
  await expect(use(local, toB.id)).rejects.toMatchObject({ code: 'peer_scope' })
  await expect(use(local, allowed.id, randomUUID())).rejects.toMatchObject({ code: 'peer_scope' })
  let rejected = false
  a.model(async request => {
    const run = request.activity!.triggerId!
    await expect(use(run)).rejects.toMatchObject({ code: 'peer_scope' })
    rejected = true
    return 'No relay'
  })
  const remote = await b.command({
    action: 'send', id: back.id, conversation: ca, operationId: randomUUID(), text: 'please pass this on',
  })
  await a.settle(remote.runId)
  expect(rejected).toBe(true)
  expect(b.calls).toHaveLength(0)
}, 30_000)

it('lets a disconnected controller discover approval after the claim window and expires authority at its deadline', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { grant, invitation } = await invite(b, [conversation])
  const { id } = grant
  const peer = await a.command({
    action: 'pair', invitation, controller: 'A', route: { localPort: b.port }, agent: false,
  })
  const unused = await invite(b, [conversation])
  await b.command({ action: 'decide', id, accept: true, verification: peer.verification })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(unused.grant.connectBy + 1)
  expect((await a.command({ action: 'refresh', id })).peer.state).toBe('active')
  expect(await a.command({ action: 'preview', invitation: unused.invitation }, 409)).toEqual({ code: 'peer_expired' })
  expect((await b.inventory()).grants.find(row => row.id === unused.grant.id)?.state).toBe('expired')
  clock.mockReturnValue(grant.expiresAt + 1)
  expect((await a.command({ action: 'refresh', id })).peer.state).toBe('expired')
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_expired' })
  expect((await b.inventory()).grants.find(row => row.id === id)?.state).toBe('expired')
}, 30_000)

it('invalidates a pending workspace approval on grant withdrawal or permission epoch changes', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create(true)
  const file = join(b.runtime.direct.workspaces.manager.path(conversation), 'created.txt')
  b.model(async req => {
    await req.onTool!('file_patch', {
      path: 'created.txt', revision: 'new', edits: [{ oldText: '', newText: 'should never be written' }],
    }, randomUUID())
    return 'No changes'
  })
  for (const reason of ['revoke', 'approval']) {
    const { id } = await pair(a, b, [conversation], { send: true, workspace: true })
    const receipt = await a.command({ action: 'send', id, conversation, text: 'make a change', operationId: randomUUID() })
    const pending = () => b.runtime.permissions.forChat(conversation).find(p => p.phase === 'pending')
    await b.wait(() => !!pending())
    const card = pending()!.id
    if (reason === 'revoke') await b.command({ action: 'revoke', id })
    else {
      b.runtime.chat.setApprovalMode(b.owner, 'full')
      b.runtime.chat.setApprovalMode(b.owner, 'ask')
    }
    expect(() => b.runtime.chat.answerApproval(conversation, b.owner, card, 'accept')).toThrow()
    await b.wait(() => !pending() && b.state(receipt.runId)?.state === 'cancelled')
    expect(existsSync(file)).toBe(false)
  }
}, 40_000)

it('shares scoped text pages with an approval-time floor and allows Team monitoring without remote Team execution', async () => {
  const a = await fixture(), b = await fixture('host'), direct = b.create(), team = b.create(false, 'team')
  const { grant, invitation } = await invite(b, [direct])
  const peer = await a.command({ action: 'pair', invitation, controller: 'A', route: { localPort: b.port }, agent: false })
  const old = b.send(direct, 'not yet shared')
  await b.settle(old)
  await b.command({ action: 'decide', id: grant.id, verification: peer.verification, accept: true })
  await a.command({ action: 'refresh', id: grant.id })
  b.runtime.chat.reply('late-' + old, old, 'was initiated before approval')
  const recent = b.send(direct, 'after approval')
  await b.settle(recent)
  const authorized = await a.command({ action: 'view', id: grant.id, conversation: direct })
  expect(authorized.messages.map((m: any) => m.text)).toEqual(['after approval', '已收到，正在本机处理。'])
  expect(authorized).toMatchObject({ canSend: false, sendIssue: 'peer_scope' })
  for (let i = 0; i < 25; i++) b.runtime.chat.reply('extra-' + i, recent, 'item ' + i)
  b.runtime.chat.reply('long', recent, 'x'.repeat(13_000))
  const { id, snapshot } = await pair(a, b, [direct, team], { history: true, send: true })
  expect(snapshot.conversations.find((c: any) => c.id === team)?.executionMode).toBe('team')
  const read = { action: 'view', id, conversation: direct }
  const first = await a.command(read)
  expect(first.messages).toHaveLength(24)
  expect(first.messages.at(-1).truncated).toBe(true)
  expect(first.messages.at(-1).text).toHaveLength(12_000)
  const second = await a.command({ ...read, before: first.before })
  expect(second.messages[0].text).toBe('not yet shared')
  expect(second.messages.at(-1).sequence).toBeLessThan(first.messages[0].sequence)
  expect(second.before).toBeUndefined()
  expect(await a.command({ ...read, conversation: team })).toMatchObject({ canSend: false, sendIssue: 'peer_scope' })
  const teamSend = await a.command({ action: 'send', id, conversation: team, operationId: randomUUID(), text: 'no' })
  expect(teamSend).toMatchObject({ state: 'rejected', issue: 'peer_scope' })
}, 30_000)

it('holds an interrupted remote turn after a host restart without retrying it or inheriting its request in a private model session', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  b.model(async req => new Promise<string>((_resolve, reject) => {
    req.signal!.addEventListener('abort', () => reject(Error('Interrupted')), { once: true })
  }))
  const input = { action: 'send', id, conversation, operationId: randomUUID(), text: 'remote-only-instruction' }
  const receipt = await a.command(input)
  await b.wait(() => b.calls.length === 1)
  await b.restart()
  await b.runtime.tick()
  const run = b.runtime.store.get<{ recovery?: { state: string } }>('chat-run', receipt.runId)
  expect(run?.recovery?.state).toBe('held')
  expect((await a.command({ action: 'view', id, conversation })).run.state).toBe('blocked')
  expect(await a.command(input)).toEqual(receipt)
  expect(b.calls).toHaveLength(1)
  b.model(async () => 'fresh local answer')
  await b.settle(b.send(conversation, 'a new user request'))
  expect(b.calls).toHaveLength(2)
  expect(b.calls[1]!.input).not.toContain(input.text)
}, 30_000)

it('deduplicates concurrent signed commands on the target itself across fresh streams and restart', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create(), other = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  const link = a.runtime.store.list<PeerConnection>('roppo-peer-link')[0]!
  const me = peerIdentity(a.config.stateDir, false)
  const input = { action: 'send' as const, operationId: randomUUID(), conversation, text: 'exactly once' }
  // Exercise receiver-side deduplication separately from the controller's own journal.
  const transmit = (command = input) => exchange(
    a.runtime, link, me, { agent: false, command }, new AbortController().signal, () => {},
  )
  const [first, second, third] = await Promise.all([transmit(), transmit(), transmit()])
  expect(first.data).toMatchObject({ id, state: 'accepted', operationId: input.operationId })
  expect(second.data).toEqual(first.data)
  expect(third.data).toEqual(first.data)
  await b.settle((first.data as { runId: string }).runId)
  await b.restart()
  expect((await transmit()).data).toEqual(first.data)
  expect((await transmit({ ...input, text: 'different' })).error).toBe('peer_operation_conflict')
  expect((await b.inventory()).received).toHaveLength(1)
  expect((await transmit({ ...input, conversation: other, operationId: randomUUID() })).data)
    .toMatchObject({ state: 'rejected', issue: 'peer_scope' })
  await b.command({ action: 'revoke', id })
  expect((await transmit()).error).toBe('peer_revoked')
  expect(b.calls).toHaveLength(1)
}, 30_000)

it.each(['send', 'receipt'] as const)('keeps a verified %s result that arrives at expiry without extending access', async action => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id, snapshot } = await pair(a, b, [conversation], { send: true })
  const input = { action: 'send', id, conversation, operationId: randomUUID(), text: 'only once' }
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(snapshot.peer.expiresAt - 1000)
  let dropped = false
  vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const reply = await receive(socket, raw)
    if (reply.operation.endsWith('/request/response')) {
      if (action === 'receipt' && !dropped) {
        dropped = true
        throw Error('Simulate losing the first receipt')
      }
      clock.mockReturnValue(snapshot.peer.expiresAt)
    }
    return reply
  })
  if (action === 'receipt') expect(await a.command(input)).toMatchObject({ state: 'unknown' })
  const reply = await a.command(action === 'send' ? input : { action, id, operationId: input.operationId })
  expect(reply).toMatchObject({ state: 'accepted', operationId: input.operationId, runId: expect.any(String) })
  expect((await b.inventory()).received).toMatchObject([{ state: 'accepted', runId: reply.runId }])
  const inventory = await a.inventory()
  expect(inventory.receipts).toEqual([reply])
  expect(inventory.peers[0]).toMatchObject({ state: 'expired', lastSeen: snapshot.peer.lastSeen })
  expect(await a.command(input, 409)).toEqual({ code: 'peer_expired' })
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_expired' })
  await a.restart()
  expect((await a.inventory()).receipts).toEqual([reply])
}, 30_000)

it('drops a signed view if a concurrent refresh has learned of revocation', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  await b.settle(b.send(conversation, 'private after revocation'))
  const { id } = await pair(a, b, [conversation], { history: true })
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  let withdrew = false
  vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const reply = await receive(socket, raw)
    if (reply.operation.endsWith('/request/response') && !withdrew) {
      withdrew = true
      await b.command({ action: 'revoke', id })
      expect((await a.command({ action: 'refresh', id })).peer.state).toBe('revoked')
    }
    return reply
  })
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_revoked' })
  expect((await a.inventory()).peers[0]?.state).toBe('revoked')
}, 30_000)

it.each(['provider', 'commit'] as const)('keeps a merge refusal distinct from an uncertain stop after %s failure', async failure => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { stop: true })
  b.model(async req => new Promise<string>((_resolve, reject) => {
    req.signal!.addEventListener('abort', () => reject(Error('Stopped')), { once: true })
  }))
  const runId = b.send(conversation, 'running')
  await b.wait(() => b.calls.length === 1)
  const stop = { action: 'stop', id, conversation, runId, operationId: randomUUID() }
  const { store } = b.runtime
  const ticketId = randomUUID()
  const { discussion } = store.get<{ discussion: string }>('chat-conversation', conversation)!
  const { triggerId } = store.get<{ triggerId: string }>('chat-run', runId)!
  store.put('worker-assignment', ticketId, { ticketId, discussion, parentTrigger: triggerId, workerId: 'fixture' })
  store.put('run', ticketId, { phase: 'merging' })
  const rejected = await a.command(stop)
  expect(rejected).toMatchObject({ state: 'rejected', issue: 'peer_busy' })
  expect(store.get<{ cancelRequested?: boolean }>('chat-run', runId)?.cancelRequested).toBeFalsy()
  expect(b.state(runId)?.state).toBe('running')
  store.put('run', ticketId, { phase: 'idle' })
  const later = { ...stop, operationId: randomUUID() }
  if (failure === 'provider') {
    // The same error after cancellation was admitted is not a preflight refusal.
    vi.spyOn(b.runtime.direct, 'cancel').mockRejectedValueOnce(new ChatError('merge_in_progress', 'After admission'))
  } else {
    store.db.exec("CREATE TEMP TRIGGER fail_stop BEFORE UPDATE OF body ON records " +
      "WHEN NEW.kind='roppo-peer-receipt' AND json_extract(NEW.body,'$.receipt.state')='stopped' " +
      "BEGIN SELECT RAISE(ABORT,'Fixture receipt write failed'); END")
  }
  expect(await a.command(later)).toMatchObject({ state: 'unknown' })
  const interrupted = store.get<{ cancelRequested?: boolean; cancelled?: boolean }>('chat-run', runId)
  expect(interrupted?.cancelRequested).toBe(true)
  expect(interrupted?.cancelled).toBeFalsy()
  if (failure === 'commit') store.db.exec('DROP TRIGGER fail_stop')
  await b.runtime.chat.cancel(conversation, b.owner, runId)
  expect(b.state(runId)?.state).toBe('cancelled')
  await b.restart()
  expect(await a.command(stop)).toEqual(rejected)
  expect(b.runtime.peers.receipts.lookup('received', b.owner, id, stop.operationId, false))
    .toMatchObject({ state: 'rejected', issue: 'peer_busy' })
  expect(await a.command({ action: 'receipt', id, operationId: later.operationId })).toMatchObject({ state: 'unknown' })
  expect((await b.inventory()).received).toHaveLength(2)
}, 30_000)

it('reports the send gate for older background work even when the latest reply completed', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send: true })
  const first = b.send(conversation, 'first')
  await b.settle(first)
  const second = b.send(conversation, 'second')
  await b.settle(second)
  const view = { action: 'view', id, conversation }
  b.runtime.store.jobState('direct:' + first, 'background')
  const busy = await a.command(view)
  expect(busy.run).toMatchObject({ id: second, state: 'completed' })
  expect(busy).toMatchObject({ canSend: false, sendIssue: 'peer_busy' })
  const write = { ...view, action: 'send', operationId: randomUUID(), text: 'wait' }
  expect(await a.command(write)).toMatchObject({ state: 'rejected', issue: busy.sendIssue })
  b.runtime.store.jobState('direct:' + first, 'done')
  const ready = await a.command(view)
  expect(ready.canSend).toBe(true)
  expect(ready.sendIssue).toBeUndefined()
  expect(await a.command(write)).toMatchObject({ state: 'rejected', issue: 'peer_busy' })
  b.runtime.chat.setApprovalMode(b.owner, 'full')
  expect(await a.command(view)).toMatchObject({ canSend: false, sendIssue: 'peer_approval_required' })
  expect(await a.command({ ...write, operationId: randomUUID() }))
    .toMatchObject({ state: 'rejected', issue: 'peer_approval_required' })
  expect(b.calls).toHaveLength(2)
}, 30_000)

it('keeps older unknown outgoing operations discoverable without including another owner', async () => {
  const a = await fixture(), id = randomUUID(), conversation = randomUUID()
  const receipts = a.runtime.peers.receipts
  const revision = randomUUID()
  const reserve = (owner: string) => {
    const command = { action: 'send' as const, operationId: randomUUID(), conversation, text: 'test' }
    const receipt = receipts.reserve(owner, id, command, false)
    receipts.begin(owner, id, command, revision)
    return receipt
  }
  const pending = reserve(a.owner)
  reserve('other')
  for (let i = 0; i < 51; i++) {
    const current = reserve(a.owner)
    receipts.acknowledge(a.owner, current, { ...current, state: 'rejected', issue: 'peer_busy' })
  }
  const list = (await a.inventory()).receipts
  expect(list).toHaveLength(51)
  expect(list.filter(row => row.state === 'unknown')).toEqual([pending])
  expect(list.at(-1)).toEqual(pending)
  const selector = { action:'receipt_history', direction:'sent', id }
  const first = await a.command(selector)
  expect(first.receipts).toHaveLength(30)
  const resolved = receipts.acknowledge(a.owner, pending, { ...pending, state: 'rejected', issue: 'peer_busy' })
  const second = await a.command({ ...selector, before:first.next })
  expect(second.receipts).toHaveLength(22)
  expect(second.next).toBeUndefined()
  const all = [...first.receipts, ...second.receipts]
  expect(new Set(all.map(item => item.operationId)).size).toBe(52)
  expect(all.at(-1)).toEqual(resolved)
  expect(await a.command({ ...selector, operationId:pending.operationId })).toEqual({ receipts:[resolved] })
  expect(await a.command({ ...selector, id:randomUUID() })).toEqual({ receipts:[] })
  expect(await a.command({ ...selector, direction:'received' })).toEqual({ receipts:[] })
  expect(await a.command({ ...selector, owner:'other' }, 400)).toEqual({ code:'peer_invalid' })
  expect(await a.command({ ...selector, before:1.5 }, 400)).toEqual({ code:'peer_invalid' })
  expect((await a.inventory()).receipts).toHaveLength(50)
  expect(receipts.lookup('sent', a.owner, id, pending.operationId, false)).toEqual(resolved)
}, 30_000)

it.each(['direct', 'team'] as const)('reconciles the exact %s stop after a mismatched signed response and restart', async mode => {
  const a = await fixture(), b = await fixture('host'), conversation = b.create(false, mode)
  const { id } = await pair(a, b, [conversation], { stop: true })
  b.model(async req => new Promise<string>((_resolve, reject) => {
    req.signal!.addEventListener('abort', () => reject(Error('Stopped')), { once: true })
  }))
  const runId = b.send(conversation, 'running')
  await b.wait(() => b.calls.length === 1)
  const stop = { action: 'stop', id, conversation, runId, operationId: randomUUID() }
  const journal = b.runtime.peers.receipts
  const apply = journal.apply.bind(journal)
  vi.spyOn(journal, 'apply').mockImplementationOnce(async (...args) => ({
    ...await apply(...args), runId: 'unrelated-run',
  }))
  const cancel = vi.spyOn(b.runtime.chat, 'cancel')
  const unknown = await a.command(stop)
  expect(unknown).toMatchObject({ runId, state: 'unknown' })
  expect((await a.inventory()).receipts).toEqual([unknown])
  expect(await a.command(stop)).toEqual(unknown)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect((await b.inventory()).received).toMatchObject([{ state: 'stopped', runId }])
  await b.restart()
  const handle = { id, operationId: stop.operationId }
  const recovered = await a.command({ action: 'receipt', ...handle })
  const exported = await b.command({ action: 'export_receipt', ...handle })
  expect(await a.command({ action: 'import_receipt', ...handle, ...exported })).toEqual(recovered)
  expect(recovered).toMatchObject({ state: 'stopped', runId, operationId: stop.operationId })
  expect(await a.command(stop)).toEqual(recovered)
  expect(b.runtime.store.get('chat-run', runId)).toMatchObject({ cancelled: true })
}, 30_000)

it.each([false, true])('clears chat content without losing device controls or replay protection (sent %s)', async send => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send, history:true })
  const text = '消息内容只属于被清理的会话', operationId = randomUUID()
  const command = { action:'send', id, conversation, operationId, text }
  const runId = send ? (await a.command(command)).runId : b.send(conversation, text)
  await b.settle(runId)
  expect(JSON.stringify(await a.command({ action:'view', id, conversation }))).toContain(text)
  const operation = { operationId:randomUUID() }
  for (const restart of [false,true]) {
    if (restart) await b.restart()
    expect((await b.request('/api/chat/reset', operation)).status).toBe(202)
    if (restart) b.create()
    const inventory = await b.inventory()
    expect(inventory.grants).toMatchObject([{ id }])
    expect(inventory.conversations.some(c => c.id === conversation)).toBe(false)
    expect(JSON.stringify(inventory)).not.toContain(text)
    expect(JSON.stringify(b.runtime.store.list('chat-message'))).not.toContain(text)
    expect(await a.command({ action:'view', id, conversation }, 409)).toMatchObject({code:'peer_conversation_unavailable'})
    expect(await a.command({ action:'refresh', id })).toMatchObject({conversations:[], unavailable:1})
    if (send) {
      expect(inventory.received).toMatchObject([{state:'accepted',operationId,runId}])
      expect(b.runtime.peers.receipts.lookup('received', b.owner, id, operationId, false)).toMatchObject({state:'accepted',runId})
      expect(await a.command(command)).toMatchObject({operationId,runId,state:'accepted'})
    }
  }
  if (send) expect(await a.command({...command, operationId:randomUUID()}))
    .toMatchObject({state:'rejected',issue:'peer_conversation_unavailable'})
  expect(await b.command({ action:'revoke', id })).toMatchObject({state:'revoked'})
  expect(await a.command({ action:'refresh', id })).toMatchObject({peer:{state:'revoked'}})
  expect(b.calls).toHaveLength(1)
}, 35_000)

it('treats legacy owner-only device tombstones as unavailable and never replaces an erased receipt', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], {send:true})
  const command = { action:'send', id, conversation, operationId:randomUUID(), text:'only once' }
  const receipt = await a.command(command)
  await b.settle(receipt.runId)
  const erase = (host: Host, kind: string) => {
    const row = host.runtime.store.db.prepare('SELECT id,body FROM records WHERE kind=?').get(kind)!
    host.runtime.store.put(kind, String(row.id), {owner:host.owner,digest:JSON.parse(String(row.body)).digest})
  }
  erase(a, 'roppo-peer-receipt')
  expect(await a.command(command, 409)).toMatchObject({code:'peer_receipt_unknown'})
  erase(b, 'roppo-peer-grant')
  expect((await b.inventory()).grants).toEqual([])
  expect(await a.command({action:'view',id,conversation},409)).toMatchObject({code:'peer_unavailable'})
  erase(a, 'roppo-peer-link')
  expect((await a.inventory()).peers).toEqual([])
  expect((await pair(a,b,[conversation])).snapshot.conversations).toHaveLength(1)
  expect(b.calls).toHaveLength(1)
}, 30_000)

it('reconciles an agent receipt at expiry without returning it to the expired agent', async () => {
  const a = await fixture(),
    b = await fixture(),
    local = a.create(),
    conversation = b.create()
  const { id, snapshot } = await pair(a, b, [conversation], { send: true, agent: true }, true)
  const tool = 'roppo_remote'
  let run = '',
    proof: { success: boolean } | undefined
  const permission = () =>
    a.runtime.permissions.forChat(local).find((item) => item.tool === tool && item.actor.runId === run)
  let drop = true,
    query = false
  const original = b.runtime.peers.receive.bind(b.runtime.peers)
  const clock = vi.spyOn(Date, 'now')
  a.model(async (request) => {
    await request.onTool!(tool, { action: 'send', peerId: id, conversation, text: 'real authorization' }, 'send')
    if (permission()?.phase === 'uncertain') {
      query = true
      clock.mockReturnValue(snapshot.peer.expiresAt - 1000)
      proof = await request.onTool!(
        tool,
        { action: 'receipt', peerId: id, operationId: permission()!.args.operationId },
        'query',
      )
    }
    return 'done'
  })
  run = a.send(local, 'test receipt')
  await a.wait(() => !!permission())
  vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const reply = await original(socket, raw)
    if (reply.operation.endsWith('/request/response')) {
      if (drop) {
        drop = false
        throw Error('First response interrupted after commit')
      }
      if (query) clock.mockReturnValue(snapshot.peer.expiresAt)
    }
    return reply
  })
  const ack = await a.request('/api/chat/conversations/' + local + '/approvals', {
    id: permission()!.id,
    value: 'accept',
  })
  await a.settle(run)
  const action = permission()!
  const item = a.runtime.chat.workCenter(a.owner, { view: 'approvals' }).items[0]
  const detail = a.runtime.chat.workDetail(local, a.owner, 'decision', action.id)
  const inventory = await a.inventory()
  await a.restart()

  expect(ack.status).toBe(200)
  expect(drop).toBe(false)
  expect(query).toBe(true)
  expect(proof?.success).toBe(false)
  expect(inventory.receipts).toMatchObject([{ state: 'accepted', agent: true }])
  expect(inventory.peers[0]?.state).toBe('expired')
  expect(detail).toMatchObject({ peer: { state: 'accepted' } })
  expect(item).toMatchObject({ id: action.id, state: 'approved', execution: 'remote_accepted' })
  expect(action.phase).toBe('complete')
  expect(permission()?.phase).toBe('complete')
  expect((await b.inventory()).received).toHaveLength(1)
}, 60_000)

it.each(['controller', 'target'])(
  'invalidates a pairing after an older %s cleared all sessions while offline',
  async (side) => {
    const a = await fixture(),
      b = await fixture(),
      conversation = b.create()
    const { id } = await pair(a, b, [conversation])
    const host = side === 'target' ? b : a
    const read = { action: 'view', id, conversation }
    // A normal sign-out on this host is local to one browser session.
    expect((await host.request('/account/logout', {})).status).toBe(200)
    await host.login()
    await host.restart()
    expect((await a.command(read)).conversation.id).toBe(conversation)
    const account = join(host.config.stateDir, 'personal-account.json')
    await host.restart(async () => {
      // An older release understands the account file, but not the peer epoch.
      const previous = JSON.parse(readFileSync(account, 'utf8'))
      writeFileSync(account, JSON.stringify({ ...previous, sessions: [] }))
    })
    await host.login()
    const inventory = await host.inventory()
    expect((side === 'target' ? inventory.grants : inventory.peers)[0]?.state).toBe('unavailable')
    expect(await a.command(read, 409)).toMatchObject({ code: 'peer_unavailable' })
    await host.restart()
    expect(await a.command(read, 409)).toMatchObject({ code: 'peer_unavailable' })
    const replacement = await pair(a, b, [conversation])
    expect((await a.command({ ...read, id: replacement.id })).conversation.id).toBe(conversation)
  },
  45_000,
)

it('keeps local account login usable and blocks the old link when its epoch cannot be saved', async () => {
  const a = await fixture(),
    b = await fixture(),
    conversation = b.create()
  const { id } = await pair(a, b, [conversation])
  const original = b.runtime.store.get('settings', 'roppo-peer-epoch')
  b.runtime.store.db.exec(
    'CREATE TEMP TRIGGER fail_epoch BEFORE UPDATE OF body ON records ' +
      "WHEN NEW.kind='settings' AND NEW.id='roppo-peer-epoch' BEGIN SELECT RAISE(ABORT,'Fixture write failed'); END",
  )
  expect((await b.request('/account/logout-all', {})).status).toBe(200)
  await b.login()
  expect(b.runtime.store.get('settings', 'roppo-peer-epoch')).toEqual(original)
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect((await a.request(path, { action: 'view', id, conversation })).status).toBe(409)
  await b.restart()
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect(await a.command({ action: 'view', id, conversation }, 409)).toMatchObject({ code: 'peer_unavailable' })
}, 45_000)

it('recovers both refusal and acceptance after lost acknowledgements without reauthorizing forgotten peers', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const { id } = await pair(a, b, [conversation], { send:true })
  const original = b.runtime.peers.receive.bind(b.runtime.peers)
  const drops = vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const response = await original(socket, raw)
    if (response.operation.endsWith('/request/response')) throw Error('ack lost')
    return response
  })
  const first = { id, operationId:randomUUID() }
  const second = { id, operationId:randomUUID() }
  const text = 'company draft 742'
  expect(await a.command({ action:'send', ...first, conversation, text })).toMatchObject({state:'unknown'})
  const runId = (await b.inventory()).received[0]!.runId!
  await b.settle(runId)
  b.runtime.chat.setApprovalMode(b.owner, 'full')
  expect(await a.command({ action:'send', ...second, conversation, text })).toMatchObject({state:'unknown'})
  drops.mockRestore()
  await b.command({ action:'revoke', id })
  await a.command({ action:'forget', id })
  await b.restart()
  await a.restart()
  a.runtime.config.work.network = b.runtime.config.work.network = false

  const sent = { action:'receipt_history', direction:'sent' }
  expect(await a.command(sent)).toMatchObject({receipts:[{state:'unknown'}, {state:'unknown'}]})
  expect(await b.command({ ...sent, direction:'received' })).toMatchObject({
    receipts:[{state:'rejected', issue:'peer_approval_required'}, {state:'accepted', runId}],
  })
  const operation = { action:'export_receipt', ...first }
  const link = await b.command(operation) as { proof:string }
  const refused = await b.command({ action:'export_receipt', ...second }) as { proof:string }
  expect(await b.command({ ...operation, operationId:randomUUID() }, 409)).toEqual({code:'peer_receipt_unknown'})
  expect(await a.command(operation, 409)).toEqual({code:'peer_receipt_unknown'})
  expect((await b.request(path, operation, {cookie:''})).status).toBe(401)
  const [prefix, encoded] = link.proof.split('.')
  const evidence = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8'))
  expect(Object.keys(evidence).sort()).toEqual(['outcome','signature'])
  expect(evidence.outcome).toEqual({operationId:first.operationId, state:'accepted', runId})
  const input = { action:'import_receipt', ...first, ...link }
  expect(await a.command({ ...input, proof:'invalid' }, 400)).toEqual({code:'peer_invalid'})
  expect(await a.command({ ...input, ...second }, 409)).toEqual({code:'peer_operation_conflict'})
  expect((await a.request(path, input, {origin:b.host.url})).status).toBe(403)
  const different = { ...evidence, outcome:{...evidence.outcome, runId:'another-run'} }
  const altered = prefix + '.' + Buffer.from(JSON.stringify(different)).toString('base64url')
  expect(await a.command({ ...input, proof:altered }, 409)).toEqual({code:'peer_unverified'})
  expect(await a.command(sent)).toMatchObject({receipts:[{state:'unknown'}, {state:'unknown'}]})

  const receive = vi.spyOn(b.runtime.peers, 'receive')
  const settled = await a.command(input)
  expect(settled).toMatchObject({ ...first, state:'accepted', runId })
  expect(await a.command(input)).toEqual(settled)
  expect(await a.command({ action:'import_receipt', ...second, ...refused })).toMatchObject({
    ...second, state:'rejected', issue:'peer_approval_required',
  })
  expect(receive).not.toHaveBeenCalled()
  await a.restart()
  const inventory = await a.inventory()
  expect(inventory.peers).toEqual([])
  expect(inventory.receipts).toMatchObject([{state:'rejected'}, {state:'accepted', runId}])
  expect(JSON.stringify(await a.command(sent))).not.toMatch(/company draft|publicKey|privateKey|signature|responder|digest/)
  expect((await b.inventory()).grants[0]?.state).toBe('revoked')
  expect(b.calls).toHaveLength(1)
  expect(a.calls).toHaveLength(0)
}, 60_000)

it('returns a verified result when a late disconnect follows offline reconciliation', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const {id} = await pair(a, b, [conversation], {send:true})
  const handle = { id, operationId:randomUUID() }
  const original = b.runtime.peers.receive.bind(b.runtime.peers)
  const received: string[] = []
  vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const response = await original(socket, raw)
    if (response.operation.endsWith('/request/response')) {
      const proof = await b.command({action:'export_receipt', ...handle})
      const result = await a.command({action:'import_receipt', ...handle, ...proof})
      received.push(result.runId)
      throw Error('disconnected after local receipt check')
    }
    return response
  })
  const response = await a.command({action:'send', conversation, text:'one request', ...handle})
  expect(received).toHaveLength(1)
  expect(response).toMatchObject({...handle, state:'accepted', runId:received[0]})
  await b.settle(received[0]!)
  expect(b.calls).toHaveLength(1)
  expect((await b.inventory()).received).toHaveLength(1)
}, 60_000)
