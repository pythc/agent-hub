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
    approvedAt?: number
    inspected?: boolean
    acceptance?: {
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
