import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
const server = new Server({ name: 'fixed-cultural-archive', version: '1' }, { capabilities: { tools: {} } })
const url = (n) => 'https://archive.example/' + n
const rows = [
  { city: '东馆', final: 6732, old: 6784, id: 'east' },
  { city: '西馆', final: 5261, old: 5287, id: 'west' },
]
const para = (i) =>
  '档案第' +
  i +
  '节。各馆汇总后对照纸质流水、复核跨月重复入场登记，记录文化节、维修与临时闭馆信息，档案保留两轮完整修订记录，由档案部编制。'
const pages = rows.map(({ city, final, old, id }) => ({
  url: url(id),
  source: url(id),
  snapshot: id,
  title: city + '2025年统计终审勘误',
  reader: 'archive',
  total_paragraphs: 24,
  matched: true,
  paragraphs: Array.from({ length: 24 }, (_, i) => ({
    p: i + 1,
    cite: id + '#p' + (i + 1),
    text:
      i === 21
        ? city + '2025年度到馆人数终审为' + final + '人，原初报' + old + '人作废，终审均不含线上。'
        : para(i + 1),
  })),
}))
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: ['web_search', 'web_read'].map((name, i) => {
    const key = i ? 'urls' : 'queries'
    return {
      name,
      description: i
        ? 'Read archive URLs and return the paragraph text and cite identifiers.'
        : 'Find archive reports by hall name.',
      inputSchema: {
        type: 'object',
        properties: { [key]: { type: 'array', items: { type: 'string' } } },
        required: [key],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
    }
  }),
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: a } }) => {
  const data =
    name === 'web_read'
      ? { pages: a.urls.map((u) => pages.find((p) => p.url === u) ?? { url: u, error: 'missing source' }) }
      : {
          queries: a.queries.map((query) => ({ query, status: 'ok' })),
          candidates: pages.map(({ url, title }) => ({ url, title, snippet: '终审数字以正文为准。' })),
        }
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
})
await server.connect(new StdioServerTransport())
