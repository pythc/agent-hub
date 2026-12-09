import { z } from 'zod'
import type { HarnessTool, Json, JsonObject, ToolContext } from '../contracts/index.js'

/** Host storage implements the transaction over a logical assignment, independent of its executor. */
export interface ObjectiveBudget {
  limit: number
  priorSteps?: number
  admitted: Record<string, 'work' | 'report'>
}

export const reportInstruction =
  'The work budget is closing. Deliver your report now using the evidence already obtained. Include source references, unresolved questions and any limits. Return the report as text.'

export class ObjectiveBudgetExhausted extends Error {
  constructor() { super('The shared work budget is exhausted. Recover the existing report and checkpoints.') }
}

export interface ObjectiveAdmission {
  admit(stepId: string): 'work' | 'report'
  /** Bounded, authorized evidence to bring back when the provider no longer has reading tools. */
  closingEvidence?(): Promise<string | undefined>
}

/** Call within the storage transaction, immediately before dispatch. A replay keeps the original decision. */
export function admitObjectiveStep(budget: ObjectiveBudget, stepId: string, canFinish: boolean, reserveForHandoff = 0): 'work' | 'report' {
  const previous = Object.hasOwn(budget.admitted, stepId) && budget.admitted[stepId]
  if (previous) return previous
  if (!Number.isSafeInteger(reserveForHandoff) || reserveForHandoff < 0 || reserveForHandoff >= budget.limit)
    throw Error('The handoff reserve must fit within the shared work budget')
  const availableLimit = budget.limit - reserveForHandoff
  const remaining = availableLimit - (budget.priorSteps ?? 0) - Object.keys(budget.admitted).length
  if (remaining <= (canFinish ? 0 : 1)) throw new ObjectiveBudgetExhausted()
  const reserve = Math.min(8, Math.ceil(availableLimit / 8))
  const phase = remaining <= reserve + Number(!canFinish) ? 'report' : 'work'
  budget.admitted[stepId] = phase
  return phase
}

export interface ReportCheckpoint {
  id: string
  report: string
  sources?: string[]
  unresolved?: string
}

export const reportCheckpointInput = z.strictObject({
  report: z.string().trim().min(1).max(4000),
  sources: z.array(z.string().trim().min(1).max(500)).max(6).optional(),
  unresolved: z.string().trim().min(1).max(700).optional(),
})
export const checkpointDescription = 'Save a substantive partial report for handoff: finding, source locations and unresolved question. Return the final report as normal text.'

/** The host binds the destination and authorization. The model cannot select another assignment to write to. */
export function createReportCheckpointTool(publish: (checkpoint: ReportCheckpoint, context: ToolContext) => Promise<Json>): HarnessTool {
  const { $schema, ...schema }=z.toJSONSchema(reportCheckpointInput)
  return {name:'report_checkpoint',description:checkpointDescription,effect:'write',inputSchema:schema as JsonObject,
    execute(args,context) { return publish({id:context.operationId,...reportCheckpointInput.parse(args)},context) }}
}

/** A checkpoint is evidence supplied by its author. Source access is checked by the host before delivery. */
export function appendReportCheckpoint(saved: readonly ReportCheckpoint[], checkpoint: ReportCheckpoint) {
  const prior = saved.find(entry => entry.id === checkpoint.id)
  if (prior) {
    if (prior.report !== checkpoint.report || prior.unresolved !== checkpoint.unresolved ||
        JSON.stringify(prior.sources ?? []) !== JSON.stringify(checkpoint.sources ?? [])) {
      throw Error('Checkpoint key reused with different content')
    }
    return saved
  }
  if (saved.length >= 24) throw Error('Checkpoint limit reached. Submit the final report.')
  return [...saved, checkpoint]
}

export function checkpointReport(checkpoints: readonly ReportCheckpoint[]): string {
  return checkpoints.map(({report, sources, unresolved}) =>
    [report, ...(sources ?? []), unresolved].filter(Boolean).join('\n')).join('\n\n')
}
