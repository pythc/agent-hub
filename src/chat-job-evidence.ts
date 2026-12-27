import { type CommandOutcome, commandRunning } from '../web/shared/task-center.ts'
import type { StatementSync } from 'node:sqlite'
import { type StoredCall, visibleCallReader } from './chat-calls.ts'
import { ChatError } from './chat-errors.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import type { ContextManifest } from './router-memory.ts'
import type { Runtime } from './runtime.ts'
import type { WorkItem } from './work.ts'

/** Construct inside one synchronous, owner-checked read. Both the terminal
 * and receipt views use the same workspace and retained-task authorization.
 * A receipt additionally needs a current root-command grant in this workspace. */
export function shellHistory(host: Runtime, c: ChatConversation, mode: 'terminal' | 'receipts') {
  const {store,memory} = host
  const root = host.chat.workbenchRoot(c.id,c.owner)
  const cleaning = store.historyFence.current().roots.size > 0
  const hidden = (kind: string, id: string) => memory.cleanup.blocked(kind,id,cleaning ? store.get(kind,id) : undefined)
  if (c.executionMode === 'direct') {
    const contextId = c.directSession?.contextId
    if (contextId) {
      const manifest = store.get<ContextManifest>('context-manifest',contextId)
      if (!manifest) throw new ChatError('jobs_unavailable','Job history is unavailable.',404)
      memory.validate(manifest)
    }
    // Group once per conversation. Do not load approval arguments, previous
    // outputs or even other tool grants to find the immutable request IDs.
    const permissions = new Map<string,{bound: Map<string,string>; unbound: string[]}>()
    for (const row of store.db.prepare(`SELECT id,json_extract(body,'$.actor.runId') AS turn,
        json_extract(body,'$.jobId') AS job,json_extract(body,'$.phase') AS phase,
        json_extract(body,'$.actor.ticketId') AS ticket,json_extract(body,'$.actor.agentId') AS agent
        FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.conversationId')=?
          AND json_extract(body,'$.tool')='workspace_shell' AND json_extract(body,'$.id')=id ORDER BY rowid`).iterate(c.id)) {
      if (typeof row.turn !== 'string' || typeof row.id !== 'string' ||
          (mode === 'receipts' && (row.ticket || row.agent || !['complete','executing','uncertain'].includes(String(row.phase)))) ||
          hidden('chat-permission',row.id)) continue
      let grants = permissions.get(row.turn)
      if (!grants) permissions.set(row.turn,grants = {bound:new Map(),unbound:[]})
      if (!row.job) grants.unbound.push(row.id)
      else if (typeof row.job === 'string') grants.bound.set(row.job,row.id)
    }
    return (onlyRun?: string) => {
      const jobs: WorkItem[] = []
      for (const id of onlyRun ? [onlyRun] : permissions.keys()) {
        const grants = permissions.get(id)
        if (!grants) continue
        const run = store.get<ChatRun>('chat-run',id)
        if (!run || run.id !== id || run.conversationId !== c.id || run.executionMode !== 'direct' ||
            run.cancelled || run.cancelRequested || memory.cleanup.blocked('chat-run',id,run)) continue
        if (!host.chat.acceptsProjectSource(c.sourceId,'direct',run.router?.backendId,c.actor)) continue
        try {
          const mandate = host.routerIngress.directAuthority(id,c.discussion)
          if (mandate.actor.id !== c.actor || mandate.actor.source !== c.sourceId) continue
        } catch { continue }
        for (const job of host.work.shellCommands('direct:'+id)) {
          if (job.assignmentId !== id || job.agentId || (mode === 'receipts' && job.cwd !== root) ||
              memory.cleanup.blocked('work',job.id,job)) continue
          const receipt = grants.bound.get(job.id)
          if (receipt ? host.work.matchesRequest(job,receipt) :
              grants.unbound.some(request => host.work.matchesRequest(job,request))) jobs.push(job)
        }
      }
      return jobs
    }
  }
  const tickets = new Map<string,string[]>()
  for (const row of store.db.prepare(`SELECT id,json_extract(body,'$.parentTrigger') AS turn,
      json_extract(body,'$.ticketId') AS ticket FROM records WHERE kind='worker-assignment'
      AND json_extract(body,'$.discussion')=? ORDER BY rowid`).iterate(c.discussion)) {
    if (typeof row.turn !== 'string' || !row.turn || typeof row.ticket !== 'string' || !row.ticket || row.ticket !== row.id ||
        hidden('worker-assignment',String(row.id))) continue
    const group = tickets.get(row.turn) ?? []
    group.push(row.ticket)
    tickets.set(row.turn,group)
  }
  return (onlyRun?: string) => {
    const jobs: WorkItem[] = []
    for (const id of onlyRun ? [onlyRun] : tickets.keys()) {
      const run = store.get<ChatRun>('chat-run',id)
      if (!run || run.id !== id || run.conversationId !== c.id || memory.cleanup.blocked('chat-run',id,run)) continue
      for (const ticketId of tickets.get(id) ?? []) {
        try {
          const ctx = host.chat.retained.context(id)
          if (!host.chat.retained.taskAllowed(ctx,c,ticketId)) continue
          const saved = store.get<{manifest:ContextManifest}>('task-context',ticketId)
          if (ctx.scoped && (!saved || saved.manifest.scopeId !== ctx.scoped.route.scopeId ||
              saved.manifest.entryId !== ctx.scoped.route.entryId)) continue
          if (saved) memory.validate(saved.manifest)
        } catch { continue }
        const prior = store.get<{at:number}>('task-continuation',ticketId)
        for (const job of host.work.shellCommands(ticketId))
          if ((!prior || job.createdAt > prior.at) && !memory.cleanup.blocked('work',job.id,job)) jobs.push(job)
      }
    }
    return jobs
  }
}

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

type JobStatus = Pick<CommandOutcome,'state' | 'background' | 'exitCode'>
function commandStatus(state: unknown, background: boolean, code: unknown): JobStatus | undefined {
  if (state !== 'starting' && state !== 'running' && state !== 'completed' && state !== 'failed' &&
      state !== 'cancelled' && state !== 'interrupted') return
  const exit = (state === 'completed' || state === 'failed') && typeof code === 'number' &&
    Number.isSafeInteger(code) ? code : undefined
  return {
    state:state === 'completed' && exit !== undefined && exit !== 0 ? 'failed' : state,
    ...(background && {background:true as const}), ...(exit !== undefined && {exitCode:exit}),
  }
}

/** Called inside the same owner, workspace and cleanup checks as command history.
 * Never touch work.view here. Reading logs requires a separate explicit selection. */
export function commandOutcomes(host: Runtime, c: ChatConversation, runId: string, calls: StoredCall[],
  jobs: WorkItem[], by: 'job' | 'call' = 'job') {
  const byId = new Map(jobs.map(job => [job.id, job]))
  const result = new Map<string, CommandOutcome>()
  for (const call of calls) {
    if (call.conversationId !== c.id || call.runId !== runId || call.kind !== 'tool' ||
        call.name !== 'workspace_shell' || call.permission || call.receipt?.kind !== 'shell' ||
        (call.sourceId && call.sourceId !== c.sourceId)) continue
    const job = byId.get(call.receipt.jobId)
    if (!job || (by === 'job' && result.has(job.id)) || job.kind !== 'shell' || job.agentId !== call.agentId ||
        (job.backgroundSession !== undefined && job.backgroundSession !== c.id)) continue
    const status = commandStatus(job.state,!!job.backgroundSession,job.exitCode)
    if (!status) continue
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
    const ended = status.state !== 'running' && status.state !== 'starting'
    result.set(by === 'job' ? job.id : call.id, {
      callId:call.id, calledAt:call.startedAt, ...status,
      ...(ended && instant(job.endedAt) && job.endedAt >= (job.startedAt ?? job.createdAt) && {endedAt:job.endedAt}),
    })
  }
  return result
}

/** Search pages are snapshots. Retain only the projected facts for the
 * lifetime of this read, keyed by original call even on a replayed receipt. */
export function commandSearchReader(host: Runtime, c: ChatConversation) {
  let history: ReturnType<typeof shellHistory> | null | undefined
  let candidate: StatementSync | undefined
  const runs = new Map<string,Map<string,CommandOutcome>>()
  return (call: StoredCall, possible?: (status: JobStatus) => boolean) => {
    if (call.name !== 'workspace_shell' || call.receipt?.kind !== 'shell' || call.permission ||
        typeof call.receipt.jobId !== 'string' || call.conversationId !== c.id || history === null) return
    const {runId} = call
    if (!runs.has(runId)) {
      // Avoid opening hundreds of completed turns for an exit-code or state
      // filter. Only reject candidates here. An exact job/turn lookup cannot
      // grant access, and a match must be verified again after authorization.
      if (possible && c.executionMode === 'direct') {
        candidate ??= host.store.db.prepare(`SELECT json_extract(body,'$.state') AS state,
          json_extract(body,'$.backgroundSession') AS session,
          CASE WHEN json_type(body,'$.exitCode') IN ('integer','real')
            THEN CAST(json_extract(body,'$.exitCode') AS REAL) END AS code
          FROM records WHERE kind='work' AND id=? AND json_extract(body,'$.ticketId')=?
            AND json_extract(body,'$.assignmentId')=? AND json_extract(body,'$.kind')='shell'
            AND json_type(body,'$.state')='text' AND (json_type(body,'$.backgroundSession') IS NULL
              OR json_type(body,'$.backgroundSession')='text')`)
        const row = candidate.get(call.receipt.jobId,'direct:'+runId,runId)
        const status = row && commandStatus(row.state,row.session === c.id,row.code)
        if (!status || !possible(status)) return
      }
      try {
        history ??= shellHistory(host,c,'receipts')
        const jobs = history(runId)
        runs.set(runId,jobs.length ? commandOutcomes(host,c,runId,commandCalls(host,c,runId),jobs,'call') : new Map())
      } catch {
        // Same policy as single-call inspection. A revoked grant or missing
        // workspace cannot turn an unverified receipt into a successful job.
        if (!history) history = null
        runs.set(runId,new Map())
      }
    }
    return runs.get(runId)?.get(call.id)
  }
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
