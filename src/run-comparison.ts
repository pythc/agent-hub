import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { apiOptions, connectionDefaults } from './agent-options.ts'
import { boundedBackendOptions } from './backend-admission.ts'
import { agentOptionsSchema, isApiBackend } from './backend-config.ts'
import { comparisonModels } from './comparison-models.ts'
import { HOST_VERSION } from './plugin-market-contract.ts'
import { stableDigest } from './sources.ts'
import type { Config } from './config.ts'
import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import { requestJobStates } from './chat-work-center.ts'
import { visibleDelivery } from './chat-delivery-links.ts'
import { visibleRun } from './chat-calls.ts'
import { ChatError } from './chat-errors.ts'
import { sidebarPreviewText } from './chat-sidebar.ts'
import { acceptanceForRuns, inspectRunMetrics, durations } from './chat-insights.ts'
import type { Runtime } from './runtime.ts'
import type { ComparisonPage, ComparisonRow } from '../web/shared/run-comparison.ts'

export const comparisonQuery = z.object({
  conversation: z.string().uuid().optional(),
  since: z.coerce.number().int().nonnegative().safe().optional(),
  before: z.string().min(1).max(600).optional(),
}).strict()
export type ComparisonQuery = z.infer<typeof comparisonQuery>
export type IntakeProfile = {
  version: string
  budgetMs: number
  modelBudgetMs?: number
  initial: boolean
  settings?: string
  settingsVersion?: 2
}

// Version, deadline and access are properties of admission. Never reconstruct
// yesterday's permissions, configuration or project files from today's state.
export function intakeProfile(config: Config, conversation: ChatConversation, run: ChatRun): IntakeProfile {
  const direct = run.executionMode === 'direct'
  const initial = !conversation.sequence && !conversation.fork && !conversation.directSession?.threadId
  const budgetMs = (direct ? config.directTurnTimeoutMs : run.router?.options?.timeoutMs) ?? config.turnTimeoutMs
  const base = { version: HOST_VERSION, budgetMs, initial }
  if (!direct) return base
  const comparable = initial && !run.remotePeer && !conversation.project &&
    !conversation.roppoProfile && !conversation.directSeed && !conversation.fileSelection && !conversation.team && !run.teamTemplateDigest &&
    !run.goalWake && !run.roppoDelivery && !run.resumeAssistantId && !run.startPlan && !run.skill
  const profile = config.execution.direct
  const id = run.router?.backendId ?? profile?.backend ?? config.execution.backend
  const backend = config.backends[id] ?? (id === 'codex' ? {kind:'codex' as const} : undefined)
  if (!backend || backend.kind === 'plugin') return base
  try {
    // Match the registry's Direct defaults and ceilings, without resolving an
    // endpoint, reading credentials or altering whether the turn is admitted.
    const options = boundedBackendOptions(id, {...backend, defaults:connectionDefaults(backend.defaults,true)},
      run.router?.options, budgetMs || Infinity)
    const modelBudgetMs = options.timeoutMs ?? budgetMs
    if (!comparable) return {...base, modelBudgetMs}
    // Compare settings across model choices. Harness switches (e.g. parallel
    // connector reads) live outside AgentOptions. Persist only the digest.
    const controls = Object.fromEntries(Object.entries(profile ?? {}).filter(([key]) =>
      key !== 'backend' && key !== 'model' && !Object.hasOwn(agentOptionsSchema.shape, key)))
    const api = isApiBackend(backend) ? apiOptions(backend, options) : undefined
    const execution = api ? {
      parameters:api.parameters, maxOutputTokens:api.maxOutputTokens, maxSteps:api.maxSteps,
      maxToolCalls:api.maxToolCalls, maxContextBytes:api.maxContextBytes, outputFormat:api.outputFormat,
      requestTimeoutMs:api.requestTimeoutMs, compaction:api.compaction,
    } : {effort:options.effort === undefined ? config.effort : options.effort}
    const settings = stableDigest([conversation.sourceId, id, backend.kind, budgetMs, modelBudgetMs,
      run.directApprovalMode, run.permissionEpoch, !!run.localUi, run.locale, run.timeZone,
      config.work, controls, options, execution])
    return {...base, modelBudgetMs, settings, settingsVersion:2}
  } catch {
    // Unsupported or over-budget settings cannot establish a strict match.
    return base
  }
}

const salt = randomUUID()
const groupKey = (...fields: unknown[]) => stableDigest([salt, ...fields])
const cursor = z.tuple([z.number().nonnegative().int().safe(), z.string().min(1).max(320), z.string()])
function readCursor(value?: string) {
  if (!value) return
  try {
    return cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')))
  } catch { throw new ChatError('comparison_cursor', 'Invalid comparison cursor.', 400) }
}

function origin(c: ChatConversation, run: ChatRun, message: ChatMessage): ComparisonRow['origin'] {
  if (run.remotePeer) return 'remote'
  if (c.fork) return 'branch'
  if (c.project) return 'project'
  if (run.goalWake || run.planApproval || run.resumeAssistantId || run.startPlan ||
    message.attachments?.length || message.skill || message.quote || run.teamTemplateDigest) return 'other'
  if (!run.intake) return 'other'
  return run.intake.initial ? 'initial' : 'continuation'
}

type Decision = { start: number; end?: number }
type Wait = { decisions: Decision[]; pending: boolean; uncertain: boolean }
export function decisionTime(decisions: Decision[]) {
  if (!decisions.length) return 0
  const intervals: [number, number][] = []
  for (const {start, end} of decisions) {
    if (!Number.isSafeInteger(start) || end === undefined || !Number.isSafeInteger(end) || end < start) return null
    intervals.push([start, end])
  }
  return durations(intervals).activeMs
}

// One range query per source for the entire page. Only explicit, nonautomatic
// responses get a duration. Old decisions with no end stamp remain unknown.
function waitsForPage(host: Runtime, rows: ChatRun[]) {
  const groups = new Map<string, Wait>()
  const runs = new Map(rows.map(run => [run.id, run]))
  const ids = JSON.stringify([...new Set(rows.map(run => run.conversationId))])
  const allowed = JSON.stringify([...runs.keys()])
  if (!runs.size) return groups
  const fence = host.store.historyFence.current()
  for (const [kind, field, state] of [['chat-permission','actor','phase'], ['approval','chat','status']] as const) {
    const paths = (key: string) => "json_extract(body,'$." + key + "')"
    const conversation = paths(field + '.conversationId')
    const run = paths(field + '.runId')
    const items = host.store.db.prepare(`SELECT id,${conversation} AS conversation,${run} AS run,
      ${paths('createdAt')} AS start,${paths('decidedAt')} AS end,${paths(state)} AS state,
      ${paths('automatic')} AS automatic
      FROM records WHERE kind='${kind}' AND ${conversation} IN (SELECT value FROM json_each(?))
      AND ${run} IN (SELECT value FROM json_each(?))`).iterate(ids, allowed)
    for (const row of items) {
      const id = String(row.run)
      const record = String(row.id)
      if (runs.get(id)?.conversationId !== row.conversation ||
        host.memory.cleanup.blocked(kind, record, fence.roots.size ? host.store.get(kind, record) : undefined)) continue
      let group = groups.get(id)
      if (!group) groups.set(id, group = { decisions: [], pending: false, uncertain: false })
      if (row.state === 'uncertain') group.uncertain = true
      if (row.automatic) continue
      if (row.state === 'pending') group.pending = true
      group.decisions.push({ start: typeof row.start === 'number' ? row.start : NaN, end: typeof row.end === 'number' ? row.end : undefined })
    }
  }
  return groups
}

function messagesForPage(host: Runtime, turns: ChatRun[]) {
  const runs = new Map(turns.map(run => [run.id, run]))
  const groups = new Map(turns.map(run => [run.id, {
    deliveries: 0, reviews: { approved: 0, denied: 0, pending: 0 }, steered: undefined as true | undefined,
  }]))
  const ids = JSON.stringify([...new Set(turns.map(run => run.conversationId))])
  const allowed = JSON.stringify([...runs.keys()])
  const fence = host.store.historyFence.current()
  // Read the existence of follow-up instructions without their contents.
  // Only count published message files, excluding internal Office previews.
  const counted = new Set<string>()
  const items = host.store.db.prepare(`SELECT id,json_extract(body,'$.conversationId') AS conversation,
    json_extract(body,'$.runId') AS run,json_extract(body,'$.fileReview.state') AS state,
    json_extract(body,'$.role')='user' AND json_type(body,'$.steeringTurnId')='text' AS steered,
    CASE WHEN json_extract(body,'$.role')='assistant' AND json_extract(body,'$.status')='complete'
      AND json_type(body,'$.deliveries')='array' THEN json_extract(body,'$.deliveries') END AS files
    FROM records WHERE kind='chat-message'
    AND json_extract(body,'$.conversationId') IN (SELECT value FROM json_each(?))
    AND json_extract(body,'$.runId') IN (SELECT value FROM json_each(?))
    AND (json_type(body,'$.fileReview')='object' OR json_type(body,'$.deliveries')='array'
      OR json_type(body,'$.steeringTurnId')='text')
    AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*'
    AND json_extract(body,'$.opening') IS NULL AND json_extract(body,'$.commentary') IS NULL`).iterate(ids, allowed)
  for (const row of items) {
    const run = String(row.run), id = String(row.id)
    const group = groups.get(run)
    const conversation = runs.get(run)?.conversationId
    if (!group || !conversation || conversation !== row.conversation || host.memory.cleanup.blocked(
      'chat-message', id, fence.roots.size ? host.store.get('chat-message', id) : undefined)) continue
    if (row.steered) group.steered = true
    if (row.state === 'approved' || row.state === 'denied' || row.state === 'pending')
      group.reviews[row.state]++
    if (typeof row.files !== 'string') continue
    for (const file of JSON.parse(row.files) as NonNullable<ChatMessage['deliveries']>) {
      if (typeof file?.id !== 'string' || counted.has(file.id)) continue
      if (visibleDelivery(host, conversation, file.id)?.runId !== run) continue
      counted.add(file.id)
      group.deliveries++
    }
  }
  return groups
}

// Scope here is the request job, not success of delegated work or final acceptance.
function stateOf(run: ChatRun, jobs: Set<string> | undefined, wait: Wait | undefined, review: boolean): ComparisonRow['state'] {
  if (wait?.uncertain || jobs?.has('uncertain') || run.recovery?.state === 'held') return 'unknown'
  if (run.cancelled) return 'cancelled'
  if (run.cancelRequested || run.recovery?.state === 'rebuilding') return 'working'
  if (wait?.pending) return 'waiting'
  if (!jobs?.size) return 'unknown'
  if (['running', 'pending', 'background'].some(s => jobs.has(s))) return 'working'
  if (jobs.has('failed')) return 'failed'
  if (jobs.has('blocked') || jobs.has('paused') || review) return 'waiting'
  return jobs.size === 1 && jobs.has('done') ? 'complete' : 'unknown'
}

interface Sample {
  conversation: ChatConversation
  message: ChatMessage
  run: ChatRun
}
const pageSize = 32

export function comparisonPage(host: Runtime, conversations: ChatConversation[], input: ComparisonQuery): ComparisonPage {
  const scope = new Map(conversations.filter(c => !input.conversation || input.conversation === c.id).map(c => [c.id, c]))
  if (input.conversation && !scope.size) throw new ChatError('conversation_missing', 'Conversation not found.', 404)
  const key = groupKey(conversations[0]?.owner, input.conversation, input.since)
  const before = readCursor(input.before)
  if (before && before[2] !== key)
    throw new ChatError('comparison_changed', 'Refresh the comparison to load older samples.', 409)
  const { store } = host
  const ids = JSON.stringify([...scope.keys()])
  const turns: Sample[] = []
  const items = store.db.prepare(`SELECT r.id,json_extract(r.body,'$.conversationId') AS conversation,
    json_extract(r.body,'$.createdAt') AS at FROM records r
    WHERE r.kind='chat-run' AND json_extract(r.body,'$.conversationId') IN (SELECT value FROM json_each(?))
    AND json_extract(r.body,'$.feedback') IS NULL AND json_extract(r.body,'$.roppoDelivery') IS NULL
    AND json_extract(r.body,'$.goalWake') IS NULL AND json_extract(r.body,'$.createdAt') BETWEEN ? AND ?
    AND (? IS NULL OR (json_extract(r.body,'$.createdAt'), r.id)<(?,?))
    ORDER BY at DESC, r.id DESC`).iterate(ids, input.since ?? 0, input.since === undefined ? Number.MAX_SAFE_INTEGER : Date.now(),
      before?.[0] ?? null, before?.[0] ?? null, before?.[1] ?? null)
  let next: string | undefined
  for (const row of items) {
    const conversation = scope.get(String(row.conversation))
    const id = String(row.id)
    if (!conversation || !Number.isSafeInteger(row.at)) continue
    const run = visibleRun(host, conversation.id, id)
    if (!run || run.roppoDelivery || run.goalWake || run.createdAt !== row.at) continue
    const message = store.get<ChatMessage>('chat-message', 'user:' + id)
    if (!message || message.id !== 'user:' + id || message.runId !== id || message.role !== 'user' ||
        message.conversationId !== conversation.id || host.memory.cleanup.blocked('chat-message', message.id, message)) continue
    if (turns.length === pageSize) {
      const last = turns.at(-1)!.run
      next = Buffer.from(JSON.stringify([last.createdAt, last.id, key])).toString('base64url')
      break
    }
    turns.push({ conversation, message, run })
  }
  if (!turns.length) return {rows: []}
  const runs = turns.map(sample => sample.run)
  const jobs = requestJobStates(host, [...new Set(runs.map(r => r.conversationId))], runs.map(r => r.id))
  const waits = waitsForPage(host, runs)
  const records = messagesForPage(host, runs)
  const acceptance = acceptanceForRuns(host, turns)
  const rows = turns.map(({ conversation: c, run, message }): ComparisonRow => {
    const stats = inspectRunMetrics(host, c, run.id, 512, acceptance)
    const { tools, usage } = stats
    const wait = waits.get(run.id)
    const review = records.get(run.id)!
    const state = stateOf(run, jobs.get(run.id), wait, !!review.reviews.pending)
    const plain = !run.remotePeer && !run.skill && !message.skill && !message.quote && !message.attachments?.length &&
      !run.startPlan && !run.planApproval && !run.planningId && !run.resumeAssistantId && !message.steeringTurnId &&
      !message.decision && !!message.text.trim()
    const question = plain ? groupKey(c.owner, message.text) : undefined
    const source = origin(c, run, message)
    // Older records lack the scheduling and connection settings. They can
    // still match by prompt, never by reconstructed present-day settings.
    const conditions = question && !review.steered && source === 'initial' &&
      run.intake?.settingsVersion === 2 && run.intake.settings
      ? groupKey(question, run.intake.settings) : undefined
    const models = usage.models
    const completeModels = !stats.truncated && !usage.modelsTruncated
    const retries = completeModels && models.length && models.every(m => m.retries !== undefined)
      ? models.reduce((n, m) => n + m.retries!, 0) : null
    const decisions = wait?.decisions ?? []
    return {
      conversationId: c.id, runId: run.id, at: run.createdAt,
      title: sidebarPreviewText(message.text), conversation: sidebarPreviewText(c.title),
      mode: run.executionMode ?? 'team', origin: source, state,
      version: run.intake?.version, budgetMs: run.intake?.budgetMs, modelBudgetMs: run.intake?.modelBudgetMs,
      permission: run.directApprovalMode, question, conditions, ...comparisonModels(stats),
      tools: tools.groups.map(g => ({
        name: g.name, count: g.count, failed: g.failed, mixed: g.mixed, unknown: g.unknown,
        denied: g.denied, cancelled: g.cancelled, activeMs: g.activeMs, measured: g.measured ?? 0,
      })),
      toolCount: tools.count, failedTools: tools.failed, mixedTools: tools.mixed, unknownTools: tools.unknown,
      deniedTools: tools.denied, cancelledTools: tools.cancelled, truncated: !completeModels || tools.groupsTruncated,
      ...(stats.acceptance && { acceptance: stats.acceptance }),
      elapsedMs: stats.elapsedMs, approvals: decisions.length, waitingMs: decisionTime(decisions), retries,
      ...review, tokens: {
        totalTokens: usage.totalTokens, inputTokens: usage.inputTokens,
        cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens, partial: usage.partial,
      },
    }
  })
  return { rows, next }
}
