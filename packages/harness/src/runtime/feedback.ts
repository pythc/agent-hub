import type { JsonObject, ModelUsage, RunOptions } from '../contracts/index.js'
import { ModelBudgetError } from './budget.js'
import { ObjectiveBudgetExhausted } from './work-objective.js'
import { stableId, type ExecutionLog } from './journal.js'

export type Assessment = {
  objective: 'complete' | 'partial' | 'blocked' | 'unknown'
  verification: 'verified' | 'failed' | 'insufficient' | 'unchecked'
}
export type Outcome = Assessment & {
  stop: 'returned' | 'budget' | 'deadline' | 'cancelled' | 'error' | 'rejected'
}
type Scope = Readonly<{ runId: string; taskId: string; attemptId: string; root: boolean }>
export type RuntimeFact = {
  key: string
  revision: string
  summary: string
  /** Recheck the current revision and grant before both measurement and dispatch. */
  current?: () => boolean
}
type ToolEvent = Scope & { operationId: string; name: string }
/** Trusted, host-supplied, synchronous observers. No mutable run state or tool grants. */
export interface HarnessExtension {
  id: string
  version: string
  priority?: number
  beforeModel?(event: Scope & { turn: number }): readonly RuntimeFact[] | void
  afterModel?(event: Scope & { turn: number; calls: number; usage?: ModelUsage }): void
  beforeTool?(event: ToolEvent): void
  afterTool?(event: ToolEvent & { outcome: string }): void
  /** Host evidence only. Optional repair shares the ordinary output repair budget. */
  beforeAcceptance?(event: Scope & { turn: number; output: string }): (Assessment & { repair?: string }) | void
  onFinish?(event: Scope & Outcome): void
}
export interface RuntimeFeedback {
  extensions?: readonly HarnessExtension[]
  team?: boolean
  maxBytes?: number
}

export function bindFeedback(config: RuntimeFeedback) {
  const ids = new Set<string>()
  const extensions = [...(config.extensions ?? [])]
    .map((ext) => {
      if (!ext.id?.trim() || !ext.version?.trim() || ids.has(ext.id) || !Number.isFinite(ext.priority ?? 0))
        throw Error('Invalid or duplicate runtime extension')
      ids.add(ext.id)
      return {
        id: ext.id,
        version: ext.version,
        priority: ext.priority ?? 0,
        beforeModel: ext.beforeModel?.bind(ext),
        afterModel: ext.afterModel?.bind(ext),
        beforeTool: ext.beforeTool?.bind(ext),
        afterTool: ext.afterTool?.bind(ext),
        beforeAcceptance: ext.beforeAcceptance?.bind(ext),
        onFinish: ext.onFinish?.bind(ext),
      }
    })
    .sort((a, b) => b.priority - a.priority)
  const maxBytes = config.maxBytes ?? 1536
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 128 || maxBytes > 8192)
    throw Error('Invalid runtime feedback byte limit')
  return { extensions, maxBytes, team: config.team === true }
}

export class AcceptanceRejected extends Error {}
export function stopReason(error: unknown, cancelled: boolean, expired: boolean): Outcome['stop'] {
  if (expired) return 'deadline'
  if (cancelled) return 'cancelled'
  if (
    error instanceof ObjectiveBudgetExhausted ||
    (error instanceof ModelBudgetError && error.reason !== 'quote_unavailable')
  )
    return 'budget'
  return error instanceof AcceptanceRejected ? 'rejected' : 'error'
}

export type Contribution = { state: string; report?: string; artifacts?: number; tokens?: number }
/** Count exact duplicate reports, never infer utility, truth, or improvement from prose. */
export function contributionSummary(rows: readonly Contribution[]) {
  const distinct = new Set<string>()
  let reports = 0,
    artifacts = 0,
    pending = 0,
    failed = 0,
    reportedTokens = 0,
    missingUsage = 0
  for (const row of rows) {
    if (row.state === 'completed') {
      if (row.report) {
        reports++
        distinct.add(stableId(row.report))
      }
      artifacts += row.artifacts ?? 0
    } else if (['failed', 'cancelled', 'interrupted', 'stopped'].includes(row.state)) failed++
    else pending++
    if (row.tokens === undefined) missingUsage++
    else reportedTokens += row.tokens
  }
  return {
    tasks: rows.length,
    pending,
    failed,
    reports,
    distinctReports: distinct.size,
    artifacts,
    reportedTokens,
    missingUsage,
  }
}

export type ContributionTotals = ReturnType<typeof contributionSummary>
export function contributionChange(now: ContributionTotals, prior?: ContributionTotals) {
  if (
    !prior ||
    now.tasks < prior.tasks ||
    now.reports < prior.reports ||
    now.distinctReports < prior.distinctReports
  )
    return
  return {
    reports: now.reports - prior.reports,
    distinctReports: now.distinctReports - prior.distinctReports,
    artifacts: now.artifacts - prior.artifacts,
    ...(!now.missingUsage &&
      !prior.missingUsage &&
      now.reportedTokens >= prior.reportedTokens && { tokens: now.reportedTokens - prior.reportedTokens }),
  }
}

type Mark = { key: string; digest: string; totals?: ContributionTotals }
const unknown: Assessment = { objective: 'unknown', verification: 'unchecked' }
const objectives = ['blocked', 'partial', 'unknown', 'complete'] as const
const verification = ['failed', 'insufficient', 'unchecked', 'verified'] as const

export class RunFeedback {
  private readonly seen = new Map<string, Map<string, string>>()
  private readonly totals = new Map<string, ContributionTotals>()
  private readonly reads = new Map<string, Map<string, string>>()
  private readonly unchanged = new Map<string, { name: string; digest: string }>()
  private readonly assessments = new Map<string, Assessment>()
  private readonly children = new Map<string, Set<string>>()
  constructor(
    private config: ReturnType<typeof bindFeedback>,
    private log: ExecutionLog,
    private runId: string,
    private root: string,
    private attempt: (task: string) => string,
    private limits: RunOptions['limits'],
  ) {}

  private scope(taskId: string): Scope {
    return { runId: this.runId, taskId, attemptId: this.attempt(taskId), root: taskId === this.root }
  }
  child(parent: string, id: string) {
    if (!this.config.team) return
    const children = this.children.get(parent) ?? new Set<string>()
    children.add(id)
    this.children.set(parent, children)
  }
  // Observe ordered receipts (including replay), never disable a read or cache its answer.
  receipt(id: string, name: string, args: string, content: string, effect: 'read' | 'write') {
    if (!this.config.team) return
    if (effect === 'write') {
      this.reads.delete(id)
      this.unchanged.delete(id)
      return
    }
    const reads = this.reads.get(id) ?? new Map<string, string>()
    const key = stableId(name, args),
      digest = stableId(key, content)
    if (reads.get(key) === digest) this.unchanged.set(id, { name, digest })
    else if (this.unchanged.get(id)?.digest === reads.get(key)) this.unchanged.delete(id)
    reads.set(key, digest)
    this.reads.set(id, reads)
  }
  private team(id: string) {
    const children = this.children.get(id)
    if (!children?.size) return
    const rows = Array.from(children, (child) => {
      const r = this.log.read('task/' + child)?.report as JsonObject | undefined
      return {
        state: String(r?.status ?? 'running'),
        report: r?.output as string | undefined,
        artifacts: Array.isArray(r?.artifacts) ? r.artifacts.length : 0,
        tokens: r?.reportedTokens as number | undefined,
      }
    })
    const result = contributionSummary(rows)
    const budget = this.log.read('budget')
    const limits = this.limits
    const tokens = limits?.maxTokens
    const wall = limits?.maxWallMs
    return {
      result,
      resources: {
        ...(tokens !== undefined && { unreservedTokens: Math.max(0, tokens - Number(budget?.tokens ?? 0)) }),
        ...(wall !== undefined && {
          remainingSeconds: Math.max(
            0,
            Math.ceil((Number(this.log.read('format')!.startedAt) + wall - Date.now()) / 1000),
          ),
        }),
      },
    }
  }
  prepare(id: string, turn: number) {
    const marks: Mark[] = []
    const guards: (() => boolean)[] = []
    const facts: { source: string; key: string; revision: string; summary: string }[] = []
    const scope = this.scope(id)
    const seen = this.seen.get(id)
    const team = this.team(id)
    const data: JsonObject = { origin: 'runtime' }
    const repeat = this.unchanged.get(id)
    if (repeat && seen?.get('repeat') !== repeat.digest) {
      const sameRead = { tool: repeat.name, unchanged: true }
      if (Buffer.byteLength(JSON.stringify({ ...data, sameRead })) <= this.config.maxBytes) {
        data.sameRead = sameRead
        marks.push({ key: 'repeat', digest: repeat.digest })
      }
    }
    if (this.config.extensions.length) data.facts = facts
    if (team) {
      const digest = stableId(JSON.stringify(team.result))
      if (seen?.get('team') !== digest) {
        const delta = contributionChange(team.result, this.totals.get(id))
        const sample = { ...team.result, ...team.resources, ...(delta && { sinceLast: delta }) }
        if (Buffer.byteLength(JSON.stringify({ ...data, team: sample })) <= this.config.maxBytes) {
          data.team = sample
          marks.push({ key: 'team', digest, totals: team.result })
        }
      }
    }
    for (const ext of this.config.extensions) {
      for (const fact of ext.beforeModel?.({ ...scope, turn }) ?? []) {
        const { key, revision, summary } = fact
        if (
          ![key, revision, summary].every((s) => typeof s === 'string' && s.length > 0) ||
          (fact.current && !fact.current())
        )
          continue
        const ref = stableId(ext.id, key),
          digest = stableId(revision, summary)
        if (seen?.get(ref) === digest || marks.some((m) => m.key === ref)) continue
        facts.push({ source: ext.id, key, revision, summary })
        if (Buffer.byteLength(JSON.stringify(data)) > this.config.maxBytes) {
          facts.pop()
          continue
        }
        marks.push({ key: ref, digest })
        if (fact.current) guards.push(fact.current.bind(fact))
      }
    }
    if (!facts.length) delete data.facts
    if (!marks.length) return
    const text = JSON.stringify(data)
    if (Buffer.byteLength(text) > this.config.maxBytes) return
    return {
      text,
      marks,
      check: () => {
        if (guards.some((current) => !current())) throw Error('Runtime observation is no longer current')
      },
    }
  }

  /** Called from the durable model reply, including reconstruction after a restart. */
  delivered(id: string, marks: Mark[] | undefined) {
    const cursor = this.seen.get(id) ?? new Map<string, string>()
    for (const mark of marks ?? []) {
      cursor.set(mark.key, mark.digest)
      if (mark.totals) this.totals.set(id, mark.totals)
    }
    this.unchanged.delete(id)
    this.seen.set(id, cursor)
  }
  observe(id: string, event: 'beforeTool' | 'afterTool' | 'afterModel' | 'onFinish', data: object) {
    for (const ext of this.config.extensions) {
      try {
        const handler = ext[event] as ((event: object) => void) | undefined
        if (handler) void Promise.resolve(handler({ ...this.scope(id), ...structuredClone(data) })).catch(() => {})
      } catch {
        /* Observers cannot turn a completed effect into a retry. */
      }
    }
  }
  assess(id: string, turn: number, output: string) {
    const key = 'assessment/' + this.attempt(id) + '/' + turn
    let saved = this.log.read(key)
    if (!saved) {
      let result: Assessment | undefined
      let repair: string | undefined
      for (const ext of this.config.extensions) {
        const v = ext.beforeAcceptance?.({ ...this.scope(id), turn, output })
        if (!v) continue
        if (!objectives.includes(v.objective) || !verification.includes(v.verification))
          throw Error('Invalid host assessment')
        // Conservative merge: a later verifier cannot erase an earlier contradiction.
        result = {
          objective:
            objectives[
              Math.min(objectives.indexOf(v.objective), objectives.indexOf(result?.objective ?? 'complete'))
            ]!,
          verification:
            verification[
              Math.min(
                verification.indexOf(v.verification),
                verification.indexOf(result?.verification ?? 'verified'),
              )
            ]!,
        }
        repair ||= v.repair?.trim().slice(0, 2048)
      }
      saved = { ...(result ?? unknown), ...(repair && { repair }) }
      this.log.commit(key, saved)
    }
    this.assessments.set(id, {
      objective: saved.objective as Assessment['objective'],
      verification: saved.verification as Assessment['verification'],
    })
    return saved.repair as string | undefined
  }
  finish(id: string, stop: Outcome['stop']) {
    const verdict = this.assessments.get(id)
    const outcome: Outcome = { ...(stop === 'returned' && verdict ? verdict : unknown), stop }
    this.observe(id, 'onFinish', outcome)
    return outcome
  }
}
