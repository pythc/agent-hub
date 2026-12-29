import assert from 'node:assert/strict'
import test from 'node:test'
import { createHostedToolSurface, McpSessionPool } from '../dist/index.js'

test('fixed provider catalogs discover allowed actions and page exact Unicode schemas within the wire budget', async () => {
  const tools = Array.from({ length: 40 }, (_, i) => ({
    name: 'service_' + i,
    description: 'Action for record ' + i,
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'integer' } },
      additionalProperties: false,
    },
  }))
  tools[37].inputSchema.properties.id.description = '定位🚉'.repeat(650)
  const invoked = []
  const surface = createHostedToolSurface({
    tools,
    inline: ['service_0'],
    threshold: 20,
    maxCalls: 100,
    pageBytes: 640,
    codeMode: true,
    read: (name) => name !== 'service_38',
    invoke: async (name, args, id) => {
      invoked.push({ name, args, id })
      return { ok: true, value: args.id }
    },
    text: (value, ok) => ({ ok, value }),
    programInput: (result) => result,
  })
  const names = surface.tools.map((t) => t.name)
  assert.deepEqual(names, [
    'service_0',
    'tool_search',
    'tool_read',
    'tool_write',
    'tool_describe',
    'code_mode',
  ])
  const matches = JSON.parse((await surface.call('tool_search', { query: 'service_37' }, 'search')).value)
  assert.equal(matches[0].name, 'service_37')
  assert.ok(matches.length <= 3)
  assert.ok(matches.every((m) => !('inputSchema' in m)))
  let definition = '',
    offset = 0
  do {
    const result = await surface.call('tool_describe', { name: 'service_37', offset }, 'page-' + offset)
    assert.ok(result.ok)
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 640)
    const page = JSON.parse(result.value)
    assert.equal(page.offset, offset)
    definition += page.text
    offset = page.nextOffset
  } while (offset !== null)
  assert.deepEqual(JSON.parse(definition), tools[37])
  assert.equal((await surface.call('service_37', { id: 1 }, 'unoffered')).ok, false)
  assert.equal((await surface.call('tool_read', { name: 'service_38', args: { id: 1 } }, 'wrong')).ok, false)
  assert.equal(
    (await surface.call('tool_write', { name: 'service_38', args: { id: 'bad' } }, 'schema')).ok,
    false,
  )
  await surface.call('tool_write', { name: 'service_38', args: { id: 42 } }, 'valid')
  assert.deepEqual(invoked, [{ name: 'service_38', args: { id: 42 }, id: 'valid' }])
})

test('compatibility aliases stay local to validation and out of tool descriptions', async () => {
  const schema = { type: 'object', properties: { count: { type: 'integer' } }, additionalProperties: false }
  const tool = { name: 'take', description: 'Take records', inputSchema: schema }
  const surface = createHostedToolSurface({
    tools: [tool], inline: ['take'], threshold: 20, maxCalls: 5, pageBytes: 2048, codeMode: false,
    modelSchemas: new Map([['take', schema]]),
    validationSchemas: new Map([['take', { ...schema, properties: { ...schema.properties, legacy: { type: 'integer' } } }]]),
    read: () => true,
    invoke: async (_name, value) => ({ ok: true, value }),
    text: (value, ok) => ({ ok, value }),
    programInput: (result) => result,
  })
  assert.deepEqual(surface.tools[0], tool)
  assert.deepEqual(JSON.parse((await surface.call('tool_describe', { name: 'take' }, 'describe')).value), tool)
  assert.deepEqual(await surface.call('take', { legacy: 12 }, 'old'), { ok: true, value: { legacy: 12 } })
  assert.equal((await surface.call('take', { legacy: true }, 'invalid')).ok, false)
})

test('a program and each nested business call consume the same activation budget', async () => {
  const names = []
  const surface = createHostedToolSurface({
    tools: [{ name: 'fetch_item', description: 'Fetch', inputSchema: { type: 'object' } }],
    inline: [],
    threshold: 20,
    maxCalls: 2,
    pageBytes: 1024,
    codeMode: true,
    read: () => true,
    text: (value, ok) => ({ ok, value }),
    programInput: (result) => result,
    invoke: async (name, _args, id) => {
      names.push(id)
      return { ok: true, value: name }
    },
  })
  const result = await surface.call(
    'code_mode',
    { source: 'await tools.fetch_item({}); return await tools.fetch_item({});' },
    'batch',
  )
  assert.equal(result.ok, false)
  assert.deepEqual(names, ['batch:code:1'])
  assert.equal((await surface.call('fetch_item', {}, 'extra')).ok, false)
})

test('a cancelled waiter cannot close a shared MCP handshake and a replaced generation cannot escape', async () => {
  const pool = new McpSessionPool()
  const requests = []
  const open = (signal) => new Promise((resolve) => requests.push({ signal, resolve }))
  const a = new AbortController(),
    b = new AbortController()
  const first = pool.get('docs', 'one', open, a.signal)
  const second = pool.get('docs', 'one', open, b.signal)
  a.abort()
  await assert.rejects(first)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].signal.aborted, false)
  const updated = pool.get('docs', 'two', open, b.signal)
  assert.equal(requests[0].signal.aborted, true)
  let closed = 0
  const old = {
    isCurrent: () => true,
    close: async () => {
      closed++
    },
  }
  const current = { ...old }
  requests[0].resolve(old)
  requests[1].resolve(current)
  await assert.rejects(second)
  assert.equal(await updated, current)
  await pool.close()
  assert.equal(closed, 2)
})

test('queued tool calls run under the submitting task context', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks')
  const { ToolDispatch } = await import('../dist/tools/dispatch.js')
  const context = new AsyncLocalStorage(),
    dispatch = new ToolDispatch()
  let release
  const barrier = new Promise((resolve) => {
    release = resolve
  })
  const one = context.run('first', () =>
    dispatch.run(false, async () => {
      await barrier
      return context.getStore()
    }),
  )
  const two = context.run('second', () => dispatch.run(false, () => context.getStore()))
  release()
  assert.deepEqual(await Promise.all([one, two]), ['first', 'second'])
})

test('Codex search loads parameters only on demand, keeps routes fixed and obeys the current grants', async () => {
  const { ToolSearchCache } = await import('../dist/index.js')
  const searchCache = new ToolSearchCache()
  const create = (tools, pageBytes = 3072, toolDiscovery = 'codex') => createHostedToolSurface({
    tools, searchCache, toolDiscovery, pageBytes, inline: [], threshold: 0, codeMode: false,
    maxCalls: 30, read: () => true, text: (value, ok) => ({value, ok}),
    invoke: async (name) => ({ok:true, value:name}), programInput: async () => null,
  })
  const old = { name: 'library_lookup', description: '借阅查询', inputSchema: { type:'object', required:['title'], properties:{title:{type:'string'}} } }
  const current = { ...old, inputSchema:{ type:'object', properties:{ author:{type:'string'} } } }
  const search = async (surface,query) => JSON.parse((await surface.call('tool_search', { query }, 's')).value)
  const one = create([old])
  const fixed = JSON.stringify(one.tools)
  assert.equal(searchCache.cached, undefined)
  assert.deepEqual((await search(one,'借阅'))[0].inputSchema,old.inputSchema)
  const first = searchCache.cached
  assert.ok(first)
  await search(create([structuredClone(old)]),'library_lookup')
  assert.equal(searchCache.cached,first)
  assert.equal(JSON.stringify(one.tools),fixed)
  assert.deepEqual((await search(create([current]),'借阅'))[0].inputSchema,current.inputSchema)
  assert.notEqual(searchCache.cached,first)
  const next = create([{ ...old, name:'new_tool', description:'其他操作' }])
  assert.deepEqual(await search(next,'library_lookup'),[])
  assert.equal((await next.call('tool_read',{name:'library_lookup',args:{title:'x'}},'x')).ok,false)
  assert.equal((await search(create([old],3072,'off'),'借阅'))[0].inputSchema,undefined)
  const large = { ...old, inputSchema:{type:'object',description:'🧭'.repeat(5000)} }
  const capped = create([large])
  assert.equal((await search(capped,'借阅'))[0].inputSchema,undefined)
  assert.equal((await capped.call('tool_describe',{name:large.name},'desc')).ok,true)
})
