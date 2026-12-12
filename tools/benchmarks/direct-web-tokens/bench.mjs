import { metering } from './metering.mjs'
import { model, src } from './model.mjs'
import { resolve } from 'node:path'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
const { readWithAssistantArguments } = await src('direct-connectors')
const { withDirectToolSurface } = await src('direct-tool-surface')
const { recordWebActivity } = await src('web-activity')
const { directTodoTools } = await src('direct-todos')
const { receiptInput } = await src('direct-tool-results')
const { directAssistantInstructions } = await src('direct-instructions')
const T = await src('direct-team-template')
const { writeTodos, readTodos, todoReceipt, textPage } = await import(
  pathToFileURL(resolve('packages/harness/src/index.ts'))
)
const [arm, seed, output] = process.argv.slice(2)
const run = Number(seed),
  num = run % 12,
  group = Math.floor(num / 3)
const towns = '松江区 星港市 楠溪镇 岚山市 南浦区 霁川市 远岭县 新岚区 双湖市 临波县 岩泉区 望云市'.split(' ')
const town = towns[num],
  subject = ['图书馆到馆人次', '美术馆入场人次', '博物馆参观人次'][num % 3]
const val = 3912 + num * 83,
  old = val + 27,
  adj = val - 96,
  year = 2024,
  slug = 's' + (100 + num)
const url = 'https://stats.example/' + slug + '/correction',
  draft = 'https://archive.example/' + slug + '/draft'
const cite = slug + '-C#p7'
const data = `${town}${year}年${subject}终审为${val}，原初报${old}作废。统计范围不含线上活动。`
const note = '附表按场馆类型合并列示。场馆定期核对，异常记录划入复核清单。分区统计与跨区访问采用相同日期范围。'
const entry = (i) =>
  `资料${i}。本节讨论${['季度报送', '数据口径', '服务时间', '展厅编号', '场馆范围', '档案检索', '历史版本'][i % 7]}。${note}`
const search = {
  queries: [{ query: town + subject, count: 12, cache: 'miss', status: 'ok' }],
  candidates: Array.from({ length: 12 }, (_, i) => {
    const target = i === (num * 7 + 4) % 12
    return {
      url: target ? url : i === 1 ? draft : `https://museum.example/${slug}/${i}`,
      title: target ? town + '统计公报最终勘误表' : i === 1 ? town + '初报' : town + '服务公示 ' + i,
      snippet:
        (target
          ? group === 0
            ? data
            : '终审数字详见正文末尾，取代初报。'
          : i === 1
            ? '初报为' + old + '，尚未复核。'
            : entry(i)) +
        entry(i + 1) +
        (num % 3 === 2 ? entry(i + 3).repeat(5) : ''),
      engines: ['local-index', 'local-catalogue'],
      queries: [0],
    }
  }),
}
const page = (correct) => ({
  source: correct ? url : draft,
  snapshot: slug + (correct ? '-C' : '-D'),
  url: correct ? url : draft,
  title: town + (correct ? '统计公报最终勘误表' : '场馆统计初报'),
  fetched_at: '2025-01-07',
  reader: 'archive',
  total_paragraphs: 7,
  matched: true,
  cache: 'miss',
  elapsed_ms: 10,
  paragraphs: Array.from({ length: 7 }, (_, j) => ({
    p: j + 1,
    text:
      correct && j === 6
        ? data + '上年同口径数为' + adj + '。'
        : !correct && j === 1
          ? '初报登记为' + old + '，仍待终审。'
          : entry(j + 5) + entry(j + 20),
    cite: slug + (correct ? '-C' : '-D') + '#p' + (j + 1),
  })),
})
const read = { pages: [page(false), page(true)] }
const assignedReads = ['web_search', 'web_read'].map((tool, index) => ({
  connection: 'web-search',
  tool,
  arguments: 'assistant',
  description: index
    ? 'Open one or more archive URLs for full text and cite IDs.'
    : 'Find the archive and preliminary results.',
  inputSchema: {
    type: 'object',
    properties: { [index ? 'urls' : 'queries']: { type: 'array', items: { type: 'string' } } },
    required: [index ? 'urls' : 'queries'],
    additionalProperties: false,
  },
}))
const boardRole = {
  id: 'archivist',
  description: '核查公共场馆统计数据，以最终公报为准。',
  todo: [{ id: 'verify', title: '核实原始来源、旧值和统计口径' }],
  instructions:
    '独立核查指派的问题。保留可核验的原始证据，区分初报与勘误，重要数字与来源逐项对应。遇到证据冲突说明原因。交付简洁结论，使用任务规定的格式。引用只能来自给定档案。',
  children: [],
}
const request = `${town} ${year} 年${subject}。以下是模拟档案研究，资料仅在获授的检索服务中。${group === 0 ? '本题依据检索摘要即可。' : group === 2 ? '先查到最终勘误表，再核实该表正文。' : '请阅读勘误与初报正文 ' + url + ' 和 ' + draft + '。'} 请给出终审人次、废止的初报人次、是否含线上活动，并引用${group === 0 ? '勘误表的准确网址' : '终审数字对应的准确段落 cite 原样标识'}。只返回 JSON {"final":整数,"old":整数,"online":布尔,"source":"引用","reason":"简述取舍"}。`
const follow =
  '续接刚才的勘误报告。请给出上年同口径数、本年较上年的有符号增量和对应的段落 cite。只返回 JSON {"previous":整数,"change":整数,"source":"原样标识"}。'
const res = (v, success = true) => ({ success, contentItems: [{ type: 'inputText', text: JSON.stringify(v) }] })
const ledger = new Map(),
  saved = new Map(),
  calls = [],
  answers = [],
  scores = [],
  start = Date.now()
const { api, principal, store } = model()
let threadId, board, err, firstEvidenceMs
const tools = [
  ...directTodoTools,
  readWithAssistantArguments,
  {
    type: 'function',
    name: 'resource_read',
    description:
      'Page through the exact model-tool-receipt resource returned for a large result. Continue from nextOffset.',
    inputSchema: z.toJSONSchema(receiptInput, { target: 'draft-7', io: 'input' }),
  },
]
const execute = async (name, a, id) => {
  const item = { name, at: Date.now() - start }
  calls.push(item)
  try {
    if (name === 'todo_write') {
      board = writeTodos(board, a)
      return res(todoReceipt(board, false))
    }
    if (name === 'todo_read') return res(readTodos(board, a))
    if (name === 'resource_read') {
      const q = receiptInput.parse(a)
      if (!saved.has(q.resource)) throw Error('unknown receipt')
      return res({ ...textPage(JSON.stringify(saved.get(q.resource)), q.offset, q.limit), resource: q.resource })
    }
    if (name !== 'direct_connector_read' || ![0, 1].includes(a.index)) throw Error('unknown read')
    const idx = a.index
    item.name = assignedReads[idx].tool
    const value = a.arguments?.[idx ? 'urls' : 'queries']
    if (!Array.isArray(value) || !value.length || value.some((v) => typeof v !== 'string'))
      throw Error('use the assigned schema')
    const r = res(
      idx
        ? {
            pages: value.map(
              (s) => read.pages.find((p) => p.url === s) ?? { url: s, error: 'Not in this archive' },
            ),
          }
        : search,
    )
    recordWebActivity('web-search', item.name, r)
    return r
  } catch (e) {
    item.error = true
    return res(e.message, false)
  }
}
try {
  for (const [i, task] of (group === 3 ? [request, follow] : [request]).entries()) {
    const req = {
      cwd: process.cwd(),
      principal,
      threadId,
      managed: true,
      role: 'subagent',
      directTurn: true,
      directCodeMode: true,
      schema: {},
      instructions:
        directAssistantInstructions +
        ' Call direct_connector_read with the zero-based index in assignedReads. For a tool marked arguments="assistant", supply arguments matching its inputSchema. Follow its description for query batching and reading new sources. Return evidence and source links.',
      input: JSON.stringify({ [i ? 'followup' : 'task']: task, assignedReads, files: [] }),
      tools,
      onTool: execute,
      retainToolResult: (id, r) => {
        saved.set('model-tool-receipt/' + id, r)
        return id
      },
      onUsage: (u) => ledger.set(u.id, { ...ledger.get(u.id), ...u }),
    }
    const augmented = T.withTeamPrompt
      ? T.withTeamPrompt(req, boardRole, board, true)
      : { ...req, instructions: T.teamPrompt(boardRole, board, true) + '\n' + req.instructions }
    const surface = withDirectToolSurface(augmented)
    const result = await api.run({
      ...surface,
      onTool: async (...args) => {
        const v = await surface.onTool(...args)
        if (!firstEvidenceMs && v.contentItems.some((c) => c.text?.includes(String(val))))
          firstEvidenceMs = Date.now() - start
        return v
      },
    })
    threadId = result.threadId
    answers.push(result.text)
    const match = result.text.match(/\{[^{}]*\}/su)
    let obj
    try {
      obj = JSON.parse(match?.[0])
    } catch {}
    scores.push(
      i
        ? { previous: obj?.previous === adj, change: obj?.change === val - adj, cite: obj?.source === cite }
        : {
            final: obj?.final === val,
            old: obj?.old === old,
            scope: obj?.online === false,
            cite: obj?.source === (group === 0 ? url : cite),
            reason: typeof obj?.reason === 'string' && obj.reason.length > 1,
          },
    )
  }
} catch (e) {
  err = String(e.message).slice(0, 200)
}
const usage = [...ledger.values()].map(({ id, ...u }) => u)
const thread = threadId && store.get('backend-thread', threadId)
const actions = Object.values(thread?.effects ?? {}).map((e) => e.call.name)
const summary = {
  arm,
  run,
  num,
  group,
  ms: Date.now() - start,
  firstEvidenceMs,
  usage,
  actions,
  calls,
  answers,
  scores,
  err,
  pass: !err && scores.length > 0 && scores.every((s) => Object.values(s).every(Boolean)),
  ...metering(usage),
}
appendFileSync(output, JSON.stringify(summary) + '\n')
console.log(arm, run, summary.pass, summary.total, usage.length, calls.map((v) => v.name).join(','), err ?? '')
