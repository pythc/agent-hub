import type { ChatConversation } from './chat.ts'
import type { CommitEvidence } from '../web/shared/delivery-evidence.ts'
import type { ChatCommit } from './chat-commit-trail.ts'
import { deliveryRun, taskSource, visibleCall } from './chat-delivery-links.ts'
import { permissionActionId, type PermissionAction } from './chat-permissions.ts'
import type { GoalDelivery } from './goal-verification.ts'
import type { Runtime } from './runtime.ts'
import type { CodeReceipt } from './project-code.ts'

const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
export type {CommitEvidence}

export function projectEvidence(host: Runtime, chat: ChatConversation, delivery: GoalDelivery): CommitEvidence | undefined {
  const { ticketId, triggerId, goalId } = delivery
  const ticket = host.store.tickets.get(ticketId)
  const origin = taskSource(host, chat.id, ticketId)
  if (!origin || !deliveryRun(host,chat.id,origin.runId) || host.taskAuthority(ticketId)?.parentTrigger !== triggerId ||
      host.memory.cleanup.blocked('goal-delivery', ticketId, delivery) ||
      ticket?.assignments.at(-1)?.id !== delivery.assignmentId ||
      delivery.inputRevision !== (host.scopes.ownership(ticketId)?.dataRevision ?? 1)) return
  const saved = host.goals.get(goalId)
  const goal = saved && host.goals.visibleGoal(saved)
  if (goal?.id !== goalId || goal.project?.sourceId !== chat.sourceId || goal.scopeId !== delivery.scopeId ||
      !goal.taskIds.includes(ticketId) || host.memory.cleanup.blocked('router-goal', goalId, goal)) return
  const record = host.store.get<CodeReceipt>('project-commit', delivery.id)
  if (!record || record.id !== delivery.id || record.ticketId !== ticketId || record.goalId !== goalId ||
      !record.head || !commitId.test(record.head) || host.memory.cleanup.blocked('project-commit', record.id, record)) return
  const exit = record.test?.exit
  const check = exit === 0 && !record.error ? 'passed' : Number.isInteger(exit) && exit !== 0 ? 'failed' : undefined
  return {kind: 'project', sha: record.head, runId: origin.runId, check}
}

function sourceCall(host: Runtime, action: PermissionAction) {
  const { actor, publicationCallId: id, tool } = action
  if (!id || permissionActionId(actor,tool,action.args,action.facts) !== action.id) return
  const call = visibleCall(host,actor.conversationId,actor.runId,id)
  if (call && call.name === tool && call.state === 'completed' && !call.permission &&
      call.ticketId === actor.ticketId && call.agentId === actor.agentId &&
      (!call.workerId || call.workerId === actor.workerId) &&
      (!call.triggerId || call.triggerId === actor.triggerId)) return id
}

function confirmedPush(host: Runtime, chat: ChatConversation, action: PermissionAction, remote?: string): CommitEvidence | undefined {
  if (!action.actor || !action.args || !action.facts) return
  const {runId, conversationId, ticketId, workerId, triggerId, agentId} = action.actor
  const sha = action.facts.sha
  const draft = action.tool === 'draft_pr_publish'
  if (conversationId !== chat.id || !deliveryRun(host, chat.id, runId) || !triggerId ||
      (!draft && (action.tool !== 'github_git' || action.args.action !== 'push')) ||
      action.phase !== 'complete' || !action.approved || !action.receipt?.success || action.receipt.permission ||
      !sha || !commitId.test(sha) || !action.facts.target || !action.facts.branch ||
      (!draft && action.args.repository !== action.facts.target) ||
      (action.args.branch && action.args.branch !== action.facts.branch) ||
      (remote && remote.toLowerCase() !== action.facts.target.toLowerCase()) ||
      host.memory.cleanup.blocked('chat-permission', action.id, action) ||
      (ticketId && !taskSource(host, chat.id, ticketId, runId))) return
  // Read only structured host publication results. Never parse shell output,
  // commit messages, model claims or a generic connector response as evidence.
  try {
    const current = host.chat.permissionActor(triggerId,ticketId,agentId)
    if (current?.runId !== runId || current.conversationId !== conversationId || current.workerId !== workerId) return
    const receipt = JSON.parse(action.receipt.contentItems[0]?.text ?? '')
    if (receipt?.sha !== sha || receipt.repository !== action.facts.target || receipt.branch !== action.facts.branch) return
    if (draft) {
      if (!ticketId || receipt.ticketId !== ticketId || receipt.sourceId !== chat.sourceId ||
          receipt.phase !== 'draft' || !Number.isSafeInteger(receipt.number) || receipt.number < 1) return
      const key = ticketId + ':' + receipt.branch
      const published = host.store.get<{phase:string;ticketId:string;sourceId:string;branch:string;sha:string;
        repository:string;number:number;confirmedAt:number}>('pr-delivery',key)
      if (published?.phase !== 'draft' || published.ticketId !== ticketId || published.sourceId !== chat.sourceId ||
          published.repository !== receipt.repository || published.sha !== sha || published.branch !== receipt.branch ||
          !Number.isSafeInteger(published.confirmedAt) || published.confirmedAt !== receipt.confirmedAt ||
          published.number !== receipt.number || host.memory.cleanup.blocked('pr-delivery',key,published)) return
    } else if (receipt.status !== 'complete') return
    const callId = sourceCall(host,action)
    return {kind:'push',runId,sha,...(callId && {callId})}
  } catch { /* Removed grant or unreadable legacy receipt. */ }
}

function collect(host: Runtime, chat: ChatConversation, target: { runId: string } | { repository: string; hashes: string[] }) {
  const byRun = 'runId' in target
  const remote = !byRun && target.repository.startsWith('github:') ? target.repository.slice(7) : undefined
  const values = byRun ? target.runId : JSON.stringify(target.hashes)
  const evidence: CommitEvidence[] = []
  const pushRows = host.store.db.prepare(`SELECT id,body FROM records WHERE kind='chat-permission'
    AND json_extract(body,'$.actor.conversationId')=? AND json_extract(body,'$.phase')='complete'
    AND (json_extract(body,'$.tool')='draft_pr_publish' OR
      (json_extract(body,'$.tool')='github_git' AND json_extract(body,'$.args.action')='push'))
    AND ${byRun ? "json_extract(body,'$.actor.runId')=?" : "json_extract(body,'$.facts.sha') IN (SELECT value FROM json_each(?))"}
    ORDER BY rowid DESC LIMIT 128`).all(chat.id, values)
  for (const row of pushRows) {
    const action: PermissionAction = JSON.parse(String(row.body))
    if (row.id !== action.id) continue
    const item = confirmedPush(host, chat, action, remote)
    if (item) evidence.push(item)
  }
  if (!remote && host.store.db.prepare("SELECT 1 FROM records WHERE kind='project-commit' LIMIT 1").get()) {
    // Delegated goals use an internal follow-up trigger. Match the same
    // operator-visible goal and run as Chat instead of treating it as a new run.
    const goals = host.chat.projectGoalIds(chat, byRun ? target.runId : undefined)
    const proposals = host.store.db.prepare(`SELECT d.body FROM records d
      JOIN records c ON c.kind='project-commit' AND c.id=json_extract(d.body,'$.id')
      WHERE d.kind='goal-delivery' AND json_extract(d.body,'$.goalId') IN (SELECT value FROM json_each(?))
      AND (? IS NULL OR json_extract(c.body,'$.head') IN (SELECT value FROM json_each(?)))
      ORDER BY d.rowid DESC LIMIT 128`).all(JSON.stringify(goals), byRun ? null : values, byRun ? null : values)
    for (const row of proposals) {
      const item = projectEvidence(host, chat, JSON.parse(String(row.body)))
      if (item && (!byRun || item.runId === target.runId)) evidence.push(item)
    }
  }
  return [...new Map(evidence.map(item => [[item.kind,item.runId,item.sha,item.check,item.callId].join('|'),item])).values()]
}

/** Only call after the operator's access to the selected chat has been established. */
export function commitEvidenceForRun(host: Runtime, conversationId: string, runId: string) {
  const chat = host.store.get<ChatConversation>('chat-conversation', conversationId)
  if (chat?.id !== conversationId || chat.deletedAt !== undefined ||
      host.memory.cleanup.blocked('chat-conversation', conversationId, chat) || !deliveryRun(host, conversationId, runId)) return []
  return host.scopes.readOnly(() => host.memory.readOnly(() => collect(host, chat, {runId})))
}

export function commitsForCall(host: Runtime, conversationId: string, runId: string, callId: string) {
  const call = visibleCall(host,conversationId,runId,callId)
  if (!call || (call.name !== 'github_git' && call.name !== 'draft_pr_publish')) return []
  return commitEvidenceForRun(host,conversationId,runId)
    .filter(item => item.callId === callId)
    .map(({kind,sha}) => ({kind,sha}))
}

export function linkCommitHistory(host: Runtime, chat: ChatConversation, repository: string, commits: ChatCommit[]) {
  const visible = commits.flatMap(item => [item,...item.commits ?? []])
  if (!visible.length) return
  const records = host.scopes.readOnly(() => host.memory.readOnly(() =>
    collect(host, chat, {repository, hashes: visible.map(item => item.id)})))
  for (const entry of visible) {
    const links = records.filter(receipt => receipt.sha === entry.id)
    if (links.length) entry.evidence = links
  }
}
