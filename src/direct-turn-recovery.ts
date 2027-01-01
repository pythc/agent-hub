import { z } from 'zod'
import { abortable } from './abortable.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import type { SourceConfig } from './config.ts'
import { progressDigest, teamScope, type TeamCheckpoint } from './direct-team-recovery.ts'
import type { TeamTemplate } from './direct-team-template.ts'
import type { DirectWorkspaceBinding } from './direct-workspaces.ts'
import type { ModelResult } from './model.ts'
import type { Runtime } from './runtime.ts'
import type { WorkItem } from './work.ts'

export const directTicket = (id: string) => 'direct:' + id
export type TurnRef = Pick<ModelResult, 'threadId' | 'turnId'>
type RetainedAnswer = { state: 'unknown' | 'retry' } | { state: 'complete'; text: string }

const threadHistory = z.object({ id: z.string(), turns: z.array(z.unknown()) })
const turnHistory = z.object({
  status: z.string().optional(),
  state: z.string().optional(),
  error: z.unknown().optional(),
  items: z.array(z.object({ type: z.string(), phase: z.string().nullish(), text: z.unknown().optional() }))
})

/** Resolve a persisted protocol or Codex response without advancing the model session. */
function retainedTurnAnswer(history: unknown, ref: TurnRef): RetainedAnswer {
  const thread = threadHistory.safeParse(history)
  if (!thread.success || thread.data.id !== ref.threadId) return { state: 'unknown' }

  const turns = thread.data.turns.filter(turn =>
    turn && typeof turn === 'object' && 'id' in turn && turn.id === ref.turnId)
  if (turns.length !== 1) return { state: 'unknown' }
  const result = turnHistory.safeParse(turns[0])
  if (!result.success) return { state: 'unknown' }

  const turn = result.data
  const state = turn.status ?? turn.state
  if (state !== 'completed') {
    const latest = thread.data.turns.at(-1) === turns[0]
    return { state: latest && ['interrupted', 'inProgress', 'running'].includes(state ?? '') ? 'retry' : 'unknown' }
  }
  if (turn.error != null) return { state: 'unknown' }
  // Codex can append commentary after the final answer. A tool-call preamble isn't a final answer.
  const last = turn.items.findLast(item => item.type !== 'agentMessage' || item.phase !== 'commentary')
  if (last?.type !== 'agentMessage' || (last.phase != null && last.phase !== 'final_answer' && last.phase !== 'answer') ||
      typeof last.text !== 'string' || !last.text.trim()) return { state: 'unknown' }
  return { state: 'complete', text: last.text }
}

// Re-read live session state through the harness, including after an async history lookup.
interface RecoveryAccess {
  context(id: string): { conversation: ChatConversation; source: SourceConfig; workspace: DirectWorkspaceBinding }
  checkWorkspace(conversation: ChatConversation, workspace: DirectWorkspaceBinding): void
  team(conversationId: string): TeamTemplate
  checkpointBinding(conversation: ChatConversation, source: SourceConfig, run: ChatRun): string
  settle(id: string, text: string): void
}

/** Owns interrupted Direct jobs and their queued dependants. Only the harness may start inference. */
export class DirectTurnRecovery {
  constructor(
    private readonly host: Pick<Runtime, 'store' | 'permissions' | 'chat' | 'model'>,
    private readonly access: RecoveryAccess,
  ) {}

  /** Record the first effect that prevents an automatic retry, before dispatch. */
  beforeEffect(runId: string, teamMode: TeamCheckpoint['mode'] | undefined, name: string, args: unknown) {
    if (teamMode) {
      if (['direct_delegate', 'assistant_message', 'team_review', 'team_status', 'assistant_progress', 'report_checkpoint'].includes(name)) return
      if (name === 'job_control' && ['read', 'wait', 'report', 'workspace'].includes(String((args as {action?: string})?.action))) return
      // Only permission-backed operations with durable receipts can be reconciled.
      if (teamMode === 'reconcile' && ['connector_tool_call', 'workspace_shell'].includes(name)) return
    }
    const store = this.host.store
    const run = store.get<ChatRun>('chat-run', runId)!
    const checkpoint = run.directCheckpoint
    if (checkpoint && !checkpoint.effect)
      store.put('chat-run', runId, { ...run, directCheckpoint: { ...checkpoint, effect: name } })
  }

  private canRecoverTeam(run: ChatRun, conversation: ChatConversation, team: TeamCheckpoint, retried: boolean) {
    if (retried && !team.decision && !team.prepared && team.lastResume === progressDigest(team)) return false
    if (team.format !== 1 || !['read-only', 'review', 'reconcile'].includes(team.mode) ||
        !conversation.team || !run.allowSubagents || run.startPlan || run.resumeAssistantId ||
        team.scope !== teamScope(conversation.owner, run, this.access.team(conversation.id)) ||
        team.ledgers.some(l => l.snapshot.state.stopped)) return false
    if (team.mode === 'read-only' && (team.decision || team.ledgers.some(l => l.snapshot.state.entries.some(([, e]) => e.selection)))) return false
    const effects = this.host.permissions.forChat(conversation.id).filter(a => a.actor.runId === run.id)
    if (effects.some(a => !a.effectId || ['pending', 'approved'].includes(a.phase)) ||
        (effects.length && team.mode !== 'reconcile')) return false
    // Reservations that have no durable process outcome cannot be treated as successful commands.
    const shells = this.host.store.db.prepare(
      "SELECT body FROM records WHERE kind='work' AND body->>'$.assignmentId'=? AND body->>'$.kind'='shell'"
    ).all(run.id)
    for (const row of shells) {
      const job = JSON.parse(String(row.body)) as WorkItem
      if (team.mode !== 'reconcile' || !['completed', 'failed'].includes(job.state) || !Number.isInteger(job.exitCode) ||
          (team.experiment && !team.experiment.jobs.includes(job.id))) return false
    }
    return true
  }

  private canRecover(run: ChatRun) {
    if (run.remotePeer) return false
    const checkpoint = run.directCheckpoint
    if (!checkpoint || run.backgroundWork || checkpoint.effect || run.recovery?.state === 'held') return false
    if (checkpoint.retried && !checkpoint.team) return false
    try {
      const { conversation, source, workspace } = this.access.context(run.id)
      const team = checkpoint.team
      if (team && !this.canRecoverTeam(run, conversation, team, checkpoint.retried)) return false
      // Retained text alone cannot reconstruct a legacy team.
      if (!team && conversation.team && this.host.store.db.prepare(
        "SELECT 1 FROM records WHERE kind='work' AND body->>'$.assignmentId'=? AND body->>'$.stageReview' IS NOT NULL LIMIT 1"
      ).get(run.id)) return false
      this.access.checkWorkspace(conversation, workspace)
      if (!this.host.chat.canContinueDirectApproval(conversation.owner, run) ||
          checkpoint.binding !== this.access.checkpointBinding(conversation, source, run)) return false
      // A later user turn may already have advanced the very same model thread.
      const later = this.host.store.db.prepare(
        "SELECT 1 FROM jobs WHERE kind='direct' AND json_extract(payload,'$.conversationId')=? " +
        "AND rowid>(SELECT rowid FROM jobs WHERE id=?) AND state!='pending' LIMIT 1"
      ).get(conversation.id, directTicket(run.id))
      return !later
    } catch {
      return false
    }
  }

  hold(run: ChatRun, { includeQueued = true } = {}) {
    const store = this.host.store
    store.atomic(() => {
      if (store.get<ChatRun>('chat-run', run.id)?.recovery?.state === 'held') return
      this.host.chat.recovery(run.id, { state: 'held', tool: run.directCheckpoint?.effect })
      if (!includeQueued) return
      // Capture dependants once. A new message sent after the hold is the user's
      // decision to continue, even if the host restarts before picking it up.
      const queued = store.db.prepare(
        "SELECT id,json_extract(payload,'$.triggerId') AS run FROM jobs WHERE kind='direct' AND state='pending' " +
        "AND json_extract(payload,'$.conversationId')=? AND rowid>(SELECT rowid FROM jobs WHERE id=?)"
      ).all(run.conversationId, directTicket(run.id))
      for (const row of queued) {
        store.jobState(String(row.id), 'blocked', 'A preceding direct turn was interrupted before this queued message could start.')
        this.host.chat.recovery(String(row.run), { state: 'held', blockedByRunId: run.id })
      }
    })
  }

  /** Reconcile uncertain jobs on startup. The retry marker and job state commit together. */
  recover() {
    const store = this.host.store
    for (const row of store.db.prepare(
      "SELECT id,json_extract(payload,'$.triggerId') AS run,json_extract(payload,'$.conversationId') AS conversation FROM jobs WHERE kind='direct' AND state='uncertain'"
    ).all()) {
      const run = store.get<ChatRun>('chat-run', String(row.run))
      if (!run || row.id !== directTicket(run.id) || row.conversation !== run.conversationId) continue
      store.atomic(() => {
        if (run.harnessTurns?.some(turn => turn.status === 'running')) {
          run.harnessTurns = run.harnessTurns.map(turn => turn.status === 'running' ? {...turn, status:'interrupted'} : turn)
          store.put('chat-run', run.id, run)
        }
        if (run.cancelRequested || run.cancelled) {
          store.jobState(String(row.id), 'cancelled')
        } else if (this.canRecover(run)) {
          const checkpoint = run.directCheckpoint!
          const team = checkpoint.team
          store.put('chat-run', run.id, { ...run, directCheckpoint: { ...checkpoint, retried: true,
            ...(team && { team: { ...team, lastResume: progressDigest(team) } }) } })
          this.host.chat.recovery(run.id, { state: 'rebuilding' })
          store.jobState(String(row.id), 'pending')
        } else if (run.recovery?.state !== 'held') {
          this.hold(run)
        }
        for (const action of this.host.permissions.forChat(run.conversationId))
          if (action.actor.runId === run.id) this.host.permissions.cancel(action.id)
      })
    }
  }

  /** Return false only when the caller may proceed with the read-only retry. */
  async recoverAnswer(run: ChatRun, cwd: string, signal: AbortSignal) {
    const checkpoint = run.directCheckpoint!, ref = checkpoint.turn, model = this.host.model
    // Hosts that recorded no backend turn identity keep their existing read-only retry path.
    if (!ref) return false
    let recovery: RetainedAnswer = { state: 'unknown' }
    try {
      if (this.access.context(run.id).conversation.directSession?.threadId === ref.threadId && model.history) {
        const history = await abortable(model.history(ref.threadId, cwd), signal)
        recovery = retainedTurnAnswer(history, ref)
      }
    } catch {
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    const current = this.host.store.get<ChatRun>('chat-run', run.id)
    try {
      const { conversation, source } = this.access.context(run.id)
      const saved = current?.directCheckpoint
      if (!current || saved?.effect || saved?.turn?.threadId !== ref.threadId || saved.turn.turnId !== ref.turnId ||
          conversation.directSession?.threadId !== ref.threadId || this.access.checkpointBinding(conversation, source, current) !== checkpoint.binding ||
          !this.host.chat.canContinueDirectApproval(conversation.owner, current)) recovery = { state: 'unknown' }
    } catch {
      recovery = { state: 'unknown' }
    }
    if (recovery.state === 'retry') return false
    if (recovery.state === 'complete') {
      if (await this.host.chat.personalGoals.confirmObservation(run)) this.access.settle(run.id, recovery.text)
      else {
        this.host.chat.roppos.memory.experience.discard(run.id)
        this.host.store.jobState(directTicket(run.id), 'done')
      }
    } else {
      this.host.store.atomic(() => {
        if (current && !current.cancelled && !current.cancelRequested) this.hold(current)
        this.host.store.jobState(directTicket(run.id), current?.cancelled || current?.cancelRequested ? 'cancelled' : 'uncertain',
          'The interrupted model turn could not be verified')
      })
    }
    return true
  }
}
