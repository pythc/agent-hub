import { type CommandOutcome, commandRunning } from '../web/shared/task-center.ts'
import { type StoredCall, visibleCallReader } from './chat-calls.ts'
import type { ChatConversation } from './chat.ts'
import type { Runtime } from './runtime.ts'
import type { WorkItem } from './work.ts'

// Query only explicit shell receipts. Team chat snapshots can omit older calls,
// and matching by command or arrival order would conflate retries.
export function commandCalls(host: Runtime, c: ChatConversation, runId: string) {
  const visible = visibleCallReader(host, c)
  const calls: StoredCall[] = []
  for (const row of host.store.db.prepare(`SELECT id,body FROM records WHERE kind='chat-call'
      AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
      AND json_extract(body,'$.name')='workspace_shell' AND json_extract(body,'$.receipt.kind')='shell'
      ORDER BY json_extract(body,'$.startedAt'),rowid`).iterate(c.id,runId)) {
    const call = visible(String(row.id), JSON.parse(String(row.body)))
    if (call) calls.push(call)
  }
  return calls
}

const instant = (value?: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000

/** Called inside the same owner, workspace and cleanup checks as command history.
 * Never touch work.view here. Reading logs requires a separate explicit selection. */
export function commandOutcomes(host: Runtime, c: ChatConversation, runId: string, calls: StoredCall[],
  jobs: WorkItem[]) {
  const byId = new Map(jobs.map(job => [job.id, job]))
  const result = new Map<string, CommandOutcome>()
  for (const call of calls) {
    if (call.conversationId !== c.id || call.runId !== runId || call.kind !== 'tool' ||
        call.name !== 'workspace_shell' || call.permission || call.receipt?.kind !== 'shell' ||
        (call.sourceId && call.sourceId !== c.sourceId)) continue
    const job = byId.get(call.receipt.jobId)
    if (!job || result.has(job.id) || job.kind !== 'shell' || job.agentId !== call.agentId ||
        (job.backgroundSession !== undefined && job.backgroundSession !== c.id) ||
        !['starting','running','completed','failed','cancelled','interrupted'].includes(job.state)) continue
    if (c.executionMode === 'direct') {
      if (job.ticketId !== 'direct:' + runId || job.assignmentId !== runId ||
          (call.ticketId && call.ticketId !== job.ticketId)) continue
      // A newer invocation may have the same arguments and a different approval.
      if (call.shellCallKey) {
        const link = host.store.get<{id:string; conversationId:string; runId:string}>('chat-shell-call',call.shellCallKey)
        if (!link || link.conversationId !== c.id || link.runId !== runId ||
            host.memory.cleanup.blocked('chat-shell-call',call.shellCallKey,link) ||
            !host.work.matchesRequest(job,link.id)) continue
      }
    } else if (!call.ticketId || job.ticketId !== call.ticketId) continue
    const ended = job.state !== 'running' && job.state !== 'starting'
    const exit = (job.state === 'completed' || job.state === 'failed') && typeof job.exitCode === 'number' &&
      Number.isSafeInteger(job.exitCode) ? job.exitCode : undefined
    const state = job.state === 'completed' && exit !== undefined && exit !== 0 ? 'failed' : job.state
    result.set(job.id, {
      callId: call.id, state, ...(job.backgroundSession && {background:true as const}),
      ...(exit !== undefined && {exitCode:exit}),
      calledAt:call.startedAt,
      ...(ended && instant(job.endedAt) && job.endedAt >= (job.startedAt ?? job.createdAt) && {endedAt:job.endedAt}),
    })
  }
  return result
}

export function runCommands(commands: Map<string, CommandOutcome>, parked: string[] = []) {
  const tracked = new Set(parked)
  const rows: CommandOutcome[] = []
  let additional = 0
  for (const [id, job] of commands) {
    if (job.background && commandRunning(job) && !tracked.has(id)) additional++
    if (job.background || job.state !== 'completed') rows.push(job)
  }
  // Keep active work and exceptional exits ahead of finished background jobs
  // when a narrow result view initially shows only the first few commands.
  const rank = (job: CommandOutcome) => commandRunning(job) ? 0 : job.state === 'completed' ? 2 : 1
  rows.sort((a,b) => rank(a) - rank(b) || b.calledAt - a.calledAt)
  return { rows, additional }
}
