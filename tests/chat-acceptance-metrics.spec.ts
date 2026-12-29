import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ChatConversation, ChatRun } from '../src/chat.ts'
import { acceptanceForRuns, inspectRunMetrics, runInsights } from '../src/chat-insights.ts'
import type { VerificationRound } from '../src/goal-verification.ts'
import type { Model } from '../src/model.ts'
import type { RouterGoal } from '../src/router-goals.ts'
import type { TaskChannel } from '../src/router-scope.ts'
import { Runtime } from '../src/runtime.ts'
import { bodyDigest, stableDigest } from '../src/sources.ts'

const owner = 'local-operator'
const fixtures: { host: Runtime; root: string }[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const { host, root } of fixtures.splice(0)) {
    await host.close()
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'roppo-acceptance-metrics-'))
  const config = configSchema.parse({
    stateDir: join(root, 'state'), watchdog: { enabled: false },
    work: { network: false, sandboxDriver: 'disabled', autoRecover: false },
    execution: { router: { mode: 'host' }, management: { enabled: true },
      workers: ['research', 'review'].map(id => ({ id, backend: 'codex' })) },
    sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['operator'] }],
  })
  let outcome = 'passed', invocations = 0
  const model: Model = { async run(request) {
    invocations++
    const threadId = request.threadId ?? randomUUID(), turnId = randomUUID()
    request.onThread?.(threadId)
    request.onTurn?.(turnId)
    const input = JSON.parse(request.input)
    let response: unknown = { reply: '' }
    if (input.kind === 'goal_verification') {
      for (const item of input.evidence) await request.onTool!('goal_evidence', { id: item.id }, 'read-' + item.id)
      response = { checks: input.criteria.map(({ id }: { id: string }) => ({
        criterionId: id, verdict: id === '__goal__' ? outcome : 'passed', explanation: 'Private acceptance details',
        evidenceIds: input.evidence.filter((item: { criterionIds: string[] }) => id === '__goal__' ||
          item.criterionIds.includes(id)).map((item: { id: string }) => item.id),
      })) }
    } else if (request.role === 'worker') {
      if (request.activity?.workerId === 'review') {
        writeFileSync(join(request.cwd, 'evidence.txt'), 'Private report bytes')
        response = { state: 'ready', summary: 'Ready', reply: 'Checked', files: ['evidence.txt'], question: null, handbacks: [] }
      } else response = { state: 'waiting', summary: 'Waiting for input', reply: '', question: null, handbacks: [] }
    }
    return { threadId, turnId, text: JSON.stringify(response) }
  } }
  const host = new Runtime(config, { model })
  fixtures.push({ root, host })
  host.scopes.command({ action: 'scope.put', operationId: 'enable-scopes', expectedRevision: 0,
    scope: { id: 'local-team', tenantId: 'local', name: 'Team', managers: [JSON.stringify(['local', 'operator'])],
      workerIds: ['research', 'review'], sourceIds: ['local'], backendIds: ['codex'] } })
  const chat = host.chat.create(owner)
  const send = (text: string, id = chat.id) => {
    const { runId } = host.chat.send(id, owner, { text, clientMessageId: randomUUID(), locale: 'zh-CN' })
    const conversation = host.store.get<ChatConversation>('chat-conversation', id)!
    const run = host.store.get<ChatRun>('chat-run', runId)!
    const trigger = host.store.triggers.get(runId)!, discussion = conversation.discussion
    return { conversation, run, trigger, discussion, scoped: host.scopes.context(trigger, discussion)! }
  }
  const start = async (scoped: ReturnType<typeof send>['scoped'], verdict = 'passed') => {
    outcome = verdict
    const goal = host.goals.command({ action: 'start', operationId: randomUUID(), expectedRevision: 0,
      title: 'Check evidence', objective: scoped.trigger.text, authorizationQuote: scoped.trigger.text,
      maxRepairs: 0, maxReplans: 0,
      criteria: [{ id: 'evidence', description: 'Verify the local evidence', files: ['evidence.txt'] }],
      nodes: [{ id: 'review', title: 'Read evidence', instruction: 'Read the evidence', workerId: 'review', criterionIds: ['evidence'] }],
    }, scoped) as RouterGoal
    await host.goals.advance()
    for (let step = 0; step < 240; step++) {
      await host.tick()
      const current = host.goals.get(goal.id)!
      const final = current.finalRoundId && host.store.get<VerificationRound>('goal-verification', current.finalRoundId)
      if (final && final.state === verdict && (verdict !== 'passed' || current.state === 'completed'))
        return { goal: current, final }
      if (current.state === 'held') throw Error('Goal held without requested verdict: ' + current.reason)
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    throw Error('Expected a settled overall verification')
  }
  const inspect = (turn: ReturnType<typeof send>) => runInsights(host, turn.conversation.id, owner, turn.run.id)
  return { host, chat, send, start, inspect, invocations: () => invocations }
}

it('reports only the authorized final verdict for the exact run without new work', async () => {
  const { host, send, start, inspect, invocations } = fixture()
  const turn = send('Check the report using the local evidence')
  const { goal, final } = await start(turn.scoped)
  const count = invocations()
  expect(host.verification.current(final, goal, { readOnly: true })).toBe(true)
  const revisions = () => host.store.db.prepare('SELECT total_changes() AS total').get()?.total
  const before = revisions()
  const result = inspect(turn)
  expect(revisions()).toBe(before)
  expect(result).toMatchObject({ acceptance: { passed: 1, failed: 0, other: 0 } })
  expect(JSON.stringify(result)).not.toMatch(/Private report bytes|Private acceptance details|evidence\.txt/)
  const comparison = host.chat.comparisons(owner, { conversation: turn.conversation.id })
  expect(comparison.rows).toMatchObject([{ runId: turn.run.id, acceptance: result.acceptance }])
  expect(JSON.stringify(comparison)).not.toMatch(/Private report bytes|Private acceptance details|evidence\.txt/)
  expect(revisions()).toBe(before)
  expect(invocations()).toBe(count)
})

it('counts a mixed native batch once and keeps permission outcomes distinct in each tool', () => {
  const { host, send, inspect } = fixture()
  const turn = send('Read the report')
  const add = (name: string, start: number, data: object = {}) => {
    const id = randomUUID()
    host.store.put('chat-call', id, { id, conversationId: turn.conversation.id, runId: turn.run.id, kind: 'tool',
      name, state: 'completed', startedAt: start, endedAt: start + 10, ...data })
  }
  const items = ['completed', 'failed', 'skipped'].map(status => ({ status }))
  add('opencode/webfetch_batch', 100, { webBatch: { items } })
  add('opencode/webfetch_batch', 105, { webBatch: { items: [{ status: 'completed' }] } })
  add('direct_read', 110, { state: 'interrupted' })
  for (const permission of ['uncertain', 'denied', 'cancelled']) add('direct_read', 120, { state: 'failed', permission })
  add('direct_read', 125, { state: 'failed' })
  const { tools } = inspect(turn)
  expect(tools).toMatchObject({ count: 7, mixed: 1, failed: 1, unknown: 2, denied: 1, cancelled: 1, measured: 6 })
  expect(tools.groups).toContainEqual({ name: 'opencode/webfetch_batch', count: 2, mixed: 1, failed: 0, measured: 2, activeMs: 15 })
  expect(tools.groups).toContainEqual({ name: 'direct_read', count: 5, unknown: 2, denied: 1, cancelled: 1,
    failed: 1, measured: 4, activeMs: 15 })
  const actor = { conversationId: turn.conversation.id, runId: turn.run.id }
  host.store.put('chat-message', 'file-review', { id: 'file-review', ...actor, fileReview: { state: 'approved' } })
  host.store.put('approval', 'decision', { id: 'decision', chat: actor, status: 'resolved', createdAt: 120, decidedAt: 150 })
  const row = host.chat.comparisons(owner, {}).rows[0]!
  expect(row).toMatchObject({ toolCount: 7, failedTools: 1, mixedTools: 1, unknownTools: 2, deniedTools: 1,
    cancelledTools: 1, approvals: 1, reviews: { approved: 1 } })
  expect(row.tools).toEqual(tools.groups)
  expect(row).not.toHaveProperty('acceptance')
  // The displayed group limit must not hide exceptions from the turn totals.
  for (let i = 0; i < 24; i++) add('mcp/read-' + i, 200, { endedAt: 250 })
  const limited = host.chat.comparisons(owner, {}).rows[0]!
  expect(limited).toMatchObject({ truncated: true, toolCount: 31, failedTools: 1, mixedTools: 1,
    unknownTools: 2, deniedTools: 1, cancelledTools: 1 })
  expect(limited.tools).toHaveLength(24)
  expect(limited.tools.every(group => group.activeMs === 50 && group.count === 1)).toBe(true)
})

it('drops the verdict after changed bytes or a revoked result grant even when context is still readable', async () => {
  const { host, send, start, inspect } = fixture()
  const turn = send('Verify the local report')
  const { goal } = await start(turn.scoped)
  const ticketId = goal.taskIds[0]!, entryId = goal.entryId
  const row = () => host.chat.comparisons(owner, { conversation: turn.conversation.id }).rows[0]!
  const file = join(host.store.get<{cwd: string}>('run', ticketId)!.cwd, 'evidence.txt')
  writeFileSync(file, 'Different contents')
  expect(inspect(turn).acceptance).toBeUndefined()
  expect(row()).not.toHaveProperty('acceptance')
  writeFileSync(file, 'Private report bytes')
  expect(inspect(turn).acceptance?.passed).toBe(1)
  expect(row().acceptance).toEqual({ passed: 1, failed: 0, other: 0 })
  const grant = host.store.get<TaskChannel>('task-channel', stableDigest([ticketId, entryId]))!
  host.scopes.command({ action: 'task.channel', operationId: 'withdraw', expectedRevision: grant.revision,
    ticketId, entryId, context: true, request: true, result: false })
  expect(() => host.scopes.checkTask(ticketId, turn.scoped)).not.toThrow()
  expect(inspect(turn).acceptance).toBeUndefined()
  expect(row()).not.toHaveProperty('acceptance')
})

it.each(['failed', 'insufficient'])('retains an overall %s verdict despite a passed node', async verdict => {
  const { host, send, start, inspect } = fixture()
  const turn = send('Verify the report against its original requirements')
  const { goal } = await start(turn.scoped, verdict)
  // On exhaustion the controller points the node at the overall round that
  // requested repair. Its earlier independent verdict remains in history.
  const node = host.store.list<VerificationRound>('goal-verification').find(r => r.goalId === goal.id && r.nodeId === 'review')
  expect(node?.state).toBe('passed')
  expect(goal.nodes![0]!.roundId).toBe(goal.finalRoundId)
  const acceptance = { passed: 0, failed: Number(verdict === 'failed'), other: Number(verdict === 'insufficient') }
  expect(inspect(turn).acceptance).toEqual(acceptance)
  expect(host.chat.comparisons(owner, {}).rows).toMatchObject([{ runId: turn.run.id, acceptance }])
})

it('groups all eligible goals by original turn once for each authorized comparison page', { timeout: 20_000 }, async () => {
  const { host, send, start, inspect } = fixture()
  const turn = send('Verify each local report')
  await start(turn.scoped)
  await start(turn.scoped)
  const next = send('Verify each local report')
  const second = send('Verify each local report', host.chat.create(owner).id)
  await start(second.scoped, 'failed')
  const rest = Array.from({length: 29}, (_, n) => send('Other report ' + n))
  const verify = vi.spyOn(host.verification, 'current')
  const page = acceptanceForRuns(host, [turn, next, second, ...rest, turn])
  expect(page.size).toBe(2)
  expect(page.get(turn.run.id)).toEqual({ passed: 2, failed: 0, other: 0 })
  expect(page.get(second.run.id)).toEqual({ passed: 0, failed: 1, other: 0 })
  expect(page.has(next.run.id)).toBe(false)
  for (const item of [turn, next, second, ...rest]) {
    const row = inspectRunMetrics(host, item.conversation, item.run.id, 1, page)
    expect(row.acceptance).toEqual(page.get(item.run.id))
  }
  expect(verify).toHaveBeenCalledTimes(3)
  expect(verify.mock.calls.every(([, , options]) => options?.readOnly)).toBe(true)
  expect(inspect(next).acceptance).toBeUndefined()
  expect(() => runInsights(host, turn.conversation.id, owner, second.run.id)).toThrow()
  expect(() => runInsights(host, turn.conversation.id, 'another', turn.run.id)).toThrow()
  expect(acceptanceForRuns(host, [{ conversation: turn.conversation, run: second.run }]).size).toBe(0)
  expect(acceptanceForRuns(host, [{ conversation: { ...turn.conversation, owner: 'another' }, run: turn.run }]).size).toBe(0)

  // Push the earliest two-goal run onto page two. Only the current page is
  // inspected, even though both conversations belong to the same operator.
  send('One more report')
  verify.mockClear()
  const prepared = vi.spyOn(host.store.db, 'prepare')
  const lookups = () => prepared.mock.calls.filter(([sql]) => sql.includes('FROM goal_reference') && sql.includes('json_each'))
  const recent = host.chat.comparisons(owner, {})
  expect(recent.rows).toHaveLength(32)
  expect(recent.next).toBeTruthy()
  expect(recent.rows.filter(row => row.acceptance)).toMatchObject([
    { runId: second.run.id, acceptance: { passed: 0, failed: 1, other: 0 } },
  ])
  expect(lookups()).toHaveLength(1)
  expect(verify).toHaveBeenCalledTimes(1)
  const older = host.chat.comparisons(owner, { before: recent.next })
  expect(older.rows).toMatchObject([{ runId: turn.run.id, acceptance: { passed: 2, failed: 0, other: 0 } }])
  expect(older.next).toBeUndefined()
  expect(lookups()).toHaveLength(2)
  expect(verify).toHaveBeenCalledTimes(3)
  expect(host.chat.comparisons('another', {}).rows).toEqual([])
  expect(() => host.chat.comparisons('another', { conversation: turn.conversation.id })).toThrow()
  expect(verify).toHaveBeenCalledTimes(3)
  const filtered = host.chat.comparisons(owner, { conversation: turn.conversation.id })
  expect(filtered.rows.filter(row => row.acceptance)).toMatchObject([{ runId: turn.run.id, acceptance: { passed: 2 } }])
})

it('omits stale, incomplete, nested or superseded reviews without altering the retained data', async () => {
  const { host, send, start, inspect } = fixture()
  const turn = send('Verify the independent review')
  const { goal, final } = await start(turn.scoped)
  const { store } = host
  const read = () => inspect(turn).acceptance
  expect(read()).toEqual({ passed: 1, failed: 0, other: 0 })
  for (const patch of [
    { goalId: 'other' }, { id: 'other' }, { triggerId: 'other' }, { scopeId: 'other' }, { entryId: 'other' },
    { nodeId: 'review' }, { checks: [] }, { ticketIds: [] }, { checks: final.checks.filter(c => c.criterionId !== '__goal__') },
    { state: 'pending' }, { state: 'running' }, { state: 'errored' }, { state: 'stale' },
  ]) {
    store.put('goal-verification', final.id, { ...final, ...patch })
    expect(read(), JSON.stringify(patch)).toBeUndefined()
  }
  store.put('goal-verification', final.id, final)
  for (const patch of [{ finalRoundId: goal.nodes![0]!.roundId }, { finalRoundId: undefined },
    { supersededBy: 'replacement' }, { state: 'cancelled' }]) {
    store.put('router-goal', goal.id, { ...goal, ...patch })
    expect(read(), JSON.stringify(patch)).toBeUndefined()
  }
  store.put('router-goal', goal.id, goal)
  const task = goal.taskIds[0]!, assignment = host.scopes.ownership(task)!
  store.put('task-ownership', task, { ...assignment, dataRevision: (assignment.dataRevision ?? 1) + 1 })
  expect(read()).toBeUndefined()
  store.put('task-ownership', task, assignment)
  expect(read()?.passed).toBe(1)
  const binding = host.scopes.binding(goal.entryId)
  store.put('entry-binding', binding.id, { ...binding, active: false })
  expect(read()).toBeUndefined()
  store.put('entry-binding', binding.id, binding)
  expect(read()?.passed).toBe(1)
  for (const [kind, id] of [['goal-verification', final.id], ['router-goal', goal.id], ['ticket', task],
    ['run', task], ['trigger', goal.triggerId], ['goal-delivery', task], ['router-route', goal.triggerId]] as const) {
    store.put('history-plan', 'cleanup', { id: 'cleanup', records: [[kind, id]] })
    expect(read(), kind).toBeUndefined()
    store.db.prepare("DELETE FROM records WHERE kind='history-plan' AND id='cleanup'").run()
    expect(read(), kind).toMatchObject({ passed: 1 })
  }
  expect(store.get('goal-verification', final.id)).toEqual(final)
  store.db.prepare("DELETE FROM records WHERE kind='router-route' AND id=?").run(goal.triggerId)
  expect(read()).toBeUndefined()
  expect(store.get('router-route', goal.triggerId)).toBeUndefined()
})

it('attributes a delegated review only via its saved originating Worker command', async () => {
  const { host, send, start, inspect } = fixture()
  const initial = send('Prepare local evidence')
  const receipt = await host.manager.call({ action: 'assign', id: 'research', revision: 0, requestId: 'research',
    text: 'Read the local evidence' }, initial)
  const answer = send('Verify the completed report against local evidence')
  const ticketId = receipt.ticketId, requestId = 'verify-report'
  await host.manager.call({ action: 'send', revision: 0, ticketId, requestId, text: answer.trigger.text }, answer)
  const key = bodyDigest([answer.discussion, requestId])
  const trigger = host.store.triggers.get('router-followup:' + key)!
  const admission = host.routerIngress.admit(trigger, false)
  expect(admission.state).toBe('accepted')
  const context = host.scopes.context(trigger, admission.discussion)!
  const { goal } = await start(context)
  expect(goal.triggerId).not.toBe(answer.run.id)
  expect(inspect(initial).acceptance).toBeUndefined()
  expect(inspect(answer).acceptance).toEqual({ passed: 1, failed: 0, other: 0 })
  const reviewed = () => host.chat.comparisons(owner, {}).rows.filter(row => row.acceptance)
  expect(reviewed()).toMatchObject([{ runId: answer.run.id, acceptance: { passed: 1 } }])
  const worker = host.store.get('worker-command', key)
  host.store.db.prepare("DELETE FROM records WHERE kind='worker-command' AND id=?").run(key)
  expect(inspect(answer).acceptance).toBeUndefined()
  expect(reviewed()).toEqual([])
  host.store.put('worker-command', key, worker)
  expect(inspect(answer).acceptance?.passed).toBe(1)
})
