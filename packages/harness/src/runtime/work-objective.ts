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
  artifact?: z.infer<typeof reportedArtifact>
  /** Assigned only by an authorized host. The tool accepts file names, not a snapshot ID. */
  snapshot?: import('../environments/workspace-manager.js').SharedSnapshot
}

export const reportCheckpointInput = z.strictObject({
  report: z.string().trim().min(1).max(4000),
  sources: z.array(z.string().trim().min(1).max(500)).max(6).optional(),
  unresolved: z.string().trim().min(1).max(700).optional(),
})
// Optional, author-supplied metadata. These references never confer access or verify a file.
const reportedArtifact = z.strictObject({
  version_ref: z.string().trim().min(1).max(160),
  baseline_ref: z.string().trim().min(1).max(160).optional(),
  conditions: z.string().trim().min(1).max(320).optional(),
})
export const artifactCheckpointInput = reportCheckpointInput.extend({artifact: reportedArtifact.optional()})

export const checkpointDescription = 'Save a substantive partial report for handoff: finding, source locations and unresolved question. Return the final report as normal text.'

/** The host binds the destination and authorization. The model cannot select another assignment to write to. */
export function createReportCheckpointTool(publish: (checkpoint: ReportCheckpoint, context: ToolContext) => Promise<Json>): HarnessTool {
  const { $schema, ...schema }=z.toJSONSchema(reportCheckpointInput)
  return {name:'report_checkpoint',description:checkpointDescription,effect:'write',inputSchema:schema as JsonObject,
    execute(args,context) { return publish({id:context.operationId,...reportCheckpointInput.parse(args)},context) }}
}

// Keep each observation intact when equal results or sources refer to different versions.
function checkpointParts({artifact, report, sources, unresolved, snapshot}: ReportCheckpoint, index:number) {
  if (snapshot) return [JSON.stringify({snapshot:index+1,files:snapshot.files.map(file=>file.path),reportedArtifact:artifact,report,sources,unresolved})]
  if (!artifact) return [report, ...(sources ?? []), unresolved]
  const {version_ref, baseline_ref, conditions} = artifact
  return [JSON.stringify({reportedArtifact:{version_ref, baseline_ref, conditions}, report, sources, unresolved})]
}

/** A checkpoint is evidence supplied by its author. Source access is checked by the host before delivery. */
export function appendReportCheckpoint(saved: readonly ReportCheckpoint[], checkpoint: ReportCheckpoint) {
  const prior = saved.find(entry => entry.id === checkpoint.id)
  if (prior) {
    if (prior.report !== checkpoint.report || prior.unresolved !== checkpoint.unresolved ||
        prior.artifact?.version_ref !== checkpoint.artifact?.version_ref ||
        prior.artifact?.baseline_ref !== checkpoint.artifact?.baseline_ref ||
        prior.artifact?.conditions !== checkpoint.artifact?.conditions ||
        JSON.stringify(prior.snapshot)!==JSON.stringify(checkpoint.snapshot) ||
        JSON.stringify(prior.sources ?? []) !== JSON.stringify(checkpoint.sources ?? [])) {
      throw Error('Checkpoint key reused with different content')
    }
    return saved
  }
  if (saved.length >= 24) throw Error('Checkpoint limit reached. Submit the final report.')
  return [...saved, checkpoint]
}

export function checkpointReport(checkpoints: readonly ReportCheckpoint[], finalReport?: string, start=0): string {
  if (!finalReport?.trim()) return checkpoints.map((entry,index) =>
    checkpointParts(entry,start+index).filter(Boolean).join('\n')).join('\n\n')

  // A final message may only acknowledge the handoff. Keep its conclusion first and
  // retain any distinct evidence behind the same paged resource after completion.
  let text = finalReport
  for (const [index, entry] of checkpoints.entries()) {
    const additional: string[] = []
    for (const part of checkpointParts(entry,start+index)) {
      if (part && !text.includes(part) && !additional.some(line => line.includes(part))) additional.push(part)
    }
    if (additional.length) text += `\n\n[Saved checkpoint ${start + index + 1}]\n${additional.join('\n')}`
  }
  return text
}
