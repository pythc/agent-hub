import type { ScheduleOrigin } from './delivery-evidence.ts'

/** Metadata only. The original, permission-checked record is fetched on selection. */
export const workViews = ['all', 'attention', 'running', 'scheduled', 'history', 'approvals'] as const
export type WorkView = typeof workViews[number]
export type WorkGroup = Exclude<WorkView, 'all'>
export type WorkKind = 'request' | 'run' | 'task' | 'goal' | 'schedule' | 'decision'

export interface WorkEntry {
  kind: WorkKind
  id: string
  conversationId: string
  runId?: string
  messageId?: string
  title: string
  at: number
  state: string
  group: WorkGroup
  /** Execution and authorization have separate outcomes. */
  execution?: string
  /** Requested replacements, independently of approval and execution. */
  proposedEdits?: number
  nextAt?: number
}

export interface WorkPage {
  conversations: {id: string; title: string}[]
  items: WorkEntry[]
  next?: string
}

export interface WorkResult {
  runId: string
  schedule?: ScheduleOrigin
  title: string
  titleTruncated?: true
  updates?: { total: number; messages: { id: string; excerpt: string; entered: boolean }[] }
  messageId?: string
  startedAt: number
  state: string
  uncertain: boolean
  background?: number
  pendingWork?: boolean
  reply?: { id: string; text: string; truncated: boolean }
  /** An eligible turn has a retained record. The detail is rechecked on expansion. */
  hasSources?: true
  checklist?: { live: boolean; steps: { title: string; state: string }[] }
  tasks: { id: string; title: string; state: string }[]
  documents: { id: string; name: string; size: number }[]
  changes: { edits: number; files: number }
  workflows: { id: string; name: string; state: string }[]
  commits: { sha: string; kind: 'push' | 'project'; check?: 'passed' | 'failed' }[]
  commands?: CommandOutcome[]
}

/** The tool may have returned before the command exited. No command, output or working directory. */
export interface CommandOutcome {
  callId: string
  state: 'starting' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled'
  background?: true
  exitCode?: number
  calledAt: number
  endedAt?: number
}

export const commandRunning = (command: CommandOutcome) => command.state === 'starting' || command.state === 'running'

export const isFileReceipt = (id: string) => /^(direct-file|router-file|router-retained|pickup-file|worker-diff):/.test(id)

/** A worker handoff or a file card can follow the answer. Keep its evidence
 * without treating its label or internal text as the assistant's reply. */
export function isResultReply(m: {
  id: string; role: string; text: string; status?: string; speaker?: { kind: string }; ticketId?: string
  recipient?: unknown; handoff?: string; decision?: unknown; imageShare?: string; fileReview?: unknown
  planningOnly?: boolean; workerPatchReceipt?: boolean; opening?: unknown; commentary?: boolean
  fileChanges?: readonly unknown[]; deliveries?: readonly { name: string }[]
}) {
  const text = m.text.trim()
  return m.role === 'assistant' && m.status === 'complete' && !m.opening && !m.commentary && !m.recipient
    && !m.ticketId && !m.handoff && !m.decision && !m.imageShare && !m.fileReview && !m.planningOnly
    && !m.workerPatchReceipt && m.speaker?.kind !== 'worker' && !m.fileChanges?.length && !isFileReceipt(m.id)
    && !!text && text !== m.deliveries?.map(file => file.name).join(', ')
}

export interface WorkCheckRound {
  title?: string
  state: string
  at: number
  checks: { label: string; verdict: 'passed' | 'failed' | 'insufficient'; method: 'program' | 'agent' }[]
}
