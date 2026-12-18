import { metering } from './metering.mjs'
import { model, src } from './model.mjs'
import { mkdtempSync, realpathSync, mkdirSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
const { configSchema } = await src('config'),
  { Runtime } = await src('runtime')
const [arm, n, out] = process.argv.slice(2)
const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-culture-ab-'))),
  cwd = join(root, 'workspace')
mkdirSync(cwd)
const teamTemplate = JSON.stringify({
  id: 'museum-audit',
  name: '统计公报复核',
  root: {
    id: 'coordinator',
    description: '复核公共文化统计资料',
    instructions:
      '可利用成员分工核查各馆，鼓励并行使用预制成员的专业能力。是否委派由你判断。审核后再汇总，保留精确段落标识。',
    todo: [
      { id: 'east', title: '复核东馆', after: [] },
      { id: 'west', title: '复核西馆', after: [] },
      { id: 'total', title: '汇总', after: ['east', 'west'] },
    ],
    children: ['east', 'west'].map((id, i) => ({
      id,
      description: ['东', '西'][i] + '馆统计档案员',
      instructions: '独立核实本馆的档案与勘误数据，简要回报终审与作废的数字、准确的 cite 及统计口径。',
      todo: [{ id: 'review', title: '查看本馆报告并核对终审记录' }],
    })),
  },
})
const config = configSchema.parse({
  stateDir: join(root, 'state'),
  port: 0,
  execution: { direct: { toolConnections: ['web-search'] }, workers: [] },
  work: { sandboxDriver: 'disabled', network: false },
  sources: [
    {
      id: 'local',
      kind: 'local',
      cwd,
      allowedActors: ['operator'],
      sandbox: 'workspace-write',
      workspace: { mode: 'source' },
    },
  ],
  toolConnections: {
    'web-search': {
      transport: { kind: 'stdio', command: process.execPath, args: [join(import.meta.dirname, 'archive.mjs')] },
      allowedTools: ['web_search', 'web_read'],
      readOnlyTools: ['web_search', 'web_read'],
      assistantReadTools: ['web_search', 'web_read'],
      timeoutMs: 15000,
    },
  },
})
const { api, principal } = model(),
  activations = [],
  ledger = new Map(),
  start = Date.now()
const h = new Runtime(config, {
  model: {
    async run(req) {
      const rec = {
        role: req.role,
        actions: [],
        start: Date.now() - start,
        member: req.directLayout?.stable?.match(/Your role: (\w+)/)?.[1],
      }
      activations.push(rec)
      const result = await api.run({
        ...req,
        model: 'gpt-6.2-sol',
        principal,
        onUsage: (u) => {
          ledger.set(u.id, { ...ledger.get(u.id), ...u, role: req.role })
          req.onUsage?.(u)
        },
        onTool: async (name, args, id) => {
          const r = await req.onTool(name, args, id)
          rec.actions.push([name, r.success, r.contentItems[0]?.text?.length])
          return r
        },
      })
      rec.end = Date.now() - start
      rec.answer = result.text
      return result
    },
  },
})
const summary = { arm, n, activations }
try {
  const c = h.chat.create('owner', undefined, 'direct')
  const id = h.chat.send(c.id, 'owner', {
    teamTemplate,
    text: '请利用团队的专业能力，并行核验模拟档案东馆 https://archive.example/east 与西馆 https://archive.example/west 的 2025 年终审到馆人数和作废初报。仅用 web-search 的 web_read 读取这两份档案，不使用工作区或其他外部资源。给出两馆终审值、作废值、终审合计、是否含线上和对应的两个准确段落 cite 原文。简洁回答。',
    clientMessageId: randomUUID(),
  }).runId
  let job
  for (let i = 0; i < 3200; i++) {
    await h.tick()
    job = h.store.db.prepare('select state,error from jobs where id=?').get('direct:' + id)
    if (job && !['running', 'pending', 'background'].includes(job.state)) break
    await delay(100)
  }
  summary.state = job?.state
  summary.err = job?.error
  const report =
    activations
      .filter((x) => x.role !== 'subagent')
      .at(-1)
      ?.answer?.replaceAll(',', '') ?? ''
  summary.pass =
    job?.state === 'done' &&
    ['6732', '6784', '5261', '5287', '11993', 'east#p22', 'west#p22'].every((s) => report.includes(s)) &&
    /(不含|不包括|不计|未计|剔除|不纳入|排除).{0,6}线上/.test(report)
  summary.agents = activations.filter((x) => x.role === 'subagent').length
} catch (e) {
  summary.err = String(e.message).slice(0, 300)
} finally {
  summary.ms = Date.now() - start
  summary.usage = [...ledger.values()].map(({ id, ...v }) => v)
  Object.assign(summary, metering(summary.usage))
  appendFileSync(out, JSON.stringify(summary) + '\n')
  console.log(arm, n, summary.state, summary.agents, summary.pass, summary.total, summary.err ?? '')
  await h.close()
  rmSync(root, { recursive: true, force: true })
}
