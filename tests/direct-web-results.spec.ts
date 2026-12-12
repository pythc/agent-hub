import { describe, expect, it } from 'vitest'
import { operationResult, type ToolResult } from '../src/chat-permissions.ts'
import { contextProjection, recall } from '../src/backends/context.ts'
import { responsesInstructions } from '../src/backends/direct-instructions.ts'
import { directAssistantInstructions } from '../src/direct-instructions.ts'
import { withTeamPrompt, type TeamNode } from '../src/direct-team-template.ts'
import { withDirectToolSurface } from '../src/direct-tool-surface.ts'
import { webEvidenceKind } from '../src/direct-web-results.ts'
import { messageInput } from '../src/direct-assistant-tools.ts'
import { recordWebActivity } from '../src/web-activity.ts'
import type { ModelRequest } from '../src/model.ts'

const base: ModelRequest = {
  cwd: '/',
  managed: true,
  directTurn: true,
  instructions: directAssistantInstructions + ' Current grants.',
  input: 'CURRENT_TASK',
  schema: {},
}
const wrap = (value: unknown): ToolResult => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(value) }],
})
const search = (n = 5000) => ({
  queries: [
    { query: 'primary record', status: 'ok' },
    { query: 'other', status: 'failed' },
  ],
  candidates: [
    {
      url: 'https://archive.example/item',
      title: '公报',
      snippet: 'a'.repeat(119) + '🌱' + 'b'.repeat(n),
      engines: ['a'],
      queries: [0],
    },
  ],
})
function fixture(
  raw: ToolResult,
  tool = 'web_search',
  connection = 'web-search',
  budget = 64 * 1024,
  name = 'direct_connector_read',
) {
  const saved: ToolResult[] = [],
    inputs: unknown[] = []
  const req = withDirectToolSurface({
    ...base,
    directCodeMode: true,
    contextBudget: { toolReserveBytes: budget, maxBytes: 200000, outputReserveBytes: 5000 },
    tools: [
      {
        type: 'function',
        name,
        description: 'Read',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
    ],
    retainToolResult: (id, r) => {
      saved.push(r as ToolResult)
      return id
    },
    onTool: async (_, args) => {
      inputs.push(args)
      recordWebActivity(connection, tool, raw)
      return operationResult(raw)
    },
  })
  const call = async (args = {}) => req.onTool!(name, args, 'c1')
  return { req, call, inputs, saved }
}
const value = (r: ToolResult) => JSON.parse(r.contentItems[0]!.text!)

describe('Direct web observations', () => {
  it.each(['direct_connector_read', 'connector_tool_call'])(
    'delivers exact authorized %s results and retains once',
    async (name) => {
      const raw = wrap(search())
      const f = fixture(raw, 'web_search', 'web-search', 65536, name)
      const r = await f.call()
      expect(r).toEqual(raw)
      expect(webEvidenceKind(r)).toBe('search')
      expect(f.saved).toEqual([raw])
      const pinned = await f.call({ webView: 'full' })
      expect(pinned).toEqual(raw)
      expect(webEvidenceKind(pinned)).toBeUndefined()
      expect(f.inputs).toEqual([{}, {}])
      expect((await f.call({ webView: 'bogus' })).success).toBe(false)
    },
  )
  it('keeps query failures and links, marks omitted fields, and does not split Unicode or modify the original', async () => {
    const data = search(18000),
      f = fixture(wrap(data))
    const shown = value(await f.call())
    expect(shown.candidates[0]).toEqual({
      url: data.candidates[0]!.url,
      title: '公报',
      snippet: 'a'.repeat(119) + '…',
      queries: [0],
    })
    expect(shown.queries).toEqual(data.queries)
    expect(shown.roppoOriginal).toMatchObject({ resource: 'model-tool-receipt/c1', reader: 'resource_read' })
    expect(value(f.saved[0]!)).toEqual(data)
    expect(value(await f.call({ webView: 'full' }))).toMatchObject({ status: 'retained' })
    expect(value(await fixture(wrap(search())).call({ webView: 'compact' }))).toHaveProperty('roppoOriginal')
  })
  it('never truncates a page, a citation or a negative result for the first view', async () => {
    const pages = [
      {
        url: 'https://archive.example',
        title: '表',
        paragraphs: [{ p: 3, text: '不含在线。'.repeat(462), cite: 'abc#3' }],
      },
      { source: 'https://other.example', error: '403' },
    ]
    const data = { pages },
      r = await fixture(wrap(data), 'web_read').call()
    expect(value(r)).toEqual(data)
    expect(webEvidenceKind(r)).toBe('read')
    const big = { pages: [...pages, ...pages] }
    expect(value(await fixture(wrap(big), 'web_read').call()).status).toBe('retained')
    expect(value(await fixture(wrap(data), 'web_read', 'web-search', 4096).call()).status).toBe('retained')
  })
  it('does not widen other grants, malformed results, mixed content, errors or programs', async () => {
    const raw = wrap(search())
    for (const f of [
      fixture(raw, 'web_search', 'other'),
      fixture(raw, 'other'),
      fixture(wrap({ candidates: search().candidates })),
      fixture({ ...raw, success: false }),
      fixture({ ...raw, contentItems: [...raw.contentItems, ...raw.contentItems] }),
    ]) {
      expect(value(await f.call()).status).toBe('retained')
    }
    const f = fixture(wrap(search(16000)))
    const out = await f.req.onTool!(
      'code_mode',
      {
        source:
          'const r=await tools.direct_connector_read({});return JSON.parse(r.contentItems[0].text).candidates[0].snippet.length',
      },
      'program',
    )
    expect(out.success).toBe(true)
    expect(out.contentItems[0]?.text).toContain('16121')
    expect(f.saved).toEqual([])
  })
})

function history(count: number, parallel = false) {
  const effects: Record<string, { webEvidence?: 'search' | 'read'; result: ToolResult }> = {}
  const messages: any[] = []
  for (let n = 0; n < count; n++) {
    const id = 'c' + n,
      result = wrap(search(5000 + n))
    effects[id] = { webEvidence: 'search', result }
    if (!parallel || n === 0) messages.push({ type: 'function_call', call_id: id })
    messages.push({
      type: 'function_call_output',
      call_id: id,
      output: [{ type: 'input_text', text: result.contentItems[0]!.text }],
    })
  }
  return { effects, messages, turns: [{ id: 't', wireStart: 0 }] }
}
const indexes = (messages: any[]) =>
  messages.filter((m) => m.output?.[0].text.includes('evidence_index')).map((m) => m.call_id)
it('advances the wire index in stable groups, only after first exposure; full recall is exact', () => {
  for (const [count, expected] of [
    [5, 0],
    [6, 4],
    [7, 4],
    [9, 4],
    [10, 8],
  ] as const) {
    const h = history(count),
      original = JSON.stringify(h)
    const result = contextProjection(h, 1e6, '', 'auto')
    expect(indexes(result.messages)).toEqual(Array.from({ length: expected }, (_, i) => 'c' + i))
    expect(JSON.stringify(h)).toEqual(original)
    expect(indexes(contextProjection(h, 1e6).messages)).toEqual([])
    expect(indexes(contextProjection(h, 1e6, '', 'full').messages)).toEqual([])
    expect(JSON.parse(value(recall(h, { callId: 'c0', limit: 16000 })).text)).toEqual(h.effects.c0!.result)
  }
  expect(indexes(contextProjection(history(10, true), 1e6, '', 'auto').messages)).toEqual([])
})
it('coalesces warm prefix changes, honors memory pressure and never expands a committed group on a cache miss', () => {
  const warm = (count: number) => {
    const h = history(count)
    Object.assign(h.effects.c5!, {webPrefixCached: true})
    return h
  }
  expect(indexes(contextProjection(warm(6), 1e6, '', 'auto').messages)).toHaveLength(0)
  expect(indexes(contextProjection(warm(9), 1e6, '', 'auto').messages)).toHaveLength(0)
  expect(indexes(contextProjection(warm(10), 1e6, '', 'auto').messages)).toHaveLength(8)
  expect(indexes(contextProjection(warm(11), 1e6, '', 'auto').messages)).toHaveLength(8)
  expect(indexes(contextProjection(warm(6), 24000, '', 'auto').messages)).toHaveLength(4)
  expect(indexes(contextProjection(warm(6), 24000, '', 'full').messages)).toHaveLength(0)
  const aged = warm(6)
  const responseStarts: number[] = []
  Object.assign(aged.turns[0]!, { responseStarts })
  for (let i = 0; i < 4; i++) {
    responseStarts.push(aged.messages.length)
    aged.messages.push({ role: 'assistant', content: 'Checking other sources' })
  }
  expect(indexes(contextProjection(aged, 1e6, '', 'auto').messages)).toHaveLength(4)
  const resumed = warm(6)
  resumed.turns.push({id:'followup',wireStart:resumed.messages.length})
  resumed.messages.push({role:'user',content:'Review the findings'})
  expect(indexes(contextProjection(resumed, 1e6, '', 'auto').messages)).toHaveLength(4)
  const paired = warm(10)
  Object.assign(paired.effects.c9!, {webPrefixCached: true})
  Object.assign(paired.turns[0]!, {responseStarts:[12,14,16,18]})
  expect(indexes(contextProjection(paired, 1e6, '', 'auto').messages)).toHaveLength(8)
})
it('focuses prior observations only and retains pinned details, role messages, citations and error pages', () => {
  const h = history(3)
  h.effects.c0!.webEvidence = 'read'
  const data = {
    pages: [
      {
        title: '表',
        url: 'https://archive.example',
        paragraphs: [
          { cite: 'a#3', p: 3, text: 'body'.repeat(2000) },
          { cite: 'a#4', p: 4, text: '仅限到馆' },
        ],
      },
      { url: 'https://a.example', error: '404' },
    ],
  }
  h.effects.c0!.result = wrap(data)
  h.messages[1].output[0].text = JSON.stringify(data)
  delete h.effects.c1!.webEvidence
  h.turns.push({ id: 'next', wireStart: 4 })
  h.messages.push({ role: 'assistant', content: 'Known report.' })
  const wire = contextProjection(h, 1e6, '', 'focused').messages
  expect(indexes(wire)).toEqual(['c0'])
  const index = JSON.parse(wire[1].output[0].text)
  expect(index.entries[0].paragraphs).toEqual([
    { p: 3, cite: 'a#3', omitted: true },
    { p: 4, cite: 'a#4', text: '仅限到馆' },
  ])
  expect(index.entries[1].error).toBe('404')
  expect(wire.at(-1)).toEqual(h.messages.at(-1))
  expect(messageInput.parse({ id: 'researcher', message: 'continue', history: 'full' })).toMatchObject({
    history: 'full',
  })
  expect(messageInput.safeParse({ list: true, history: 'focused' }).success).toBe(false)
  expect(messageInput.safeParse({ scope: 'peer', id: 'abc', message: 'resume', history: 'full' }).success).toBe(
    false,
  )
})
it('only moves stable host text on the verified Responses path, never mutable Todo, grants or refreshes', () => {
  const node: TeamNode = {
    id: 'a',
    description: 'Reader',
    instructions: 'ROLE_BODY',
    todo: [{ id: 'a', title: 'INITIAL_TASK' }],
    children: [],
  }
  const endpoint = 'https://api.openai.com/v1',
    model = 'gpt-6.2-sol'
  const initial = withTeamPrompt(base, node, undefined, true),
    resume = withTeamPrompt(base, node, { revision: 2, items: [] }, true)
  const layout = responsesInstructions(initial, model, endpoint, initial.instructions)!
  const next = responsesInstructions(resume, model, endpoint, resume.instructions)!
  expect(layout.developer).toEqual(next.developer)
  expect(JSON.stringify(layout.developer)).toContain('ROLE_BODY')
  expect(JSON.stringify(layout.developer)).not.toMatch(/INITIAL_TASK|CURRENT_TASK|Current grants|completed\)/)
  expect(layout.instructions).toContain('INITIAL_TASK')
  expect(layout.instructions).not.toContain('ROLE_BODY')
  expect(next.instructions).toContain('0/0 completed')
  expect(next.instructions).toContain('Current grants')
  expect(responsesInstructions(initial, model, endpoint, 'changed')).toBeUndefined()
  expect(responsesInstructions(initial, 'other', endpoint, initial.instructions)).toBeUndefined()
  expect(responsesInstructions(initial, model, 'https://gateway.example', initial.instructions)).toBeUndefined()
  expect(
    responsesInstructions({ ...initial, directTurn: false }, model, endpoint, initial.instructions),
  ).toBeUndefined()
})
