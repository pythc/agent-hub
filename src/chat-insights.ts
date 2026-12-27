import type { ChatConversation } from './chat.ts'
import { acceptanceForRuns } from './chat-acceptance-metrics.ts'
import { ChatError } from './chat-errors.ts'
import { callTiming, measuredEnd, visibleCallReader, visibleRun, type StoredCall } from './chat-calls.ts'
import type { AcceptanceMetrics, CallTiming, ModelMetrics, PromptSample, RunInsights, ToolMetric, ToolOutcome, ToolPhase } from './chat-insight-contract.ts'
import { normalizeUsage, sumUsage, type ModelUsage } from './model-usage.ts'
import type { Runtime } from './runtime.ts'
import type { UsageRecord } from './usage-ledger.ts'

export { acceptanceForRuns }
export type { AcceptanceMetrics }

type Period = [start: number, end: number]
type Tools = RunInsights['tools']
type Usage = RunInsights['usage']
const phaseKeys: [ToolPhase, keyof CallTiming, keyof CallTiming][] = [
  ['response', 'arrivedAtMs', 'responseAtMs'],
  ['enqueue', 'responseAtMs', 'queuedAtMs'],
  ['queue', 'queuedAtMs', 'admittedAtMs'],
  ['dispatch', 'admittedAtMs', 'invokedAtMs'],
  ['hostQueue', 'invokedAtMs', 'hostStartAtMs'],
  ['execution', 'hostStartAtMs', 'returnedAtMs'],
  ['receipt', 'returnedAtMs', 'receiptAtMs'],
  ['handoff', 'receiptAtMs', 'handoffAtMs'],
  ['nextInference', 'handoffAtMs', 'nextInferenceAtMs'],
]

/** Integrate the union of observed intervals. Concurrency includes nested calls.
 * Neither a sum of durations nor overlapping time is a speedup estimate. */
export function durations(periods: Period[]) {
  if (!periods.length) return {spanMs: null, activeMs: null, parallelMs: null}
  const points: [number, number][] = []
  for (const [start, end] of periods) points.push([start, 1], [end, -1])
  points.sort(([a], [b]) => a - b)
  const start = points[0]![0]
  let active = 0, from = start, activeMs = 0, parallelMs = 0
  for (const [at, change] of points) {
    if (active > 0) activeMs += at - from
    if (active > 1) parallelMs += at - from
    active += change
    from = at
  }
  return {spanMs: from - start, activeMs, parallelMs}
}

function outcome(call: StoredCall): ToolOutcome {
  if (call.permission) return call.permission === 'uncertain' ? 'unknown' : call.permission
  if (call.state === 'interrupted') return 'unknown'
  if (call.webBatch?.items.some(item => item.status === 'completed') &&
      call.webBatch.items.some(item => item.status !== 'completed')) return 'mixed'
  return call.state
}

function toolMetrics(calls: StoredCall[], truncated: boolean): Tools {
  const counts: Record<ToolOutcome, number> = {
    completed: 0, failed: 0, running: 0, pending: 0, denied: 0, cancelled: 0, unknown: 0, mixed: 0,
  }
  type Group = Omit<ToolMetric, 'name' | 'activeMs' | 'measured'> & { periods: Period[] }
  const byName = new Map<string, Group>()
  const byPhase = new Map<ToolPhase, Tools['phases'][number]>()
  const periods: Period[] = []
  let longest: Tools['longest']
  for (const call of calls) {
    const {id, name, startedAt} = call
    const result = outcome(call)
    counts[result]++
    const group: Group = byName.get(name) ?? {count: 0, failed: 0, periods: []}
    group.count++
    if (result !== 'completed' && result !== 'running' && result !== 'pending')
      group[result] = (group[result] ?? 0) + 1
    byName.set(name, group)
    const end = measuredEnd(call)
    if (end !== undefined) {
      const ms = end - startedAt
      periods.push([startedAt, end])
      group.periods.push([startedAt, end])
      if (!longest || ms > longest.ms) longest = {callId: id, name, ms}
    }
    const timing = callTiming(call.toolTiming)
    if (!timing) continue
    for (const [phase, start, finish] of phaseKeys) {
      const from = timing[start], to = timing[finish]
      if (from === undefined || to === undefined) continue
      const ms = Math.round((to - from) * 10) / 10
      const prior = byPhase.get(phase)
      if (prior) {
        prior.count++
        if (ms > prior.longest.ms) prior.longest = {callId: id, name, ms}
      } else byPhase.set(phase, {phase, count: 1, longest: {callId: id, name, ms}})
    }
  }
  const groups = Array.from(byName, ([name, {periods, ...outcomes}]) => ({
    name, ...outcomes, measured: periods.length, activeMs: durations(periods).activeMs,
  })).sort((a, b) => (b.activeMs ?? -1) - (a.activeMs ?? -1) || b.count - a.count)
  return {
    ...counts, count: calls.length, measured: periods.length, partial: truncated || periods.length < calls.length,
    ...durations(periods), longest,
    phases: phaseKeys.flatMap(([phase]) => byPhase.get(phase) ?? []),
    groups: groups.slice(0, 24), groupsTruncated: groups.length > 24,
  }
}

// Provider ids stay inside the ledger. Return only a step ordinal and the counters for
// the last attempt. Never connect samples across sessions, retries or assistants.
function modelMetrics(call: StoredCall, usage: UsageRecord | undefined, aggregate: ModelUsage[]): ModelMetrics {
  const entries = Object.entries(usage?.steps ?? {})
  const attempts = new Set(Object.keys(usage?.attempts ?? {}))
  const retries = attempts.size ? attempts.size - 1 : undefined
  let latest = 0
  for (const attempt of attempts) latest = Math.max(latest, Number(attempt) || 0)
  for (const [key] of entries) latest = Math.max(latest, Number.parseInt(key, 10) || 0)
  const samples: PromptSample[] = []
  let partial = !entries.length || call.state !== 'completed' || usage?.state !== 'completed'
  let promptSteps = 0, compactions = 0
  const steps: ModelUsage[] = []
  for (const [key, raw] of entries) {
    const step = normalizeUsage(raw)
    if (!step) { partial = true; continue }
    steps.push(step)
    aggregate.push(step)
    if (step.totalTokens === undefined || step.inputTokens === undefined || step.outputTokens === undefined) partial = true
    if (step.id.startsWith('compaction:')) { compactions++; continue }
    attempts.delete(key.split(':', 1)[0]!)
    if (!key.startsWith(latest + ':')) continue
    promptSteps++
    const input = step.inputTokens ?? step.requestInputTokens
    if (input === undefined) continue
    samples.push({step: promptSteps, input,
      ...(step.inputTokens === undefined ? {preflight: true} : {cached: step.cachedInputTokens})})
  }
  return {
    activityId: call.id, retries, agentId: call.agentId, workerId: call.workerId,
    model: usage?.model ?? call.model, role: call.kind, promptSteps,
    samples: samples.slice(-32), totalTokens: sumUsage(steps).totalTokens, partial: partial || attempts.size > 0, compactions,
  }
}

function usageMetrics(host: Runtime, calls: StoredCall[], truncated: boolean): Usage {
  const all: ModelUsage[] = []
  const models = calls.map(call => {
    const record = host.store.get<UsageRecord>('model-usage', call.id)
    const visible = record?.id === call.id && !host.memory.cleanup.blocked('model-usage', call.id, record)
    return modelMetrics(call, visible ? record : undefined, all)
  })
  const totals = sumUsage(all)
  const partial = truncated || !all.length || models.some(model => model.partial)
  // An unfinished run can still have complete counters for every reported step.
  // Its denominators stay provisional, like the other totals shown with the partial flag.
  const cacheKnown = !truncated && all.length > 0 && models.every(model => model.totalTokens !== null) &&
    all.every(step => step.inputTokens !== undefined && step.cachedInputTokens !== undefined)
  const cachedInputTokens = cacheKnown ? totals.cachedInputTokens : null
  const inputTokens = totals.inputTokens
  return {
    inputTokens, cachedInputTokens, outputTokens: totals.outputTokens, totalTokens: totals.totalTokens,
    cachePercent: cachedInputTokens !== null && inputTokens ? cachedInputTokens * 100 / inputTokens : null,
    steps: all.length, partial, models: models.slice(0, 24), modelsTruncated: models.length > 24,
  }
}

const unavailable = () => new ChatError('run_missing', 'Turn unavailable.', 404)
const maximumCalls = 4096

/** One visible turn, including measured background activity. The execution envelope
 * excludes pauses before/after the first/last recorded activity and is not a charge. */
export function runInsights(host: Runtime, conversationId: string, owner: string, requested?: string): RunInsights {
  host.chat.assertVisibleConversation(conversationId, owner)
  const conversation = host.store.get<ChatConversation>('chat-conversation', conversationId)
  if (!conversation || conversation.deletedAt !== undefined) throw unavailable()
  const db = host.store.db
  const runId = requested ?? db.prepare("SELECT id FROM records WHERE kind='chat-run' AND json_extract(body,'$.conversationId')=? " +
    "AND json_extract(body,'$.feedback') IS NULL ORDER BY rowid DESC LIMIT 1").get(conversationId)?.id
  if (typeof runId !== 'string' || !visibleRun(host, conversationId, runId)) throw unavailable()
  return inspectRunMetrics(host, conversation, runId, maximumCalls)
}

// Callers must have already resolved an owner-visible conversation and turn.
export function inspectRunMetrics(host: Runtime, conversation: ChatConversation,
  runId: string, limit: number, pageAcceptance?: ReadonlyMap<string, AcceptanceMetrics>): RunInsights {
  const { db } = host.store
  const conversationId = conversation.id
  const visible = visibleCallReader(host, conversation)
  const rows = db.prepare("SELECT id,body FROM records WHERE kind='chat-call' AND json_extract(body,'$.conversationId')=? " +
    "AND json_extract(body,'$.runId')=? ORDER BY json_extract(body,'$.startedAt') DESC,rowid DESC LIMIT ?")
    .iterate(conversationId, runId, limit + 1)
  const tools: StoredCall[] = [], models: StoredCall[] = []
  let count = 0, truncated = false, start = Infinity, end = 0, complete = true
  for (const row of rows) {
    if (++count > limit) { truncated = true; break }
    const call = visible(String(row.id), JSON.parse(String(row.body)))
    if (!call) continue
    if (call.kind === 'tool') tools.push(call)
    else models.push(call)
    const stop = measuredEnd(call)
    if (stop === undefined) {
      if (call.kind !== 'tool' || call.state === 'running' || call.state === 'interrupted') complete = false
      continue
    }
    start = Math.min(start, call.startedAt)
    end = Math.max(end, stop)
  }
  const elapsedMs = models.length > 0 && complete && !truncated && end >= start ? end - start : null
  const stats = toolMetrics(tools, truncated)
  const usage = usageMetrics(host, models, truncated)
  const acceptance = (pageAcceptance ?? acceptanceForRuns(host, [{conversation, run: {id: runId, conversationId}}])).get(runId)
  return {runId, ...(acceptance && {acceptance}), tools: stats, usage, elapsedMs, truncated,
    partial: stats.partial || usage.partial || elapsedMs === null}
}
