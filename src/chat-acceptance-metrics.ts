import type { ChatConversation, ChatRun } from './chat.ts'
import { visibleRun } from './chat-calls.ts'
import { taskSource } from './chat-delivery-links.ts'
import type { AcceptanceMetrics } from './chat-insight-contract.ts'
import type { VerificationRound } from './goal-verification.ts'
import type { RouterGoal } from './router-goals.ts'
import type { RouterRoute } from './router-scope.ts'
import type { Runtime } from './runtime.ts'

type Turn = { conversation: ChatConversation; run: Pick<ChatRun, 'id' | 'conversationId'> }

// The verifier owns freshness. A completed request, an approved file or a
// successful node cannot stand in for an independent overall review.
function verdict(host: Runtime, conversation: ChatConversation, goal: RouterGoal): keyof AcceptanceMetrics | undefined {
  const id = goal.finalRoundId
  if (!id || goal.supersededBy || goal.state === 'cancelled' ||
      host.memory.cleanup.blocked('trigger', goal.triggerId, host.store.triggers.get(goal.triggerId))) return
  const route = host.store.get<RouterRoute>('router-route', goal.triggerId)
  if (!route || host.memory.cleanup.blocked('router-route', goal.triggerId, route)) return
  const round = host.store.get<VerificationRound>('goal-verification', id)
  if (!round || round.id !== id || round.goalId !== goal.id || round.nodeId !== undefined ||
      round.scopeId !== goal.scopeId || round.entryId !== goal.entryId || round.triggerId !== goal.triggerId ||
      host.memory.cleanup.blocked('goal-verification', id, round) ||
      !['passed', 'failed', 'insufficient'].includes(round.state)) return
  const tasks = round.snapshot.tasks
  const checkRoots = host.store.historyFence.current().roots.size > 0
  if (round.ticketIds.length !== tasks.length || tasks.some(({ticketId}, i) =>
    ticketId !== round.ticketIds[i] || !goal.taskIds.includes(ticketId) ||
    host.memory.cleanup.blocked('goal-delivery', ticketId, checkRoots ? host.store.get('goal-delivery', ticketId) : undefined) ||
    !taskSource(host, conversation.id, ticketId))) return
  const evidence = new Set(round.snapshot.evidence.map(item => item.id))
  if (!round.checks.length || round.checks.some(check => !['passed', 'failed', 'insufficient'].includes(check.verdict) ||
      check.evidenceIds.some(ref => !evidence.has(ref)))) return
  const outcome = round.checks.some(check => check.verdict === 'failed') ? 'failed'
    : round.checks.some(check => check.verdict === 'insufficient') ? 'insufficient' : 'passed'
  if (round.state !== outcome || (outcome === 'passed' && !round.checks.some(check =>
      check.criterionId === '__goal__' && check.method === 'agent' && check.evidenceIds.length))) return
  if (!host.verification.current(round, goal, {readOnly: true})) return
  return outcome === 'insufficient' ? 'other' : outcome
}

/** Compute once for an already authorized page. Do not cache across requests:
 * entry revisions, retained evidence and cleanup fences can change independently. */
export function acceptanceForRuns(host: Runtime, turns: readonly Turn[]) {
  const counts = new Map<string, AcceptanceMetrics>()
  const conversations = new Map<string, {conversation: ChatConversation; entryId: string}>()
  const entries = new Set<string>()
  const {store} = host
  for (const {conversation, run} of turns) {
    if (conversation.id !== run.conversationId || conversation.archived || conversation.roppoDelivery ||
        conversation.deletedAt !== undefined) continue
    const route = store.get<RouterRoute>('router-route', run.id)
    if (!route || route.triggerId !== run.id || route.discussion !== conversation.discussion ||
        host.memory.cleanup.blocked('router-route', run.id, route) || !visibleRun(host, conversation.id, run.id)) continue
    conversations.set(run.id, {conversation, entryId: route.entryId})
    entries.add(route.entryId)
  }
  if (!conversations.size) return counts

  // goal_reference indexes both the current and original contract triggers.
  // A Worker follow-up has its own trigger. Narrow candidates to page entries,
  // then resolve the saved command chain with the same checks as Chat.
  const candidates = store.db.prepare(`
    SELECT goal_id FROM goal_reference WHERE kind='trigger'
      AND ref IN (SELECT value FROM json_each(?))
    UNION
    SELECT link.goal_id FROM goal_reference link JOIN records g ON g.kind='router-goal' AND g.id=link.goal_id
      WHERE link.kind='trigger' AND link.ref GLOB 'router-followup:*'
      AND json_extract(g.body,'$.entryId') IN (SELECT value FROM json_each(?))
      AND json_extract(g.body,'$.finalRoundId') IS NOT NULL
  `).all(JSON.stringify([...conversations.keys()]), JSON.stringify([...entries]))
  for (const row of candidates) {
    const id = String(row.goal_id)
    const goal = host.goals.get(id)
    if (!goal?.finalRoundId || goal.id !== id || !entries.has(goal.entryId)) continue
    try {
      const runId = host.scopes.readOnly(() => host.chat.goalRunId(goal))
      const turn = conversations.get(runId)
      if (!turn || turn.entryId !== goal.entryId) continue
      const {conversation} = turn
      host.chat.assertVisibleConversation(conversation.id, conversation.owner)
      if (!host.chat.acceptanceGoal(conversation, 'goal:' + id)) continue
      const result = verdict(host, conversation, goal)
      if (!result) continue
      const item = counts.get(runId) ?? {passed: 0, failed: 0, other: 0}
      item[result]++
      counts.set(runId, item)
    } catch {
      // Incomplete old receipts and withdrawn access provide no current verdict.
    }
  }
  return counts
}
