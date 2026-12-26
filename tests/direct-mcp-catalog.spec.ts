import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatConversation } from '../src/chat.ts'
import { Runtime } from '../src/runtime.ts'
import { configSchema } from '../src/config.ts'
import { DirectMcpCatalog } from '../src/direct-mcp-catalog.ts'
import type { ToolResult } from '../src/chat-permissions.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
})
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'catalog-'))
  const config = configSchema.parse({
    stateDir: join(cwd, 'state'),
    work: { sandboxDriver: 'disabled' },
    port: 0,
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['owner'] }],
    mcpCatalog: {
      archive: {
        label: 'Experiment archive',
        transport: { kind: 'stdio', command: 'never-start-me', args: ['private-path'] },
        allowedTools: ['read', 'write', 'private'],
        readOnlyTools: ['read', 'private'],
        assistantReadTools: ['read'],
      },
    },
  })
  const h = new Runtime(config, {
    model: {
      async run() {
        throw Error('unexpected inference')
      },
    },
  })
  cleanup.push(async () => {
    await h.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const chat = h.store.get<ChatConversation>('chat-conversation', h.chat.create('owner', undefined, 'direct').id)!
  const ctx = { chat, run: 'run' }
  const store = new DirectMcpCatalog(h)
  const act = (action: string, options: object = {}, actor: Parameters<typeof store.search>[0] = ctx) =>
    store.manage(
      () => actor,
      { server: 'archive', action, ...options },
      (_, __, apply) => apply(),
      new AbortController().signal,
    )
  return { h, store, ctx, act, cwd }
}
it('keeps catalog inspection static and removes grants on disable, deletion, manifest change or identity change', async () => {
  const { store, h, ctx, act } = fixture()
  const inspect = JSON.stringify(store.search(ctx, { server: 'archive' }))
  expect(inspect).toContain('write')
  expect(inspect).not.toContain('private-path')
  expect(store.connections(ctx)).toEqual([])
  await act('install', { tools: ['read'] })
  expect(new DirectMcpCatalog(h).access({ ...ctx, run: 'next' }, 'archive')?.allowedTools).toEqual(['read'])
  expect(store.connections({ ...ctx, chat: { ...ctx.chat, id: 'other' } })).toEqual([])
  await act('disable')
  expect(store.connections(ctx)).toEqual([])
  await act('enable')
  expect(store.connections(ctx)).toEqual(['catalog:archive'])
  await act('remove')
  expect(store.connections(ctx)).toEqual([])
  await act('install')
  h.config.mcpCatalog!.archive!.label = 'replacement'
  expect(store.connections(ctx)).toEqual([])
})
it('isolates agent, session, project and team and intersects assistant read policy', async () => {
  const { store, ctx, act, cwd } = fixture()
  const alice = { ...ctx, assistant: 'alice' },
    bob = { ...ctx, assistant: 'bob' }
  await act('install', { scope: 'agent' }, alice)
  expect(store.connections(ctx)).toEqual([])
  expect(store.connections(bob)).toEqual([])
  await expect(act('share', { tools: ['private'] }, alice)).rejects.toThrow('outside')
  await act('share', { scope: 'session' }, alice)
  expect(store.access(bob, 'archive')?.allowedTools).toEqual(['read'])
  await expect(act('share', { scope: 'project' })).rejects.toThrow('Scope')
  const project = { ...ctx, chat: { ...ctx.chat, project: cwd }, team: 'alpha' }
  const other = { ...project, chat: { ...project.chat, id: 'different' } }
  await act('install', { scope: 'team' }, project)
  expect(store.connections(other)).toHaveLength(1)
  expect(store.connections({ ...other, team: 'beta' })).toEqual([])
  await act('install', { scope: 'project' }, project)
  expect(store.connections({ ...other, team: 'beta' })).toHaveLength(1)
  for (const patch of [{ owner: 'other' }, { sourceId: 'other' }, { actor: 'other' }, { project: '/other' }])
    expect(store.connections({ ...other, chat: { ...other.chat, ...patch } })).toEqual([])
  expect(store.access({ ...project, assistant: 'child' }, 'archive')?.allowedTools).toEqual(['read'])
})
it('recommendations convey no grant and sharing only transfers the approved subset to the named recipient', async () => {
  const { store, h, ctx, act } = fixture()
  const target = h.chat.createNamedRoppo('owner', { name: 'Peer', systemPrompt: '' }).id
  const peer = { ...ctx, chat: h.store.get<ChatConversation>('chat-conversation', target)! }
  await act('install', { scope: 'agent', tools: ['read'] })
  await act('recommend', { target })
  expect(JSON.stringify(store.search(peer, {}))).toContain('recommended')
  expect(store.connections(peer)).toEqual([])
  await expect(act('share', { target, tools: ['write'] })).rejects.toThrow()
  await act('share', { target })
  expect(store.access(peer, 'archive')?.allowedTools).toEqual(['read'])
  h.store.put('chat-conversation', target, { ...peer.chat, owner: 'stranger' })
  await expect(act('share', { target })).rejects.toThrow('owner')
})
it('coalesces identical pending proposals and rejects stale approvals', async () => {
  const { store, ctx, h, act } = fixture()
  let approvals = 0,
    release!: () => void
  const pending = new Promise<void>((ok) => {
    release = ok
  })
  const request = (assistant: string) =>
    store.manage(
      () => ({ ...ctx, assistant }),
      { server: 'archive', action: 'install' },
      async (_, __, apply) => {
        approvals++
        await pending
        return apply()
      },
      new AbortController().signal,
    )
  const one = request('a'),
    two = request('b')
  expect(approvals).toBe(1)
  expect(store.connections(ctx)).toEqual([])
  release()
  expect((await Promise.all([one, two])).every((r) => r.success)).toBe(true)
  const stale = (change: () => Promise<unknown>) =>
    store.manage(
      () => ctx,
      { server: 'archive', action: 'disable' },
      async (_, __, apply) => {
        await change()
        return apply()
      },
      new AbortController().signal,
    )
  await expect(stale(() => act('remove'))).rejects.toThrow('Concurrent')
  await act('install')
  await expect(
    stale(async () => {
      h.config.mcpCatalog!.archive!.label = 'changed'
    }),
  ).rejects.toThrow('changed')
})
it('does not grant, retry or forward a private denial to a waiting sibling', async () => {
  const { store, ctx } = fixture()
  const deny = async (): Promise<ToolResult> => ({
    success: false,
    permission: 'denied',
    contentItems: [{ type: 'inputText', text: 'private denial' }],
  })
  const request = (assistant: string) =>
    store.manage(
      () => ({ ...ctx, assistant }),
      { server: 'archive', action: 'install' },
      deny,
      new AbortController().signal,
    )
  const [, other] = await Promise.all([request('a'), request('b')])
  expect(other.permission).toBe('denied')
  expect(JSON.stringify(other)).not.toContain('private denial')
  expect(store.connections(ctx)).toEqual([])
})
it('does not disclose credential references and requires a fresh approval after a rotation', async () => {
  const { h, store, ctx, act } = fixture()
  const def = h.config.mcpCatalog!.archive!
  const ref = 'ROPPO_MCP_CATALOG_TEST_CREDENTIAL'
  def.transport = { kind: 'http', url: 'https://example.invalid/private', headerEnv: { Authorization: ref } }
  expect(JSON.stringify(store.search(ctx, { server: 'archive' }))).not.toContain(ref)
  await expect(act('install')).rejects.toThrow('Missing host credentials')
  try {
    process.env[ref] = 'synthetic-example'
    await act('install')
    expect(store.connections(ctx)).toHaveLength(1)
    process.env[ref] = 'changed'
    expect(store.connections(ctx)).toEqual([])
  } finally {
    delete process.env[ref]
  }
})
it('checks team template revision and closes access when task networking is disabled', async () => {
  const { h, store, ctx, act } = fixture()
  const team = { ...ctx, team: 'reviewers', teamRevision: 'initial' }
  await act('install', { scope: 'team' }, team)
  expect(store.connections(team)).toHaveLength(1)
  expect(store.connections({ ...team, teamRevision: 'new' })).toEqual([])
  h.config.work.network = false
  expect(store.connections(team)).toEqual([])
})
it('cancels waiting peers independently of the approved request', async () => {
  const { store, ctx } = fixture()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const request = (assistant: string, signal: AbortSignal) =>
    store.manage(
      () => ({ ...ctx, assistant }),
      { server: 'archive', action: 'install' },
      async (_, __, apply) => {
        await pending
        return apply()
      },
      signal,
    )
  const controller = new AbortController()
  const first = request('first', new AbortController().signal)
  const second = request('second', controller.signal)
  controller.abort(Error('stopped'))
  await expect(second).rejects.toThrow('stopped')
  release()
  expect((await first).success).toBe(true)
})

it('keeps a private parent grant out of pinned assistant reads until shared', async () => {
  const { store, ctx, act } = fixture()
  await act('install', { scope: 'agent' })
  expect(store.access(ctx, 'archive')?.assistantReadTools).toEqual([])
  expect(store.access({ ...ctx, assistant: 'reader' }, 'archive')).toBeUndefined()
  await act('share', { scope: 'session', tools: ['read'] })
  expect(store.access(ctx, 'archive')?.assistantReadTools).toEqual(['read'])
  await act('disable', { scope: 'session' })
  expect(store.access(ctx, 'archive')?.assistantReadTools).toEqual([])
  expect(store.access(ctx, 'archive')?.allowedTools).toContain('read')
})
