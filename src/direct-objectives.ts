import { ToolNotExecutedError, admitObjectiveStep, appendReportCheckpoint, checkpointReport, reportInstruction, type ObjectiveAdmission, type ReportCheckpoint } from '#roppo-harness'
import type { ModelRequest, ModelResult } from './model.ts'
import { stableDigest } from './sources.ts'
import type { Store } from './store.ts'
import type { WorkItem } from './work.ts'
import { assistantIdentity } from './direct-assistant-sessions.ts'
import { modelSteps } from './execution-limits.ts'

/** Links, usage and evidence have the same retention boundary as their owning work records. */
export class DirectObjectives {
  reportRevision = 0

  constructor(private readonly store: Store) {
    store.db.exec("CREATE INDEX IF NOT EXISTS work_objective_scope ON records(json_extract(body,'$.objectiveScope')) WHERE kind='work' AND json_type(body,'$.objectiveScope')='text'")
    store.db.exec("CREATE INDEX IF NOT EXISTS work_objective_todo ON records(json_extract(body,'$.objectiveTodoScope')) WHERE kind='work' AND json_type(body,'$.objectiveTodoScope')='text'")
    store.db.exec("CREATE INDEX IF NOT EXISTS work_shared_reports ON records(json_extract(body,'$.objectiveId'),json_extract(body,'$.assignmentId')) WHERE kind='work' AND json_type(body,'$.objectiveId')='text'")
  }

  private get(id: string) {
    const item = this.store.get<WorkItem>('work', id)
    if (item?.kind !== 'agent') throw Error('Work objective is unavailable')
    return item
  }

  private initialize(source: WorkItem, limit: number, legacy: boolean) {
    const historical = legacy ? this.store.db.prepare(
      "WITH RECURSIVE family(id) AS (SELECT id FROM records WHERE kind='work' AND coalesce(body ->> '$.assistantId',id)=? " +
      "UNION SELECT w.id FROM records w JOIN family f ON w.body ->> '$.agentId'=f.id WHERE w.kind='work') " +
      "SELECT count(*) AS n FROM records u, json_each(u.body,'$.steps') s WHERE u.kind='model-usage' AND u.body ->> '$.agentId' IN family " +
      "AND json_type(s.value,'$.inputTokens')='integer'"
    ).get(assistantIdentity(source)) : undefined
    this.store.put('work', source.id, {...source, objectiveId: source.id,
      objectiveBudget: {limit, priorSteps: Number(historical?.n ?? 0), admitted:{}}})
    return source.id
  }

  private scoped(field: 'objectiveScope' | 'objectiveTodoScope', value?: string) {
    if (!value) return
    const found = this.store.db.prepare(`SELECT id FROM records WHERE kind='work' AND json_type(body,'$.${field}')='text'
      AND json_extract(body,'$.${field}')=? ORDER BY rowid DESC LIMIT 1`).get(value)
    return found ? this.get(String(found.id)) : undefined
  }

  /** Bind the logical issue inside the same transaction as the work reservation. */
  attach(item: WorkItem, parent: WorkItem | undefined, options: {
    key?: string; todo?: string; previous?: WorkItem; limit?: number; reserveForHandoff?: number
  } = {}) {
    const current = this.get(item.id)
    if (current.objectiveId) return
    const scopeOf = (key?: string) => key && stableDigest([item.assignmentId,parent ? assistantIdentity(parent) : null,key])
    const scope = scopeOf(options.key ?? options.todo)
    const todoScope = scopeOf(options.todo)
    const keyed = this.scoped('objectiveScope',scope)
    const todo = this.scoped('objectiveTodoScope',todoScope) ?? (todoScope===scope ? keyed : this.scoped('objectiveScope',todoScope))
    const previous = options.previous && this.get(options.previous.id)
    const candidates = [previous,keyed,todo,parent]
    const anchors = new Set(candidates.flatMap(source => source?.objectiveId ? [source.objectiveId] : []))
    if (anchors.size > 1) throw new ToolNotExecutedError('These work and Todo references belong to different budgets. Use the original work reference.')
    const inherited = previous ?? keyed ?? todo
    const limit = options.limit ?? modelSteps.default
    const anchor = anchors.values().next().value
    const objectiveId = anchor ?? this.initialize(inherited ?? current,limit,!!inherited)
    if (inherited && !inherited.objectiveId && anchor)
      this.store.put('work',inherited.id,{...inherited,objectiveId})
    const inFlight = inherited && (inherited.state==='starting' || inherited.state==='running')
    const reserve = Math.max(options.reserveForHandoff ?? 0, parent?.reserveForHandoff ?? 0, (inFlight && inherited.reserveForHandoff) || 0)
    const root = this.get(objectiveId)
    const budget = root.objectiveBudget!
    if (reserve >= budget.limit) throw new ToolNotExecutedError('The steps reserved for handoff must be fewer than the shared budget of '+budget.limit+'.')
    const remaining = budget.limit - (budget.priorSteps ?? 0) - Object.keys(budget.admitted).length
    if (remaining - reserve <= Number(item.depth !== root.depth)) {
      const source = inherited && !inherited.userStopped && savedWorkReport(inherited) ? ' Read job/'+inherited.id+'/report.' : ''
      throw new ToolNotExecutedError('No steps are available for this assignment. Use the saved evidence.'+source)
    }
    const sources = new Set([...(inherited ? [inherited.id,...inherited.handoffSources ?? []] : []),
      ...(parent ? [parent.id,...parent.handoffSources ?? []] : [])])
    this.store.put('work',item.id,{...this.get(item.id),objectiveId,...(scope && {objectiveScope:scope}),
      ...(todoScope && {objectiveTodoScope:todoScope}),...(reserve && {reserveForHandoff:reserve}),
      ...(sources.size && {handoffSources:[...sources]})})
  }

  admission(item: WorkItem): ObjectiveAdmission | undefined {
    if (!item.objectiveId) return
    const rootId = item.objectiveId
    return {admit: (stepId) => this.store.atomic(() => {
      const row = this.store.db.prepare("SELECT body->>'$.objectiveBudget' AS budget, body->>'$.depth' AS depth FROM records WHERE kind='work' AND id=?").get(rootId)
      if (typeof row?.budget !== 'string') throw Error('Shared budget is unavailable')
      const budget: NonNullable<WorkItem['objectiveBudget']> = JSON.parse(row.budget)
      const phase = admitObjectiveStep(budget, stepId, item.depth === row.depth,item.reserveForHandoff)
      // Only the internal counter changes. Keep the retained report and any concurrently saved work fields.
      this.store.db.prepare("UPDATE records SET body=json_set(body,'$.objectiveBudget',json(?)) WHERE kind='work' AND id=?").run(JSON.stringify(budget),rootId)
      return phase
    })}
  }

  checkpoint(id: string, entry: ReportCheckpoint) {
    return this.store.atomic(() => {
      const item = this.get(id)
      if (item.state !== 'running') throw Error('This executor is no longer active')
      const saved = appendReportCheckpoint(item.reportCheckpoints ?? [], entry)
      const updated = {...item, reportCheckpoints:saved}
      this.store.put('work', id, updated)
      return updated
    })
  }

  state(item: WorkItem) {
    const budget = item.objectiveId && this.get(item.objectiveId).objectiveBudget
    if (!budget) return
    const remaining = Math.max(0,budget.limit - (budget.priorSteps ?? 0) - Object.keys(budget.admitted).length)
    return {limit:budget.limit,remaining,...(item.reserveForHandoff && {
      reservedForHandoff:item.reserveForHandoff,availableNow:Math.max(0,remaining-item.reserveForHandoff)})}
  }

  canReadSource(source: WorkItem, reader: WorkItem) {
    if (!source.objectiveId || source.id === reader.id || source.objectiveId !== reader.objectiveId) return false
    if (reader.handoffSources?.includes(source.id)) return true
    return source.assignmentId === reader.assignmentId && source.depth === reader.depth &&
      (source.assistantParentId ?? source.agentId) === (reader.assistantParentId ?? reader.agentId)
  }

  sources(item: WorkItem) {
    if (!item.objectiveId) return []
    const peers=this.store.db.prepare(
      "SELECT id FROM records WHERE kind='work' AND json_type(body,'$.objectiveId')='text' AND json_extract(body,'$.objectiveId')=? " +
      "AND json_extract(body,'$.assignmentId')=? AND id<>? AND (json_array_length(body,'$.reportCheckpoints')>0 OR json_type(body,'$.result.report')='text') ORDER BY rowid DESC"
    ).all(item.objectiveId,item.assignmentId,item.id)
    const ids=new Set([...(item.handoffSources ?? []),...peers.map(row=>String(row.id))])
    return [...ids].flatMap(id => {
      const source=this.store.get<WorkItem>('work',id)
      return source && this.canReadSource(source,item) && savedWorkReport(source) ? [source] : []
    })
  }
}

export function savedWorkReport(item: WorkItem): string | undefined {
  const result = item.result as {report?:unknown;partialRecovery?:boolean} | undefined
  if ((item.state === 'completed' || result?.partialRecovery) && typeof result?.report === 'string' && result.report.trim()) return result.report
  return checkpointReport(item.reportCheckpoints ?? []) || undefined
}

/** Native runtimes own their private inference loop. Meter the admitted activation and each visible tool action. */
export async function runNativeObjective(
  request: ModelRequest, execute: (request:ModelRequest)=>Promise<ModelResult>,
): Promise<ModelResult> {
  const {objective,...base}=request
  if(!objective)return execute(base)
  const runKey=stableDigest([request.activity?.agentId,request.threadId ?? '',request.input])
  const closing=objective.admit('native/turn/'+runKey)==='report'
  const finalInput=closing ? await objective.closingEvidence?.() : undefined
  const stop=new AbortController()
  let reportOnly=closing
  const original=request.onTool
  try {
    return await execute({...base,
      signal:request.signal ? AbortSignal.any([request.signal,stop.signal]) : stop.signal,
      ...(closing && {tools:[],allowNativeTools:false,reuseDynamicTools:false,instructions:request.instructions+'\n'+reportInstruction,
        ...(finalInput && {input:request.input+'\n'+finalInput})}),
      onTool:original && (async(name,args,callId)=>{
        try {
          const phase=objective.admit('native/tool/'+runKey+'/'+callId)
          reportOnly ||= phase==='report'
        } catch(error) {
          stop.abort(error)
          throw error
        }
        if(reportOnly)return {success:false,contentItems:[{type:'inputText',text:[reportInstruction,await objective.closingEvidence?.()].filter(Boolean).join('\n')}]}
        return original(name,args,callId)
      }),
    })
  } catch(error) {
    if(stop.signal.aborted)throw stop.signal.reason
    throw error
  }
}
