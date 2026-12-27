import type { RunInsights } from '../../src/chat-insight-contract.ts'

/** A single owner-visible turn. Keep transcripts, command receipts and
 * per-model prompt samples out of the comparison response. */
export interface BranchOutcome {
  conversationId: string
  turn: BranchTurn | null
}

export interface BranchTurn {
  id: string
  state: string
  uncertain: boolean
  background?: number
  question: string
  questionTruncated?: true
  steered?: true
  answer?: string
  answerTruncated?: true
  deliveries: string[]
  files: string[]
  fileCount: number
  metrics: Pick<RunInsights, 'elapsedMs' | 'partial' | 'truncated'> & {
    models: string[]
    modelsIncomplete?: boolean
    tools: Pick<RunInsights['tools'], 'count' | 'failed' | 'mixed' | 'pending' | 'running' | 'denied' | 'cancelled' | 'unknown' | 'activeMs' | 'parallelMs'>
    usage: Pick<RunInsights['usage'], 'partial' | 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'totalTokens'>
    acceptance?: { passed: number; failed: number; other: number }
  }
}
