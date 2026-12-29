import { z } from 'zod'
import { visibleFileIssue } from './workspace-file-issues.ts'
import { watchHostTiming } from './backends/tool-timing.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import type { CallDetail, CallPage, CallRecord, CallTiming } from './chat-insight-contract.ts'
import { callNeedsAttention, callOutcome, callOutcomes, callSubject } from './chat-insight-contract.ts'
import { callActor, matchesCall, verbKey, type CallVerb } from './chat-call-search.ts'
import { deliveriesForCall } from './chat-delivery-links.ts'
import { permissionActionId, permissionCard, type PermissionAction } from './chat-permissions.ts'
import { peerWriteIntent } from './roppo-peers/contract.ts'
import { dispatchedReceipt } from './roppo-peers/journal.ts'
import { connectorActivity } from './connector-activity.ts'
import { commitsForCall } from './chat-commit-evidence.ts'
import { internalChatTools } from './chat-visible-tools.ts'
import { siteHostname } from './tool-sites.ts'
import { webActivityForCall } from './web-activity.ts'
import { nativeToolBatchSchema } from './backends/native-tool-batch.ts'
import { taskCallWhere, type TaskCallFilter } from './chat-task-detail.ts'
import type { ExecutionCall } from './execution-activity.ts'
import type { Runtime } from './runtime.ts'

const key = z.string().min(1).max(256)
const task = z.string().min(1).max(1000)
const instant = z.number().int().min(0).max(8_640_000_000_000_001)
const window = z.tuple([instant,instant]).refine(([a,b])=>a < b)
const search = z.union([
  z.object({choices:z.literal(true)}).strict(),
  z.object({
    actor: z.string().min(1).max(1000).optional(),
    term: z.string().trim().min(1).max(256).optional(),
    windows: z.array(window).min(1).max(6).optional(),
    actors: z.array(z.string().min(1).max(1000)).max(1024).optional(),
    verbs: z.array(z.string().min(1).max(4096)).max(512).optional(),
  }).strict().refine(s => !!s.term || (!!(s.actor || s.windows) && !s.actors && !s.verbs)),
])
const selection = {
  search: search.optional(),
  status: z.enum(['attention', ...callOutcomes]).optional(),
  tool: z.string().min(1).max(1000).optional(),
  related: key.optional(),
  before: key.optional(),
  after: key.optional(),
}
// Plain history loads earlier pages. Filtered investigations start with
// the first matching event and advance in time, including same-time ties.
const validPage = (p: {status?:string; tool?:string; related?:string; search?:z.output<typeof search>; before?:string; after?:string}) =>
  !(p.tool && p.related) && (p.status || p.tool || p.related || p.search ? !p.before : !p.after)
export const callQuery = z.union([
  z.object({call: key, task: task.optional(), toolCommands: z.literal('1').optional()}).strict(),
  z.object({task, ...selection}).strict().refine(validPage),
  z.object({run: key, ids: z.string().max(3700).transform(value => value.split(','))
    .pipe(z.array(z.string().uuid()).min(1).max(100))}).strict(),
  z.object({run: key.optional(), ...selection}).strict().refine(validPage).refine(page => !page.related || !!page.run),
])
export type CallQuery = z.output<typeof callQuery>
export type StoredCall = ExecutionCall & {conversationId: string; runId: string; toolTiming?: CallTiming; fileIssue?: CallDetail['fileIssue']; connector?: CallRecord['connector']}
const missing = () => new ChatError('call_missing', 'Tool call unavailable.', 404)
const validTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000

// Whitelist phase offsets both when persisting and when projecting a stored record. Older
// histories have no mapping between a host activity id and a provider's per-activation id.
const phaseKeys = ['arrivedAtMs', 'responseAtMs', 'queuedAtMs', 'admittedAtMs', 'invokedAtMs',
  'hostStartAtMs', 'returnedAtMs', 'receiptAtMs', 'handoffAtMs', 'nextInferenceAtMs'] as const
export function callTiming(source?: CallTiming) {
  if (!source || source.queuedAtMs === undefined) return
  let previous = 0
  const timing: CallTiming = {queuedAtMs: source.queuedAtMs}
  for (const key of phaseKeys) {
    const value = source[key]
    if (value === undefined) continue
    if (!Number.isFinite(value) || value < previous || value > Number.MAX_SAFE_INTEGER) return
    timing[key] = previous = value
  }
  return timing
}

// A parallel batch normally reaches handoff together. Keep optional writes off the
// inference path and use one transaction for that batch instead of one per call.
const writes = new WeakMap<Runtime, (() => void)[]>()
function enqueueTiming(host: Runtime, write: () => void) {
  const pending = writes.get(host)
  if (pending) { pending.push(write); return }
  const batch = [write]
  writes.set(host, batch)
  queueMicrotask(() => {
    writes.delete(host)
    try {
      host.store.atomic(() => { for (const save of batch) save() })
    } catch { /* The runtime can close before the measurements are saved. */ }
  })
}

/** Attach numeric measurements to a retained call in place, under its existing deletion
 * fence. Late callbacks cannot recreate a call, revive a deleted conversation or move it. */
export function captureToolTiming(host: Runtime, call: StoredCall) {
  const {id, name, parentId, runId, conversationId, startedAt} = call
  if (!parentId || internalChatTools.has(name)) return
  watchHostTiming(parentId, name, raw => enqueueTiming(host, () => {
    const timing = callTiming(raw)
    if (!timing) return
    const stored = host.store.get<StoredCall>('chat-call', id)
    if (!stored || stored.id !== id || stored.conversationId !== conversationId || stored.runId !== runId ||
        stored.parentId !== parentId || stored.startedAt !== startedAt || stored.name !== name ||
        stored.kind !== 'tool' || stored.state === 'running' || host.memory.cleanup.blocked('chat-call', id, stored)) return
    const conversation = host.store.get<ChatConversation>('chat-conversation', conversationId)
    if (!conversation || conversation.deletedAt !== undefined || !visibleRun(host, conversationId, runId) ||
        host.memory.cleanup.blocked('chat-conversation', conversationId, conversation)) return
    host.store.put('chat-call', id, {...stored, toolTiming: timing})
  }))
}

export function visibleRun(host: Runtime, conversationId: string, runId: string) {
  const run = host.store.get<ChatRun>('chat-run', runId)
  if (run?.id === runId && run.conversationId === conversationId && !run.feedback &&
      !host.memory.cleanup.blocked('chat-run', runId, run)) return run
}

/** Caller already checked conversation ownership. Keep the view's legacy corrected-
 * permission rule alongside the history fence and the checkpoint tool allowlist. */
export function visibleCallReader(host: Runtime, conversation: ChatConversation) {
  const runs = new Map<string, ChatRun | undefined>()
  return (id: string, call = host.store.get<StoredCall>('chat-call', id)) => {
    if (!call || call.id !== id || call.conversationId !== conversation.id || !call.runId ||
        !validTime(call.startedAt) || internalChatTools.has(call.name) ||
        host.memory.cleanup.blocked('chat-call', id, call)) return
    if (!runs.has(call.runId)) runs.set(call.runId, visibleRun(host, conversation.id, call.runId))
    const run = runs.get(call.runId)
    if (!run || (call.permission === 'pending' && run.decisionTicketId && run.permissionEpoch === undefined &&
        host.chat.directApprovalMode(conversation.owner, run) === 'full')) return
    return call
  }
}

export const reportedOnly = (call: StoredCall) =>
  call.kind === 'tool' && call.name.startsWith('opencode/') && !call.webBatch

export function measuredEnd(call: StoredCall) {
  return call.state !== 'interrupted' && call.state !== 'running' && !reportedOnly(call) &&
    validTime(call.endedAt) && call.endedAt >= call.startedAt ? call.endedAt : undefined
}

function project(call: StoredCall, parentId?: string): CallDetail {
  const {id, runId, kind, name, action, agentId, workerId, backend, model, state,
    startedAt, permission, receipt, trace, webBatch} = call
  const fileIssue = visibleFileIssue(call)
  const target = ['worker_manage', 'tool_describe', 'connector_tool_search'].includes(name) ? call.target : undefined
  return {
    id, runId, kind, name, action, target, agentId, workerId, backend, model, state,
    startedAt, endedAt: measuredEnd(call), parentId, permission,
    ...(reportedOnly(call) && {reported: true}),
    ...(fileIssue && {fileIssue}),
    ...(trace && {trace: {kind: trace.kind, label: trace.label,
      sites: Array.isArray(trace.sites) ? trace.sites.flatMap(value => siteHostname(value) ?? []) : undefined}}),
    ...(receipt && {receipt: receipt.kind === 'shell' ? {kind: receipt.kind, jobId: receipt.jobId} :
      {kind: receipt.kind, count: receipt.count}}),
    ...(Array.isArray(webBatch?.items) && {nativeBatch: {
      completed: webBatch.items.filter(item => item?.status === 'completed').length,
      failed: webBatch.items.filter(item => item?.status === 'failed').length,
      skipped: webBatch.items.filter(item => item?.status === 'skipped').length,
    }}),
  }
}

function webSources(host: Runtime, c: ChatConversation, call: StoredCall): CallRecord['web'] {
  const activity = webActivityForCall(host,c.id,c.executionMode === 'direct',call)
  if (!activity || !['search','read'].includes(activity.kind) || !Array.isArray(activity.sources)) return
  // Do not forward persisted URLs, labels, search text or page contents.
  const sites = [...new Set(activity.sources.flatMap(source => {
    const site = siteHostname(source?.url)?.replace(/^www\./, '')
    return site ? [site] : []
  }))]
  return {kind:activity.kind, sites, ...(activity.kind === 'search' && Number.isSafeInteger(activity.queryCount) &&
    activity.queryCount > 0 && {queryCount:activity.queryCount})}
}

function pageReceipts(call: StoredCall): CallRecord['pageReceipts'] {
  if (call.name !== 'opencode/webfetch_batch' || call.permission || !call.webBatch) return
  const end = measuredEnd(call), batch = nativeToolBatchSchema.safeParse(call.webBatch)
  if (end === undefined || !batch.success ||
      batch.data.items.some(item => item.queuedAt < call.startedAt || item.endedAt > end)) return
  // The target digest cannot tell the user which page this was. Only the
  // item order, times and enumerated outcomes are part of the public detail.
  return batch.data.items.map(({status,startedAt,endedAt,httpStatus,failure,reused}) =>
    ({status,startedAt,endedAt,httpStatus,failure,reused}))
}

// Resolve only the two host invocations explicitly recorded by the gate. Other
// calls, including replays, can share the same run, name, arguments and clock.
function remoteApprovalForCall(host: Runtime, conversation: ChatConversation, call: StoredCall): CallRecord['remoteApproval'] {
  if (call.name !== 'roppo_remote' || call.kind !== 'tool' || (call.action !== 'send' && call.action !== 'stop') ||
      call.ticketId || call.agentId || !call.triggerId || conversation.archived || conversation.roppoDelivery ||
      conversation.executionMode !== 'direct') return
  const run = visibleRun(host, conversation.id, call.runId)
  if (!run?.localUi || run.remotePeer || run.roppoDelivery) return
  const rows = host.store.db.prepare(`SELECT id,body FROM records WHERE kind='chat-permission'
    AND json_extract(body,'$.actor.conversationId')=? AND json_extract(body,'$.actor.runId')=?
    AND json_extract(body,'$.tool')='roppo_remote'
    AND (json_extract(body,'$.remoteRequestCallId')=? OR json_extract(body,'$.remoteExecutionCallId')=?)
    LIMIT 2`).all(conversation.id, call.runId, call.id, call.id)
  if (rows.length !== 1) return
  const item = rows[0]!
  const approval = JSON.parse(String(item.body)) as PermissionAction
  const { actor, args, facts, id } = approval
  if (id !== item.id || approval.automatic !== false || actor.triggerId !== call.triggerId ||
      actor.ticketId !== call.ticketId || actor.agentId !== call.agentId ||
      (call.workerId && actor.workerId !== call.workerId) || !peerWriteIntent.safeParse(args).success ||
      call.action !== args.action || facts?.action !== args.action || facts.conversation !== args.conversation ||
      id !== permissionActionId(actor, call.name, args, facts) ||
      host.memory.cleanup.blocked('chat-permission', id, approval)) return
  const state = permissionCard(approval).state
  if (state === 'approved' && approval.approved !== true) return
  const receipt = state === 'approved' && approval.remoteDispatch === 'started'
    ? dispatchedReceipt(host.store, conversation.owner, approval) : undefined
  return { id, state: state === 'expired' ? 'closed' : state, ...(receipt && {receipt:receipt.state}) }
}

// Called only after the original approval itself has passed visibility checks.
export function remoteApprovalCall(host: Runtime, conversation: ChatConversation, id: string) {
  const record = host.store.get<PermissionAction>('chat-permission', id)
  const callId = record?.remoteExecutionCallId ?? record?.remoteRequestCallId
  if (typeof callId !== 'string') return
  const call = visibleCallReader(host,conversation)(callId)
  if (call && remoteApprovalForCall(host,conversation,call)?.id === id) return callId
}

export function inspectChatCalls(host: Runtime, conversation: ChatConversation, input: CallQuery,
  shellCommand: (call: StoredCall) => string | undefined, scope?: TaskCallFilter, limit = 100): CallPage | CallRecord {
  const db = host.store.db
  if (('task' in input ? input.task : undefined) !== scope?.task || scope && scope.conversationId !== conversation.id)
    throw missing()
  const member = (id: string) => !scope || db.prepare(`SELECT 1 FROM records WHERE kind='chat-call'
    AND json_extract(body,'$.conversationId')=? AND id=? AND ${taskCallWhere}`).get(conversation.id,id,...scope.params)
  const visible = visibleCallReader(host, conversation)
  const parents = new Map<string, StoredCall | undefined>()
  const parentOf = (call: StoredCall) => {
    if (!call.parentId || call.parentId === call.id) return
    if (!parents.has(call.parentId)) parents.set(call.parentId, visible(call.parentId))
    const parent = parents.get(call.parentId)
    return parent?.runId === call.runId ? parent : undefined
  }
  if ('call' in input) {
    const call = visible(input.call)
    if (call?.kind !== 'tool' || !member(call.id)) throw missing()
    const candidate = parentOf(call)
    const parent = candidate && member(candidate.id) ? candidate : undefined
    const detail = project(call, parent?.id)
    const command = call.name === 'workspace_shell' && call.receipt?.kind === 'shell' && !call.permission
      ? host.chat.commandsForRun(conversation.id,conversation.owner,call.runId,call).get(call.receipt.jobId) : undefined
    // Once a root job has a receipt, use its current history grant for the
    // command as well. Child workspace commands retain their separate check.
    if (input.toolCommands && conversation.executionMode === 'direct' &&
        (command || call.agentId || call.receipt?.kind !== 'shell')) detail.shellCommand = shellCommand(call)
    const web = webSources(host,conversation,call)
    const pages = pageReceipts(call)
    const screenshot = call.state === 'completed' && !call.permission && call.analysisImageIds
      ? host.chat.toolImages.capture(call) : undefined
    const remoteApproval = remoteApprovalForCall(host, conversation, call)
    const deliveries = deliveriesForCall(host, conversation.id, call.runId, call.id)
    const commits = commitsForCall(host, conversation.id, call.runId, call.id)
    const connector = connectorActivity(call, call.connector)
    return {call: detail, parent: parent && project(parent), timing: callTiming(call.toolTiming),
      ...(command && {command}),
      ...(web && {web}), ...(screenshot && {screenshot}), ...(pages && {pageReceipts:pages}),
      ...(deliveries.length && {deliveries}), ...(commits.length && {commits}), ...(remoteApproval && {remoteApproval}),
      ...(connector && {connector})}
  }

  // Validate the anchor and cursor against the same scope and outcome as
  // the data. Never accept a caller-supplied sort time or raw path.
  const where = ["kind='chat-call'", "json_extract(body,'$.conversationId')=?", "json_extract(body,'$.kind')='tool'"]
  const params: (string | number | null)[] = [conversation.id]
  const run = 'run' in input ? input.run : undefined
  const filter = 'ids' in input ? {} : input
  const forward = !!(filter.status || filter.related || filter.tool || filter.search)
  const choices = filter.search && 'choices' in filter.search
  const criteria = filter.search && !('choices' in filter.search) ? filter.search : undefined
  const accepts = criteria && matchesCall(criteria)
  const anchor = filter.related ? visible(filter.related) : undefined
  if (filter.related && (anchor?.kind !== 'tool' || (run && anchor.runId !== run) || !member(anchor.id))) throw missing()
  const name = anchor?.name ?? filter.tool
  const subject = anchor && callSubject(project(anchor))
  const matches = (detail: CallDetail) => {
    if ((name && detail.name !== name) || (subject && callSubject(detail) !== subject)) return false
    if (accepts && !accepts(detail)) return false
    if (!filter.status) return true
    const state = callOutcome(detail)
    return filter.status === 'attention' ? callNeedsAttention(state) : state === filter.status
  }
  if (scope) {
    where.push(taskCallWhere)
    params.push(...scope.params)
  } else if (run) {
    if (!visibleRun(host, conversation.id, run)) throw missing()
    where.push("json_extract(body,'$.runId')=?")
    params.push(run)
  }
  if (name) {
    where.push("json_extract(body,'$.name')=?")
    params.push(name)
  }
  if (criteria?.windows) {
    // Seek through chat_call_turn or chat_call_conversation. A repeated
    // local hour can split the exact range into two disjoint windows.
    where.push("json_extract(body,'$.startedAt')>=? AND json_extract(body,'$.startedAt')<?")
    params.push(Math.min(...criteria.windows.map(w=>w[0])),Math.max(...criteria.windows.map(w=>w[1])))
  }
  if ('ids' in input) {
    where.push('id IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(input.ids))
  } else if (input.before || input.after) {
    const cursor = visible(input.before ?? input.after!)
    if (cursor?.kind !== 'tool' || (run && cursor.runId !== run) || !member(cursor.id) || !matches(project(cursor))) throw missing()
    // SQLite does not always seek into expression indexes for a tuple
    // comparison. Give it the time bound and preserve exact rowid ties.
    const direction = forward ? '>' : '<'
    where.push(`json_extract(body,'$.startedAt') ${direction}= ? AND
      (json_extract(body,'$.startedAt'),rowid) ${direction} (?,(SELECT rowid FROM records WHERE kind='chat-call' AND id=?))`)
    params.push(cursor.startedAt, cursor.startedAt, cursor.id)
  }
  const order = forward ? 'ASC' : 'DESC'
  const rows = db.prepare("SELECT id,body FROM records WHERE " + where.join(' AND ') +
    ` ORDER BY json_extract(body,'$.startedAt') ${order},rowid ${order}`).iterate(...params)
  const calls: CallDetail[] = []
  const actors = new Set<string>()
  const verbs = new Map<string,CallVerb>()
  let seen = 0, previous: string | undefined
  let cursor: string | undefined
  let unlinked = false
  for (const row of rows) {
    const id = String(row.id)
    const raw = JSON.parse(String(row.body)) as StoredCall
    if (scope && !raw.runId && raw.id === id && validTime(raw.startedAt) && !internalChatTools.has(raw.name) &&
        !host.memory.cleanup.blocked('chat-call',id,raw)) unlinked = true
    const call = visible(id, raw)
    if (!call) continue
    const detail = project(call)
    if (!matches(detail)) continue
    if (choices) {
      // A bounded, on-demand directory of visible filter options. Do not
      // fetch parents, commands or file evidence for these lookups.
      if (seen++ === 4096 || actors.size >= 512 || verbs.size >= 512) { cursor = previous; break }
      previous = id
      actors.add(callActor(detail))
      const key = verbKey(detail)
      if (!verbs.has(key)) verbs.set(key,{name:detail.name,action:detail.action,
        ...(detail.trace && {trace:{kind:detail.trace.kind}})})
      continue
    }
    if (calls.length === limit) { cursor = calls.at(-1)!.id; break }
    // Task parents are checked on drill-down. Do not run the recursive
    // membership query for every list row or return out-of-task parent ids.
    if (!scope) detail.parentId = parentOf(call)?.id
    calls.push(detail)
  }
  return {calls: forward ? calls : calls.reverse(), ...(forward ? {after:cursor} : {before:cursor}),
    ...(choices && {choices:{actors:[...actors],verbs:[...verbs.values()]}}),
    ...(unlinked && {unlinked:true as const})}
}
