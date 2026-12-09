import { admitObjectiveStep, appendReportCheckpoint, checkpointReport, reportInstruction, type ObjectiveAdmission, type ReportCheckpoint } from '#roppo-harness'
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

  /** Called inside the work reservation transaction, after file grants and dependencies are captured. */
  attach(item: WorkItem, parent: WorkItem | undefined, key: string | undefined, previous?: WorkItem, limit = modelSteps.default) {
    const current = this.get(item.id)
    if (current.objectiveId) return
    const scope = key && stableDigest([item.assignmentId, parent ? assistantIdentity(parent) : null, key])
    const match = scope ? this.store.db.prepare("SELECT id FROM records WHERE kind='work' AND json_type(body,'$.objectiveScope')='text' AND json_extract(body,'$.objectiveScope')=? ORDER BY rowid DESC LIMIT 1").get(scope) : undefined
    const inherited = previous ? this.get(previous.id) : match ? this.get(String(match.id)) : undefined
    if (parent?.objectiveId && inherited?.objectiveId && parent.objectiveId!==inherited.objectiveId)
      throw Error('Replacement and parent have different work budgets')
    const anchor = inherited ? inherited.objectiveId ?? this.initialize(inherited, limit, true) :
      parent?.objectiveId
    const objectiveId = anchor ?? this.initialize(current, limit, false)
    const sources = new Set([...(inherited ? [inherited.id,...inherited.handoffSources ?? []] : []),
      ...(parent ? [parent.id,...parent.handoffSources ?? []] : [])])
    this.store.put('work', item.id, {...this.get(item.id), objectiveId, ...(scope && {objectiveScope:scope}),
      ...(sources.size && {handoffSources:[...sources]})})
  }

  admission(item: WorkItem): ObjectiveAdmission | undefined {
    if (!item.objectiveId) return
    const rootId = item.objectiveId
    return {admit: (stepId) => this.store.atomic(() => {
      const row = this.store.db.prepare("SELECT body->>'$.objectiveBudget' AS budget, body->>'$.depth' AS depth FROM records WHERE kind='work' AND id=?").get(rootId)
      if (typeof row?.budget !== 'string') throw Error('Shared budget is unavailable')
      const budget: NonNullable<WorkItem['objectiveBudget']> = JSON.parse(row.budget)
      const phase = admitObjectiveStep(budget, stepId, item.depth === row.depth)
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
    return budget ? {limit:budget.limit, remaining:Math.max(0, budget.limit - (budget.priorSteps ?? 0) - Object.keys(budget.admitted).length)} : undefined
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
