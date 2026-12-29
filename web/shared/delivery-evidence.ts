/** Read-only operator projection. Paths, arbitrary tool outputs, prompts and hidden
 * approval drafts never belong to this transport. */
export type CommitEvidence = {
  kind: 'push' | 'project'
  sha: string
  runId: string
  callId?: string
  check?: 'passed' | 'failed'
}

export interface DeliveryVersion {
  id: string
  size: number
  createdAt: number
  sha256?: string
  speaker?: string
  relation: 'selected' | 'path' | 'name'
}

export interface DeliveryInput {
  kind: 'supplied' | 'worker' | 'document' | 'retained'
  attachmentId?: string
  deliveryId?: string
  name: string
  size: number
  sha256: string
}

export interface ScheduleOrigin {
  id: string
  name: string
  at: number
}

// Only a cited file with matching bytes can carry a pass or failure. A project
// test, a release approval and the enclosing review each have a different scope.
export type DeliveryCoverage =
  | { state: 'unchecked' | 'unknown' | 'different' | 'commit' | 'pending' | 'running' }
  | {
      state: 'passed' | 'failed'
      method: 'program' | 'agent' | 'both'
      rule?: 'file_exists' | 'text_contains' | 'json_equals' | 'xlsx_cell_equals'
    }
  | { state: 'previous'; deliveryId: string }

export interface DeliveryEvidence {
  version: DeliveryVersion & {
    name: string
    integrity: 'checked' | 'computed' | 'recorded' | 'missing' | 'retained' | 'mismatch'
    preview?: 'text' | 'image'
  }
  origin: {
    messageId: string
    schedule?: ScheduleOrigin
    runId: string
    call?: { id: string; name: string }
    handoffTo?: string
    taskId?: string
    changes?: boolean
    issuedAt: number
    mode: 'assistant' | 'worker' | 'retained' | 'document'
  }
  inputs: DeliveryInput[]
  reviews: {
    coverage: DeliveryCoverage
    approvedAt?: number
    inspected?: boolean
    acceptance?: {
      scope: 'task' | 'step'
      at: number
      state: 'pending' | 'running' | 'passed' | 'failed' | 'insufficient' | 'errored' | 'stale'
      cited: boolean
    }
    project?: CommitEvidence
  }
  history: DeliveryVersion[]
  before?: string
}

export interface DeliveryComparison {
  from: DeliveryVersion
  to: DeliveryVersion
  kind: 'same' | 'text' | 'binary' | 'large' | 'retained' | 'unavailable'
  patch?: string
}
