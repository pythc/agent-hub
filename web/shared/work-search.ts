import type { BackendIssue } from '../../src/backends/plugin-contract.ts'
import type { CallOutcome } from '../../src/chat-insight-contract.ts'

export type WorkSearchView = 'all' | 'files' | 'issues' | 'deliveries' | 'calls'

/** Visible labels and exact navigation handles. Reauthorize the original on open. */
export type WorkSearchHit = {
  conversationId: string
  conversation: string
  runId: string
  at: number
} & (
  | { kind: 'patch'; patchId: string; messageId: string; path: string; previousPath?: string }
  | { kind: 'upload'; attachmentId: string; messageId: string; name: string }
  | { kind: 'delivery'; deliveryId: string; messageId: string; name: string }
  | { kind: 'call'; callId: string; name: string; action?: string; subject?: string; outcome: CallOutcome }
  /** The host activity identifies a model attempt. Only the owning run has a detail page. */
  | { kind: 'model'; callId: string; name: string; outcome: 'failed' | 'interrupted'; issue?: BackendIssue }
  | { kind: 'run'; outcome: 'failed' | 'uncertain' }
)

export interface WorkSearchPage {
  items: WorkSearchHit[]
  next?: string
}
