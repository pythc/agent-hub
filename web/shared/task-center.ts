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
  messageId?: string
  startedAt: number
  state: string
  uncertain: boolean
  background?: number
  pendingWork?: boolean
  reply?: { id: string; text: string; truncated: boolean }
  checklist?: { live: boolean; steps: { title: string; state: string }[] }
  tasks: { id: string; title: string; state: string }[]
  documents: { id: string; name: string; size: number }[]
  changes: { edits: number; files: number }
  workflows: { id: string; name: string; state: string }[]
  commits: { sha: string; kind: 'push' | 'project'; check?: 'passed' | 'failed' }[]
}

export interface WorkCheckRound {
  title?: string
  state: string
  at: number
  checks: { label: string; verdict: 'passed' | 'failed' | 'insufficient'; method: 'program' | 'agent' }[]
}
