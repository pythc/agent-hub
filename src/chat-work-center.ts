import { z } from 'zod'
import type { ChatConversation, ChatMessage, ChatRun, ChatSessions } from './chat.ts'
import type { RouterGoal } from './router-goals.ts'
import type { VerificationRound } from './goal-verification.ts'
import type { Runtime } from './runtime.ts'
import type { ChatSchedule } from './chat-schedules.ts'
import type { TaskActivity } from './chat-task-activity.ts'
import { approvalHistoryPage, type HistoryCursor } from './chat-approval-history.ts'
import { sidebarPreviewText } from './chat-sidebar.ts'
import { transcriptText } from './chat-checkpoints.ts'
import { editBlocks, editFacts, editInput } from './direct-files.ts'
import { permissionCard, type PermissionAction } from './chat-permissions.ts'
import { dispatchedReceipt } from './roppo-peers/journal.ts'
import { storedToolIdentity } from './tool-names.ts'
import { ChatError } from './chat-errors.ts'
import { localDirectInput, type TurnOrigin } from './chat-steering.ts'
import { visibleRun } from './chat-calls.ts'
import { runInsights } from './chat-insights.ts'
import { comparisonModels } from './comparison-models.ts'
import { runCommands } from './chat-job-evidence.ts'
import type { RunInsights } from './chat-insight-contract.ts'
import type { BranchOutcome, BranchTurn } from '../web/shared/branch-outcome.ts'
import { commandRunning, isResultReply, workViews, type WorkEntry, type WorkGroup, type WorkPage, type WorkCheckRound, type WorkResult } from '../web/shared/task-center.ts'

const pageSize = 20
export const workQuery = z.object({
  view: z.enum(workViews).default('all'),
  q: z.string().trim().max(120).optional(),
  conversation: z.string().uuid().optional(),
  result: z.enum(['approved', 'denied', 'answered', 'closed']).optional(),
  before: z.string().min(1).max(4096).optional(),
}).strict()
export type WorkQuery = z.infer<typeof workQuery>

type WorkRead = {
  activities(c: ChatConversation): TaskActivity[]
  answered(c: ChatConversation, questionId: string): boolean
  requests(c: ChatConversation, business: boolean): WorkEntry[]
  schedules(c: ChatConversation): ChatSchedule[]
}

const priority: Record<WorkGroup, number> = { attention: 2, running: 3, scheduled: 4, history: 5, approvals: 6 }
const marker = z.tuple([z.number().int().min(0).max(6), z.number().finite(), z.string().min(1).max(2048)])
const position = (item: WorkEntry): z.infer<typeof marker> =>
  [item.kind === 'request' && item.state !== 'optional' ? 0 : item.state === 'uncertain' ? 1 : priority[item.group],
    item.at, item.kind === 'decision' ? item.id : JSON.stringify([item.conversationId, item.kind, item.id])]
function readCursor(before?: string) {
  if (before === undefined) return
  try { return marker.parse(JSON.parse(Buffer.from(before, 'base64url').toString())) }
  catch { throw new ChatError('work_cursor', 'Invalid work list cursor.', 400) }
}
function compare([rank, at, key]: z.infer<typeof marker>, [other, time, id]: z.infer<typeof marker>) {
  return rank - other || time - at || (key === id ? 0 : key > id ? -1 : 1)
}

const active = new Set(['running', 'background', 'queued', 'pending', 'cancel_requested', 'active', 'reviewing', 'rebuilding'])
const attention = new Set(['needs_input', 'review_expired', 'held', 'uncertain', 'blocked', 'paused', 'failed', 'interrupted'])
function category(state: string): WorkGroup {
  return active.has(state) ? 'running' : attention.has(state) ? 'attention'
    : ['planned', 'scheduled', 'waiting', 'watching'].includes(state) ? 'scheduled' : 'history'
}

// A grant can be complete as soon as a shell starts. Read its durable job
// outcome using the same ticket check as the original approval detail.
function operationState(host: Runtime, id: string) {
  const action = host.store.get<PermissionAction>('chat-permission', id)
  if (!action || host.memory.cleanup.blocked('chat-permission', id, action)) return
  if (action.phase === 'uncertain' && action.tool !== 'roppo_remote') return 'uncertain'
  if (action.jobId && host.memory.cleanup.blocked('work', action.jobId,
    host.store.historyFence.current().roots.size ? host.store.get('work', action.jobId) : undefined)) return
  const {executionState:state, executionRecorded} = permissionCard(action, host.store)
  if (executionRecorded === false) return 'unrecorded'
  if (state === 'complete' && action.tool === 'roppo_remote')
    return action.args?.action === 'send' ? 'remote_accepted' : action.args?.action === 'stop' ? 'remote_stopped' : 'uncertain'
  if (state === 'approved') return 'ready'
  if (['cancelled','executing','failed','uncertain','not_sent'].includes(state)) return state
}

/** Include a query handle only for a real dispatched operation owned by this history item. */
export function approvalPeerReceipt(host: Runtime, owner: string, conversation: string, id: string) {
  const saved = host.store.get<PermissionAction>('chat-permission', id)
  if (!saved || saved.id !== id || saved.tool !== 'roppo_remote' || saved.automatic || !saved.approved ||
      saved.actor?.conversationId !== conversation || !['uncertain','complete'].includes(saved.phase) ||
      saved.remoteDispatch !== 'started' || host.memory.cleanup.blocked('chat-permission', id, saved)) return
  return dispatchedReceipt(host.store, owner, saved)
}

function unknownRuns(host: Runtime, conversations: string[], runIds?: readonly string[]) {
  const runs = new Set<string>()
  // Exclude intact shell jobs in SQL. Older records can have only a receipt,
  // so let permissionCard recover the actual outcome for those records.
  const rows = host.store.db.prepare(`SELECT a.id,r.id AS run FROM records a JOIN records r
    ON r.kind='chat-run' AND r.id=json_extract(a.body,'$.actor.runId')
      AND json_extract(r.body,'$.conversationId')=json_extract(a.body,'$.actor.conversationId')
    WHERE a.kind='chat-permission' AND (? IS NULL OR r.id IN (SELECT value FROM json_each(?)))
      AND json_extract(a.body,'$.actor.conversationId') IN (SELECT value FROM json_each(?))
      AND (json_extract(a.body,'$.phase')='uncertain' OR
        (json_extract(a.body,'$.phase')='complete' AND json_extract(a.body,'$.tool')='roppo_remote') OR
        (json_extract(a.body,'$.phase')='complete' AND json_extract(a.body,'$.tool') IN (?,?)
          AND NOT EXISTS (SELECT 1 FROM records w WHERE w.kind='work' AND w.id=json_extract(a.body,'$.jobId')
            AND json_extract(w.body,'$.ticketId')=coalesce(json_extract(a.body,'$.actor.ticketId'),'direct:'||r.id)
            AND json_extract(w.body,'$.state')!='interrupted')))`).iterate(
    JSON.stringify(runIds) ?? null, JSON.stringify(runIds) ?? null, JSON.stringify(conversations), 'workspace_shell', storedToolIdentity('workspace_shell'))
  for (const row of rows) if (operationState(host, String(row.id)) === 'uncertain') runs.add(String(row.run))
  return runs
}

export function requestJobStates(host: Runtime, ids: string[], runIds?: readonly string[]) {
  const { store } = host
  const allowed = JSON.stringify(ids)
  const jobs = new Map<string, Set<string>>()
  const mark = (run: string, state: string) => {
    if (!jobs.has(run)) jobs.set(run, new Set())
    jobs.get(run)!.add(state)
  }
  // Project only the lifecycle of the user request here. Worker assignments and
  // verification are separate rows, with their own scopes and outcomes.
  for (const job of store.db.prepare(`SELECT r.id,j.state FROM jobs j JOIN records r
    ON r.kind='chat-run' AND r.id=json_extract(j.payload,'$.triggerId')
    WHERE j.kind IN ('router','direct') AND json_extract(r.body,'$.conversationId') IN (SELECT value FROM json_each(?))
      AND (? IS NULL OR r.id IN (SELECT value FROM json_each(?)))
      AND (j.state!='failed' OR j.kind!='router' OR json_type(j.payload,'$.messageId') IS NOT 'text')`).iterate(allowed, JSON.stringify(runIds) ?? null, JSON.stringify(runIds) ?? null)) {
    mark(String(job.id), String(job.state))
  }
  // An interrupted write can outlive a model reply. Do not project automatic
  // grant arguments or receipts into the list, even to the same operator.
  for (const id of unknownRuns(host, ids, runIds)) mark(id, 'uncertain')
  return jobs
}

function runRows(host: Runtime, conversations: ChatConversation[], pending: Set<string>, add: (row: WorkEntry) => void) {
  const owners = new Map(conversations.map(c => [c.id,c.owner]))
  const ids = [...owners.keys()]
  if (!ids.length) return
  const { store } = host
  const allowed = JSON.stringify(ids)
  const jobs = requestJobStates(host, ids)
  // Narrow candidates using the existing live-work index. Only a visible
  // receipt can establish that this conversation still has a command running.
  const live = new Set(store.db.prepare(`SELECT DISTINCT json_extract(body,'$.assignmentId') AS run FROM records
    WHERE kind='work' AND json_extract(body,'$.state') IN ('starting','running') AND json_extract(body,'$.kind')='shell'
      AND json_extract(body,'$.backgroundSession') IN (SELECT value FROM json_each(?))`)
    .all(allowed).map(row => String(row.run)))
  const fence = store.historyFence.current()
  const hidden = (kind: string, id: string) =>
    host.memory.cleanup.blocked(kind, id, fence.roots.size ? store.get(kind, id) : undefined)
  // Avoid materializing every turn, transcript or saved tool payload. The index
  // identifies the original user message without guessing from adjacent rows.
  for (const row of store.db.prepare(`SELECT r.id,json_extract(r.body,'$.conversationId') AS conversation,
    json_extract(r.body,'$.createdAt') AS at,json_extract(r.body,'$.cancelRequested') AS stopping,
    json_extract(r.body,'$.cancelled') AS cancelled,json_extract(r.body,'$.recovery.state') AS recovery,
    m.id AS messageId,substr(json_extract(m.body,'$.text'),1,512) AS title
    FROM records r LEFT JOIN records m ON m.kind='chat-message' AND m.id='user:'||r.id
      AND json_extract(m.body,'$.role')='user' AND json_extract(m.body,'$.runId')=r.id
      AND json_extract(m.body,'$.conversationId')=json_extract(r.body,'$.conversationId')
    WHERE r.kind='chat-run' AND json_extract(r.body,'$.conversationId') IN (SELECT value FROM json_each(?))
      AND json_extract(r.body,'$.feedback') IS NULL AND json_extract(r.body,'$.roppoDelivery') IS NULL`).iterate(allowed)) {
    const id = String(row.id), states = jobs.get(id)
    const messageId = row.messageId ? String(row.messageId) : undefined
    if (hidden('chat-run', id) || (messageId && hidden('chat-message', messageId))) continue
    const state = states?.has('uncertain') ? 'uncertain' : row.cancelled ? 'cancelled' : row.stopping ? 'cancel_requested'
      : row.recovery === 'held' ? 'held' : row.recovery === 'rebuilding' ? 'rebuilding'
      : ['background','running','pending','paused','blocked','failed','done'].find(s => states?.has(s)) ?? 'recorded'
    // Required input has its own actionable row. Don't count a waiting parent
    // a second time as running or already done.
    if (pending.has(id) && !['uncertain','held','background'].includes(state)) continue
    const conversationId = String(row.conversation)
    const stillRunning = live.has(id) && category(state) === 'history' &&
      [...host.chat.commandsForRun(conversationId,owners.get(conversationId)!,id).values()]
        .some(job => job.background && commandRunning(job))
    add({ id, runId: id, messageId, conversationId, kind: 'run',
      title: sidebarPreviewText(transcriptText(messageId ?? '', String(row.title ?? ''))),
      at: Number(row.at), group: stillRunning ? 'running' : category(state), state,
      ...(stillRunning && {execution:'command_running'}) })
  }
}

function approvalRows(host: Runtime, conversations: ChatConversation[], input: WorkQuery, read: WorkRead, cursor?: z.infer<typeof marker>) {
  const items: WorkEntry[] = []
  const byId = new Map(conversations.map(c => [c.id, c]))
  const ids = [...byId.keys()]
  const cleanup = host.memory.cleanup
  const cleaning = cleanup.plans().length > 0
  let before: HistoryCursor | undefined = cursor ? { at: cursor[1], id: cursor[2] } : undefined
  do {
    const page = approvalHistoryPage(host.store, ids, before, { result: input.result, query: input.q })
    for (const record of page.items) {
      const c = byId.get(record.conversationId)
      if (!c || (cleaning && cleanup.blocked(record.kind, record.id, host.store.get(record.kind, record.id)))) continue
      if (record.kind === 'business-decision' && !read.answered(c, record.id)) continue
      const message = record.kind === 'chat-message' ? host.store.get<ChatMessage>('chat-message', record.id) : undefined
      const source = message?.fileReview && host.chat.scheduleOccurrence(c.id, message.runId)
      const title = record.label || record.tool
      items.push({ id: record.id, kind: 'decision', group: 'approvals', conversationId: c.id,
        ...(record.kind === 'chat-message' && { messageId: record.id }),
        ...(record.proposedEdits && {proposedEdits: record.proposedEdits}),
        title: sidebarPreviewText(source ? title + ' · ' + source.schedule.name : title), at: record.createdAt, state: record.result,
        execution: record.kind === 'chat-permission' && record.result === 'approved'
          ? operationState(host, record.id) : undefined })
    }
    before = page.next ?? undefined
  } while (before && items.length < pageSize)
  return { items, more: !!before }
}

export function workCenterPage(host: Runtime, conversations: ChatConversation[], input: WorkQuery, read: WorkRead): WorkPage {
  const cursor = readCursor(input.before)
  if (cursor && (input.view === 'approvals') !== (cursor[0] === priority.approvals))
    throw new ChatError('work_cursor', 'Invalid work list cursor.', 400)
  const titles = new Map(conversations.map(c => [c.id, sidebarPreviewText([...new Set([c.roppoProfile?.name, c.title].filter(Boolean))].join(' · '))]))
  const scope = input.conversation ? conversations.filter(c => c.id === input.conversation) : conversations
  if (input.conversation && !scope.length) throw new ChatError('conversation_missing','Conversation not found.',404)
  const listing = input.view === 'approvals' ? approvalRows(host, scope, input, read, cursor) : { items: [] as WorkEntry[], more: false }
  if (input.view !== 'approvals') {
    const search = input.q?.toLowerCase()
    const add = (row: WorkEntry) => {
      if (input.view === 'scheduled') {
        if (row.kind !== 'goal' && row.kind !== 'schedule') return
      } else if (input.view !== 'all' && row.group !== input.view &&
          !(input.view === 'history' && (row.state === 'failed' || row.execution === 'command_running'))) return
      if (cursor && compare(position(row), cursor) <= 0) return
      if (search && ![titles.get(row.conversationId), row.title].some(t => t?.toLowerCase().includes(search))) return
      listing.items.push({ ...row, title: sidebarPreviewText(row.title) })
    }
    // Skip entire families when this installation has no corresponding
    // records. Their full ownership checks are still used whenever present.
    const exists = host.store.db.prepare('SELECT 1 FROM records WHERE kind=? LIMIT 1')
    const business = !!exists.get('business-decision')
    const activities = exists.get('worker-assignment') || exists.get('router-goal') || exists.get('chat-plan')
    const goals = exists.get('roppo-goal')
    const schedules = exists.get('router-schedule')
    const pending = new Set<string>()
    for (const c of scope) {
      if (input.view !== 'scheduled') {
        for (const row of read.requests(c, business)) {
          if (row.runId && row.state !== 'optional') pending.add(row.runId)
          add(row)
        }
      }
      if (activities && input.view !== 'scheduled') for (const task of read.activities(c)) {
        const state = task.state === 'waiting' && task.tickets.some(t => t.question) ? 'needs_input' : task.state
        add({kind: 'task', conversationId: c.id, id: task.id, title: task.title, state,
          group: ['planned', 'waiting'].includes(state) ? 'running' : category(state), at: task.updatedAt})
      }
      if (goals && c.executionMode === 'direct') {
        for (const goal of host.chat.personalGoals.list(c.owner, c.id)) {
          const state = goal.state === 'waiting' && goal.watches?.length ? 'watching' : goal.state
          add({kind: 'goal', id: goal.goalId, conversationId: c.id, title: goal.objective, at: goal.updatedAt,
            group: category(state), state, nextAt: goal.wakeAt ? Date.parse(goal.wakeAt) : undefined})
        }
      }
      if (schedules) for (const plan of read.schedules(c)) {
        const state = plan.closed ?? (!plan.active ? 'disabled' : plan.lastRun?.state === 'running' ? 'running' : 'scheduled')
        add({kind: 'schedule', id: plan.id, conversationId: c.id, title: plan.name,
          at: plan.lastRun?.at ?? c.createdAt, group: category(state), state, nextAt: plan.nextAt})
      }
    }
    if (input.view !== 'scheduled') runRows(host, scope, pending, add)
  }
  listing.items.sort((a, b) => compare(position(a), position(b)))
  const items = listing.items.slice(0, pageSize), last = items.at(-1)
  const next = last && (listing.more || listing.items.length > items.length)
    ? Buffer.from(JSON.stringify(position(last))).toString('base64url') : undefined
  return { conversations: [...titles].map(([id,title]) => ({id,title})), items, next }
}

type View = ReturnType<ChatSessions['view']>
type Notice = View['pendingCards'][number]

export function requestEntries(c: ChatConversation, cards: Notice[], harness: View['harnessCards'],
  systems: NonNullable<View['systemPermissions']>, plan?: {messageId?: string; createdAt?: number; runId?: string; state: string}) {
  const items: WorkEntry[] = []
  const add = (id: string, state: string, title: string, runId: string, at: number, messageId?: string) =>
    items.push({kind: 'request', group: 'attention', conversationId: c.id, id, state, title, runId, at, messageId})
  const existing = new Set(harness.map(card => card.id))
  for (const item of cards) {
    if (existing.has(item.id)) continue
    if (item.kind === 'approval') {
      const a = item.request
      const question = a.method === 'item/tool/requestUserInput'
      const facts: Record<string, string> = a.facts
      const remote = facts.tool === 'roppo_remote' && facts.peer
        ? [facts.peer, facts.target !== facts.conversation && facts.target].filter(Boolean).join(' · ') : undefined
      const title = question ? a.questions[0]?.question : remote || a.notice || facts.path || facts.tool || facts.reason
      add(item.id, question ? 'user_input' : 'approval', title ?? '', a.runId, item.createdAt, item.messageId)
    } else if (item.kind === 'question') {
      add(item.id, 'question', item.question.question, item.question.runId, item.createdAt, item.messageId)
    } else if (item.kind === 'file') {
      const title = item.schedule ? item.name + ' · ' + item.schedule.name : item.name
      add(item.id, 'file', title, item.runId, item.createdAt, item.id)
    } else {
      add(item.id, item.decision.defaultOption ? 'optional' : 'choice', item.decision.question, item.runId, item.createdAt, item.id)
    }
  }
  for (const item of harness) {
    const question = item.kind === 'question'
    const label = question ? item.request.question : item.request.name
    add(item.id, question ? 'harness_question' : 'harness', typeof label === 'string' ? label : '', item.runId,
      typeof item.request.createdAt === 'number' ? item.request.createdAt : c.updatedAt)
  }
  for (const item of systems) add(item.id, 'system', '', item.runId, c.updatedAt)
  if (plan?.state === 'review' && plan.messageId && plan.runId)
    add(plan.messageId, 'plan', '', plan.runId, plan.createdAt ?? c.updatedAt, plan.messageId)
  return items
}

type ResultRun = TurnOrigin & Pick<ChatRun, 'id' | 'triggerId' | 'createdAt' | 'cancelled' | 'cancelRequested' | 'recovery' | 'backgroundWork'>
type ScheduledView = { deliveries: View['deliveries']; schedule: NonNullable<WorkResult['schedule']>; state: string }

type TurnResult = Omit<WorkResult, 'tasks' | 'workflows' | 'commits' | 'checklist'>

// Both the task center and the comparison must reconcile the same approval
// receipts, recovery state, completed replies and visible file references.
function turnResult(host: Runtime, c: ChatConversation, run: ResultRun, view: View | ScheduledView,
  compare = false): { result: TurnResult; files: string[]; steered?: true } {
  const { store } = host
  const visible = (kind: string, id: string, body: unknown) => !host.memory.cleanup.blocked(kind, id, body)
  const published = new Map(view.deliveries.filter(file => visible('chat-delivery', file.id, file)).map(file => [file.id, file]))
  const documents = new Map<string, WorkResult['documents'][number]>()
  const paths = new Set<string>()
  const edits = new Set<string>()
  const files: string[] = []
  const titleLimit = compare ? 16_000 : 600, replyLimit = compare ? 16_000 : 1800
  let steered: true | undefined
  // Keep private text out of comparison projections and cross-device runs.
  const detail = !compare && localDirectInput(run)
  const updates: NonNullable<WorkResult['updates']> = { total: 0, messages: [] }
  let title = '', titleTruncated = false, messageId: string | undefined, reply: WorkResult['reply']
  // Use the whole turn, not the current 100-message transcript window.
  for (const row of store.db.prepare(`SELECT body FROM records WHERE kind='chat-message'
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
    AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*'
    AND json_extract(body,'$.opening') IS NULL AND json_extract(body,'$.commentary') IS NULL
    AND (json_extract(body,'$.recipient') IS NULL OR json_type(body,'$.fileChanges')='array'
      OR json_type(body,'$.deliveries')='array')
    ORDER BY json_extract(body,'$.sequence')`).iterate(c.id, run.id)) {
    const m: ChatMessage = JSON.parse(String(row.body))
    if (!visible('chat-message', m.id, m)) continue
    if (m.role === 'user') {
      if (compare && m.steeringTurnId) steered = true
      if (detail && m.steeringTurnId && !m.remotePeer && !m.recipient) {
        const excerpt = sidebarPreviewText(transcriptText(m.id, m.text))
        updates.total++
        updates.messages.push({ id: m.id, excerpt, entered: m.steeringState === 'entered' })
        if (updates.messages.length > 24) updates.messages.shift()
      }
      if (!messageId && !m.steeringTurnId && !m.recipient) {
        messageId = m.id
        title = m.text.slice(0, titleLimit)
        titleTruncated = m.text.length > title.length
      }
      continue
    }
    if (m.status !== 'complete') continue
    if ('schedule' in view && m.deliveries?.length) messageId = m.id
    for (const ref of m.deliveries ?? []) {
      const file = published.get(ref.id)
      if (file) documents.set(file.id, {id: file.id, name: file.name, size: file.size})
    }
    for (const patch of m.fileChanges ?? []) {
      if (!patch.id || !patch.path || !visible('chat-worker-patch', patch.id,
          store.historyFence.current().roots.size ? store.get('chat-worker-patch', patch.id) : undefined)) continue
      const key = JSON.stringify([m.ticketId ?? m.speaker?.id ?? 'direct', patch.path])
      if (compare && files.length < 100 && !paths.has(key)) files.push(patch.path)
      paths.add(key)
      edits.add(patch.id)
    }
    if ('schedule' in view && !m.id.startsWith('reply:')) continue
    if (isResultReply(m)) {
      const text = transcriptText(m.id, m.text)
      reply = {id: m.id, text: text.slice(0, replyLimit), truncated: text.length > replyLimit}
    }
  }
  const uncertain = unknownRuns(host, [c.id], [run.id]).has(run.id) ||
    !!store.db.prepare(`SELECT 1 FROM jobs WHERE kind IN ('router','direct')
      AND json_extract(payload,'$.triggerId')=? AND state='uncertain' LIMIT 1`).get(run.triggerId)
  const summary = { runId: run.id, startedAt: run.createdAt, reply, uncertain, documents: [...documents.values()],
    changes: {edits: edits.size, files: paths.size} }
  if ('schedule' in view) return {files, result: {...summary, schedule: view.schedule, title: view.schedule.name,
    state: uncertain ? 'uncertain' : view.state, messageId: reply?.id ?? messageId}}
  let state = uncertain ? 'uncertain' : run.cancelled || run.cancelRequested ? view.run?.state ?? 'cancelled'
    : run.recovery?.state ?? view.run?.state ?? 'recorded'
  // A transcript restored without its job must not imply work is still queued.
  if (state === 'queued' && !view.replyRunIds.includes(run.triggerId) &&
      !store.db.prepare(`SELECT 1 FROM records b
        WHERE b.kind='router-batch' AND json_extract(b.body,'$.discussion')=?
          AND ? IN (SELECT value FROM json_each(b.body,'$.triggerIds'))
          AND (json_extract(b.body,'$.state')='pending' OR EXISTS
            (SELECT 1 FROM jobs WHERE kind='router-batch' AND json_extract(payload,'$.batchId')=b.id AND state='pending'))
        LIMIT 1`).get(c.discussion,run.triggerId)) state = 'recorded'
  return {files, steered, result: {...summary, title, ...(titleTruncated && {titleTruncated}), messageId, state,
    ...(updates.total && { updates }), pendingWork: view.run?.beforeWork, background: view.backgroundRuns.find(r => r.id === run.id)?.jobs}}
}

export function resultForRun(host: Runtime, c: ChatConversation, run: ResultRun, view: View | ScheduledView,
  tasks: TaskActivity[], commits: WorkResult['commits']): WorkResult {
  const { store } = host
  const { result } = turnResult(host,c,run,view)
  const workflows: WorkResult['workflows'] = []
  for (const row of store.db.prepare(`SELECT id,json_extract(body,'$.doc.name') AS name,json_extract(body,'$.state') AS state
    FROM records WHERE kind='flow-run' AND json_extract(body,'$.options.conversationId')=?
    AND json_extract(body,'$.options.triggerId')=? ORDER BY rowid`).iterate(c.id, run.id)) {
    const id = String(row.id)
    if (!host.memory.cleanup.blocked('flow-run', id, store.get('flow-run', id)))
      workflows.push({id, name: String(row.name ?? ''), state: String(row.state)})
  }
  const plan = 'schedule' in view ? undefined : view.publicPlans.find(p => p.todo && p.runId === run.id)
  const checklist = plan && !host.memory.cleanup.blocked('direct-todo', run.id, store.get('direct-todo', run.id))
    ? { live: plan.live, steps: plan.steps.map(({title,state}) => ({title,state})) } : undefined
  const commands = 'schedule' in view ? undefined :
    runCommands(host.chat.commandsForRun(c.id,c.owner,run.id),result.background === undefined ? undefined : run.backgroundWork)
  return {...result, ...(checklist && {checklist}), tasks: tasks.map(({id,title,state}) => ({id,title,state})), workflows, commits,
    ...(commands?.rows.length && {commands:commands.rows}),
    ...(commands?.additional && {background:(result.background ?? 0) + commands.additional})}
}

/** One scoped read for a comparison column, with all facts tied to the same
 * turn even when an interjection or an earlier transcript page is involved. */
export function branchOutcome(host: Runtime, c: ChatConversation): BranchOutcome {
  const conversationId = c.id
  const unavailable = () => new ChatError('work_missing', 'This item is no longer available.', 404)
  if (c.archived || c.roppoDelivery) throw unavailable()
  const view = host.chat.view(c.id,c.owner,undefined,undefined,undefined,{current:true})
  if (!view.run) return {conversationId, turn:null}
  const run = visibleRun(host,c.id,view.run.id)
  if (!run || run.roppoDelivery) throw unavailable()
  const {result,files,steered} = turnResult(host,c,run,view,true)
  const metrics: RunInsights & {acceptance?: BranchTurn['metrics']['acceptance']} = runInsights(host,c.id,c.owner,run.id)
  const {tools,usage,elapsedMs,partial,truncated,acceptance} = metrics
  const {models,modelsIncomplete} = comparisonModels(metrics)
  return {conversationId, turn:{
    id:run.id, state:result.state, uncertain:result.uncertain, background:result.background,
    question:result.title, questionTruncated:result.titleTruncated, steered, answer:result.reply?.text,
    ...(result.reply?.truncated && {answerTruncated:true}),
    deliveries:result.documents.map(file => file.name), files, fileCount:result.changes.files,
    metrics:{elapsedMs, partial:partial || modelsIncomplete, truncated, models, modelsIncomplete, acceptance,
      tools:{count:tools.count, failed:tools.failed, mixed:tools.mixed, pending:tools.pending, running:tools.running, denied:tools.denied,
        cancelled:tools.cancelled, unknown:tools.unknown, activeMs:tools.activeMs, parallelMs:tools.parallelMs},
      usage:{partial:usage.partial, inputTokens:usage.inputTokens, cachedInputTokens:usage.cachedInputTokens,
        outputTokens:usage.outputTokens, totalTokens:usage.totalTokens}},
  }}
}

/** Historical verdicts only. Never read the evidence contents, re-run a
 * verification, or reuse a node's checks as final acceptance. */
export function workChecks(host: Runtime, goal: RouterGoal): WorkCheckRound[] {
  const rounds: WorkCheckRound[] = []
  const labels = new Map(goal.criteria.map(c => [c.id, c.description]))
  function add(id?: string, nodeId?: string, title?: string) {
    if (!id) return
    const round = host.store.get<VerificationRound>('goal-verification', id)
    if (!round || round.goalId !== goal.id || round.nodeId !== nodeId || round.scopeId !== goal.scopeId ||
        round.triggerId !== goal.triggerId || round.entryId !== goal.entryId ||
        host.memory.cleanup.blocked('goal-verification', id, round)) return
    const checks = ['passed', 'failed', 'insufficient'].includes(round.state)
      ? round.checks.flatMap(({criterionId, verdict, method}) => {
          const label = labels.get(criterionId)
          return label ? [{label, verdict, method}] : []
        }) : []
    rounds.push({title, state: round.state, at: round.finishedAt ?? round.at, checks})
  }
  add(goal.finalRoundId)
  for (const node of goal.nodes ?? []) add(node.roundId, node.id, node.title)
  return rounds
}

/** Only after the normal pending or historical approval lookup has succeeded.
 * A saved preview can stop at 1,000 characters. Return only its verified edit
 * blocks, never the request object, and leave the durable grant untouched. */
export function fullEditRequest<T extends {id:string; method:string; runId:string; facts:Record<string,string>}>(
  host:Runtime, conversation:string, request:T,
): T {
  const { facts, id } = request
  if (request.method !== 'roppo/tool' || !['direct_edit','file_patch'].includes(facts.tool ?? '') ||
      !facts.change || facts.change.length < 1000) return request
  const saved = host.store.get<PermissionAction>('chat-permission', id)
  if (!saved || saved.id !== id || saved.automatic || saved.actor.conversationId !== conversation ||
      saved.actor.runId !== request.runId || !['direct_edit','file_patch'].includes(saved.tool) ||
      host.memory.cleanup.blocked('chat-permission', id, saved)) return request
  const parsed = editInput.safeParse(saved.args)
  if (!parsed.success || parsed.data.path !== facts.path || parsed.data.revision !== facts.revision ||
      editFacts(parsed.data).change !== facts.change) return request
  return { ...request, facts: { ...facts, change: JSON.stringify(editBlocks(parsed.data)) } }
}
