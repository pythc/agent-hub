import { afterEach, expect, it, vi } from 'vitest'
import { executionSchema } from '../src/backend-config.ts'
import { teamMemory } from '../src/meko-memory.ts'
import { restrictedTool } from '../src/direct-execution-policy.ts'

const settings = {
  enabled: true,
  owner: 'operator',
  teamId: 'research',
  datapackId: 'pack',
  endpoint: 'http://127.0.0.1:7777/mcp',
  tokenEnv: 'MEKO_TEST_TOKEN',
}
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('requires opt-in, scoped settings and a safe endpoint', () => {
  const parse = (meko: unknown) => executionSchema.parse({ direct: { meko } }).direct?.meko
  expect(parse(undefined)).toBeUndefined()
  expect(parse({ ...settings, enabled: undefined })?.enabled).toBe(false)
  for (const endpoint of [
    'http://example.org/mcp',
    'https://user:pass@example.org',
    'https://example.org/?token=t',
  ])
    expect(() => parse({ ...settings, endpoint })).toThrow()
  expect(() => parse({ ...settings, datapackId: ' ' })).toThrow()
  expect(restrictedTool('team_memory', ['offline'])).toBe(true)
  expect(restrictedTool('team_memory', ['no_external_delivery'])).toBe(true)
})

function mockServer(reply: unknown, revoke?: () => void) {
  vi.stubEnv(settings.tokenEnv, 'client-secret')
  const calls: { name: string; arguments: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    if (init.method === 'GET') return new Response(null, { status: 405 })
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer client-secret')
    const { id, method, params } = JSON.parse(String(init.body))
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    let result
    if (method === 'initialize')
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'Meko', version: 'test' },
      }
    else if (method === 'tools/list')
      result = {
        tools: ['conversation_create', 'memory_add', 'memory_search'].map((name) => ({
          name,
          inputSchema: { type: 'object' },
        })),
      }
    else {
      calls.push(params)
      if (params.name === 'conversation_create') {
        revoke?.()
        result = { content: [{ type: 'text', text: '{"id":"conversation"}' }] }
      } else result = reply
    }
    return Response.json({ jsonrpc: '2.0', id, result })
  })
  return calls
}
const call = (action: string, guard = () => {}) =>
  teamMemory(settings, 'chat', 'lead', { action, text: 'public fact' }, AbortSignal.timeout(5000), guard)

it('pins the datapack, strips unrelated fields and limits matches', async () => {
  const results = Array.from({ length: 8 }, (_, i) => ({ id: String(i), memory: 'note', user_id: 'private' }))
  const calls = mockServer({ content: [], structuredContent: { result: JSON.stringify({ results }) } })
  const result = await call('search')
  expect(result.matches).toHaveLength(5)
  expect(result.matches?.[0]).toEqual({ id: '0', text: 'note' })
  expect(calls).toMatchObject([
    { name: 'conversation_create', arguments: { datapack_id: 'pack' } },
    {
      name: 'memory_search',
      arguments: { conversation_id: 'conversation', datapack_id: 'pack', query: 'public fact', limit: 5 },
    },
  ])
  await expect(
    teamMemory(
      settings,
      'chat',
      'lead',
      { action: 'save', text: 'x', datapack_id: 'other' },
      AbortSignal.timeout(5000),
      () => {},
    ),
  ).rejects.toThrow()
  expect(calls).toHaveLength(2)
})

it.each([
  { isError: true, content: [{ type: 'text', text: 'client-secret' }] },
  { isError: false, content: [{ type: 'text', text: '{"error":"denied","detail":"client-secret"}' }] },
  { content: [{ type: 'text', text: 'Error: invalid data' }] },
  { content: [{ type: 'text', text: '{"results":[]}' }] },
])('never confirms or retries an unsuccessful save', async (reply) => {
  const calls = mockServer(reply)
  await expect(call('save')).rejects.toThrow(/^Meko save unconfirmed\. Search before retrying\.$/)
  expect(calls.map((c) => c.name)).toEqual(['conversation_create', 'memory_add'])
})

it('rechecks the grant between creation and dispatch', async () => {
  let revoked = false
  const calls = mockServer({}, () => {
    revoked = true
  })
  await expect(
    call('save', () => {
      if (revoked) throw Error('revoked')
    }),
  ).rejects.toThrow('Meko unavailable')
  expect(calls.map((c) => c.name)).toEqual(['conversation_create'])
})
