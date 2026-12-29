import { z } from 'zod'

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/)
const request = id.describe('Project-wide write key. Use a fresh key per observation, reuse only for an identical retry.')
const text = z.string().max(3000).regex(/\S/)
const refs = z.array(text).min(1).max(50)
const resource = z.strictObject({ name: text, value: z.number().nonnegative(), unit: text, source: text })

export const protocol = z.strictObject({
  request_id: request, dataset: text, split: text, evaluator: text, metric: text,
  unit: text, direction: z.enum(['maximize','minimize']),
  conditions: text.describe('Relevant controls, preprocessing, seeds or budget. State unknowns.'),
  previous_id: id.optional().describe('Optional earlier protocol. The earlier version is retained.')
})

export const idea = z.strictObject({
  request_id: request, statement: text,
  parent_id: id.optional().describe('Optional parent research question.')
})

export const handoff = z.strictObject({
  candidate_id: id,
  run_id: id.describe('A run linked to this exact candidate.'),
  reference_id: id.optional().describe('Baseline run linked to its own candidate.'),
  counterexample_ids: z.array(id).min(1).max(12).optional().describe('Other runs that challenge or limit the claim.'),
  report_ref: z.string().max(320).regex(/\S/).optional().describe('Optional source locator, e.g. job/<id>/report. Never opened.')
})

export const note = z.strictObject({
  request_id: request, idea_id: id.optional().describe('Omit for a project-wide note.'),
  interpretation: text,
  evidence_ids: z.array(id).min(1).max(50).optional().describe('Distinct evidence IDs. Required unless handoff is supplied. Handoff links are added automatically.'),
  handoff: handoff.optional(),
  limits: text.optional(),
  supersedes_id: id.optional().describe('Earlier note to revise in the same scope. Omit to keep independent interpretations.')
}).refine(data=>!!data.handoff || !!data.evidence_ids, 'Provide evidence_ids or handoff')

export type Idea = z.infer<typeof idea>
export type Note = z.infer<typeof note>

export const cases = z.array(z.strictObject({
  id: z.string().min(1).max(160).regex(/\S/).describe('Stable case identifier within this protocol.'),
  status: z.enum(['measured','failed','timeout','invalid']),
  value: z.number().optional(),
  elapsed_ms: z.number().nonnegative().optional(),
  reason: z.string().max(500).optional()
})).min(1).max(1000).refine(rows=>new Set(rows.map(row=>row.id)).size===rows.length,
  'Duplicate case ID').refine(rows=>rows.every(row=>(row.status==='measured')===(row.value!==undefined)),
  'Only measured cases take a value and every measured case requires one')

export const run = z.strictObject({
  execution:z.strictObject({
    command:text.optional(), environment:text.optional(), parameters:text.optional(),
    case_evidence:text.optional().describe('Optional reference to the original per-case output. Never opened.')
  }).optional(),
  cases:cases.optional().describe('Per-case observations under protocol_id, paired by id. Use evidence for larger tables.'),
  request_id: request,
  idea_id: id.optional().describe('Optional question investigated by this run.'),
  candidate_id: id.optional().describe('Optional exact candidate ID used for this run.'),
  protocol_id: id.optional().describe('Required for measured outcomes. Use the exact protocol ID.'),
  outcome: z.enum(['measured','observed','interrupted','invalid']),
  value: z.number().optional().describe('Finite value in the recorded unit, only for measured outcomes.'),
  observation: text,
  evidence: refs.describe('Source references, e.g. log names, table rows or job IDs. Never dereferenced.'),
  resources: z.array(resource).min(1).max(50).optional(),
  prior_run_id: id.optional().describe('Previous attempt for a retry or continuation.'),
  corrects_id: id.optional().describe('Supersede a mistaken entry with this complete new record.')
})

const watch = z.boolean().optional().describe('Return changeWatch for current records. Notifications require separate host authorization.')

export const read = z.strictObject({
  view: z.enum(['summary','detail','related','handoffs','changes']),
  watch,
  ids: z.array(id).min(1).max(64).optional().describe('For changes only. Watch the same distinct run, candidate or note IDs across pages.'),
  id: id.optional().describe('Record ID for detail or related. Optional for handoffs to filter by note or linked record.'),
  request_id: id.optional().describe('For detail, a record write key instead of id. Delivery keys are local to the destination, not records.'),
  kind: z.enum(['protocol','run','candidate','snapshot','idea','note']).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: id.optional().describe('For changes use changeWatch.cursor or changes.cursor. For other lists use next_cursor.')
})

export const compare = z.strictObject({
  watch,
  focus:z.number().int().min(1).max(8).optional().describe('Include up to this many case gains, regressions and unique gains per run. Implies paired.'),
  paired:z.boolean().optional().describe('Compare matching case IDs including coverage, direction, failures and timing.'),
  reference_id: id, run_ids: z.array(id).min(1).max(50)
})

export type Protocol = z.infer<typeof protocol>
export type Run = z.infer<typeof run>
export type Read = z.infer<typeof read>
export type Compare = z.infer<typeof compare>

const ids = z.array(id).min(1).max(50)
const version = {
  request_id: request,
  label: text,
  version_ref: text.describe('Exact version, e.g. the submitted workspace checkpoint.'),
  change_set_id: id.optional().describe('Roppo changeSetId if supplied by the host.')
}

export const candidate = z.strictObject({
  ...version,
  artifacts: refs.optional().describe('Unverified references only. Never read as paths.'),
  snapshot_id: id.optional().describe('Existing host snapshot matching version_ref and change_set_id. Omit for reference only.'),
  source_ids: ids.optional().describe('Existing parent candidate IDs. No automatic merge.'),
  run_ids: ids.optional().describe('Existing runs without a candidate, if any.')
})
// A single optional project write. Identical protocol and version descriptions
// are reused. All observations remain explicitly attributed to their caller.
export const trial = z.strictObject({
  request_id:request,
  candidate:candidate.omit({request_id:true,run_ids:true}),
  protocol:z.union([id,protocol.omit({request_id:true})]).describe('Existing protocol ID or complete conditions.'),
  measurement:run.omit({request_id:true,candidate_id:true,protocol_id:true,corrects_id:true})
})
export type Trial=z.infer<typeof trial>

export const restore = z.strictObject({
  request_id: id.describe('Delivery key scoped to the project and destination. Reuse for the same delivery only.'),
  candidate_id: id
})
export const fileRoles = z.enum(['code','config','dependencies','predictions','weights','checkpoint','log','other'])
export const snapshot = z.strictObject({
  ...version,
  files: z.array(z.strictObject({
    path: z.string().min(1).max(1024), role: fileRoles,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().nonnegative()
  })).min(1).max(1024)
})
export type Candidate = z.infer<typeof candidate>
export type Snapshot = z.infer<typeof snapshot>
export type Restore = z.infer<typeof restore>
