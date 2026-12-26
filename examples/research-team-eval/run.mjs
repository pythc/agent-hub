// Execute one arm per process, with a fresh state directory and an authorized
// OpenAI Responses backend. Never export provider configuration or raw requests.
import { mkdirSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Runtime } from '../../src/runtime.ts'
import { configSchema } from '../../src/config.ts'
import { projectTeamGrant, useProjectTeam } from '../../src/project-team.ts'
import { materials, cases } from './protocol.mjs'

function transition(host, source, [author, reviewer], stage, refs) {
  const as = (actor, cmd) => {
    const grant = projectTeamGrant(source, host.store.get('chat-conversation', actor))
    if (!grant) throw Error('Fixture lacks project membership')
    return useProjectTeam(host.store, grant, cmd)
  }
  const review = (name, revoke = false) => {
    const { id, revision, digest } = refs[name]
    const read = as(reviewer, { action: 'knowledge_read', id, revision })
    if (read.digest !== digest || read.body !== materials[name].body) throw Error('Fixture mismatch')
    const receipt = as(reviewer, { id, revision, digest, ...(revoke
      ? { action: 'knowledge_revoke' } : { action: 'knowledge_review', decision: 'approve' }) })
    if (receipt.status !== (revoke ? 'revoked' : 'published')) throw Error('Transition failed')
  }
  const propose = (name, base = {}) => {
    refs[name] = as(author, { action: 'knowledge_propose', ...materials[name], ...base })
  }
  if (stage === 'initial') {
    for (const name of ['experience', 'skill']) { propose(name); review(name) }
    propose('decoy')
  } else if (stage === 'revised') {
    const { id, revision } = refs.experience
    propose('revision', { id, revision })
    review('revision')
  } else review('revision', true)
}

async function measure(host, row, refs, task) {
  const originalFetch = globalThis.fetch
  const run = host.model.run
  const copies = []
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('/responses') || !options?.body) return originalFetch(url, options)
    const body = JSON.parse(options.body)
    const item = { model: body.model, effort: body.reasoning?.effort,
      toolBytes: Buffer.byteLength(JSON.stringify(body.tools ?? [])),
      team: body.tools?.flatMap(t => t.tools ?? [t]).some(t => t.name === 'project_team') ?? false }
    row.wire.push(item)
    const response = await originalFetch(url, options)
    item.status = response.status
    if (response.ok && response.body) {
      const stream = response.clone().body
      copies.push((async () => {
        let tail = ''
        for await (const chunk of stream) {
          tail = (tail + Buffer.from(chunk).toString()).slice(-12000)
          item.returned ??= tail.match(/"model"\s*:\s*"([^"]+)"/)?.[1]
        }
      })())
    }
    return response
  }
  host.model.run = (request, ...rest) => run.call(host.model, {
    ...request,
    onUsage(u) {
      if (u.totalTokens != null) row.usage.push({ input: u.inputTokens, output: u.outputTokens,
        cached: u.cachedInputTokens, total: u.totalTokens })
      request.onUsage?.(u)
    },
    async onTool(name, args, id) {
      const result = await request.onTool(name, args, id)
      const raw = result.contentItems[0]?.text ?? ''
      let data
      try { data = JSON.parse(raw) } catch { /* tool error */ }
      const material = Object.keys(refs).find(k => refs[k].id === data?.id && refs[k].revision === data?.revision)
      row.actions.push({ name, action: args.action, ok: result.success, material, opened: typeof data?.body === 'string',
        matches: data?.items?.length ?? data?.choices?.length, choices: !!data?.choices, bytes: Buffer.byteLength(raw) })
      return result
    }
  }, ...rest)
  try { row.text = await task() }
  finally {
    host.model.run = run
    globalThis.fetch = originalFetch
    await Promise.allSettled(copies)
  }
}

async function solve(host, id, prompt) {
  const { runId } = host.chat.send(id, 'owner', { text: prompt, clientMessageId: randomUUID() })
  const start = Date.now()
  while (Date.now() - start < 235000) {
    await host.tick()
    const job = host.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:' + runId)
    if (job?.state === 'done') return host.chat.view(id, 'owner').messages
      .filter(m => m.role === 'assistant' && m.runId === runId).at(-1)?.text
    if (!['pending','running','background'].includes(job?.state)) throw Error('Turn failed')
    await sleep(100)
  }
  throw Error('Turn timeout')
}

export async function runArm({ dir, arm, backend, model, effort = 'low', repeat = 1, save = () => {} }) {
  if (!['off', 'empty', 'reviewed'].includes(arm)) throw Error('Unknown arm')
  const { config, source, author, reviewer, solvers } = await setupStudy({ dir, arm, backend, model, effort })
  const refs = {}, rows = []
  for (const stage of ['initial', 'revised', 'revoked']) {
    const host = new Runtime(config)
    try {
      if (arm === 'reviewed') transition(host, source, [author, reviewer], stage, refs)
      for (const [index, item] of cases.entries()) {
        if (item.stage !== stage) continue
        const row = { caseId: item.id, arm, repeat, wire: [], usage: [], actions: [] }
        const start = Date.now()
        try { await measure(host, row, refs, () => solve(host, solvers[index], item.prompt)) }
        catch (e) { row.error = e.name }
        row.elapsedMs = Date.now() - start
        rows.push(row)
        await save(rows)
        if (!row.wire.length || row.wire.some(w => w.team !== (arm !== 'off'))) throw Error('Tool exposure mismatch')
      }
    } finally { await host.close() }
  }
  return rows
}

async function setupStudy({ dir, arm, backend, model, effort }) {
  mkdirSync(dir, { mode: 0o700 })
  mkdirSync(dir + '/project')
  const cwd = realpathSync(dir + '/project')
  const backendId = 'study'
  const config = configSchema.parse({
    stateDir: dir + '/state', port: 0, work: { sandboxDriver: 'disabled', network: true },
    turnTimeoutMs: 220000, directTurnTimeoutMs: 220000,
    execution: { backend: backendId, direct: { backend: backendId, model, effort, tools: ['project_team'] },
      workers: [], router: { mode: 'assessment' } },
    backends: { [backendId]: { ...backend, model, maxSteps: 8, maxToolCalls: 12, requestTimeoutMs: 110000 } },
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'],
      sandbox: 'workspace-write', workspace: { mode: 'source' } }]
  })
  const setup = new Runtime(config)
  const create = () => setup.chat.create('owner', { cwd, sourceId: 'local' }, 'direct',
    { backendId, model, options: { effort } }).id
  let author, reviewer, solvers
  try {
    setup.chat.setApprovalMode('owner', 'full')
    author = create()
    reviewer = create()
    solvers = cases.map(create)
  } finally { await setup.close() }
  const source = config.sources[0]
  if (arm !== 'off') source.projectTeam = { id: 'study', owner: 'owner',
    members: [author, reviewer, ...solvers], reviewers: [reviewer] }
  return { config, source, author, reviewer, solvers }
}

// Separate, open-ended smoke test. The writer and the reviewer both use the
// model. Do not combine its setup costs with the controlled retrieval scores.
export async function runCollaboration({ dir, backend, model, effort = 'low', save = () => {} }) {
  const { config, source, author, reviewer, solvers } = await setupStudy({ dir, backend, model, effort, arm: 'reviewed' })
  const rows = []
  for (const [role, actor, prompt] of [
    ['author', author, '模拟星台项目。请把这份可共享的标定经验提交团队审阅，并创建一项跟进复核的共享任务。台架记录 bench-17：星台 L9 原始光帧 S 和同帧暗读数 Z 换算为测光指数 Y，Y = 3 × (S − Z) − 2。已校准的 Y 和其他通道不适用。'],
    ['reviewer', reviewer, '请审阅团队中待审的星台标定经验。已核实 bench-17 在 L9 原始帧标定下的两个对照点是 (S,Z,Y)=(5,1,10)、(11,4,19)，其他通道没有依据。自行决定是否发布并将判断登记到对应共享任务。'],
    ['reader', solvers[0], cases[0].prompt],
  ]) {
    const host = new Runtime(config)
    try {
      const row = { role, prompt, wire: [], usage: [], actions: [] }
      try { await measure(host, row, {}, () => solve(host, actor, prompt)) }
      catch (e) { row.error = e.name }
      const observer = projectTeamGrant(source, host.store.get('chat-conversation', solvers[1]))
      const list = action => useProjectTeam(host.store, observer, { action }).items
      row.published = list('knowledge_list').map(({ kind, revision }) => ({ kind, revision }))
      row.tasks = list('task_list').map(({ revision, status }) => ({ revision, status }))
      rows.push(row)
      await save(rows)
    } finally { await host.close() }
  }
  return rows
}
