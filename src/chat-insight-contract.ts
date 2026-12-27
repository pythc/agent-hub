/** Browser-safe call metadata. Never add raw provider arguments, outputs or model call ids. */
export interface CallDetail {
  id: string
  runId: string
  kind: 'direct' | 'router' | 'worker' | 'subagent' | 'tool'
  name: string
  state: 'running' | 'completed' | 'failed' | 'interrupted'
  startedAt: number
  endedAt?: number
  parentId?: string
  agentId?: string
  workerId?: string
  backend?: string
  model?: string
  action?: string
  target?: string
  permission?: 'pending' | 'denied' | 'uncertain' | 'cancelled'
  fileIssue?: import('./workspace-file-issues.ts').WorkspaceFileIssue
  receipt?: {kind: 'files' | 'bytes' | 'matches'; count: number} | {kind: 'shell'; jobId: string}
  trace?: {kind: string; label?: string; sites?: string[]}
  reported?: true
  nativeBatch?: {completed: number; failed: number; skipped: number}
  shellCommand?: string
}

/** Monotonic milliseconds from the start of this activation. Omitted means unobserved. */
export interface CallTiming {
  arrivedAtMs?: number
  responseAtMs?: number
  queuedAtMs: number
  admittedAtMs?: number
  invokedAtMs?: number
  hostStartAtMs?: number
  returnedAtMs?: number
  receiptAtMs?: number
  handoffAtMs?: number
  nextInferenceAtMs?: number
}
export interface RemoteApproval {
  id: string
  state: 'pending' | 'approved' | 'denied' | 'closed'
  receipt?: 'accepted' | 'stopped' | 'unknown' | 'rejected'
}

/** Facts recorded by the host for this invocation, never a claim about current access. */
export interface ConnectorActivity {
  source: 'app' | 'mcp' | 'plugin'
  access: 'read' | 'may_write'
  authorized?: true
  reused?: true
  receipt?: 'returned' | 'failed' | 'uncertain' | 'withheld' | 'live_view' | 'submitted' | 'accepted' | 'processing' | 'calendar'
}

export interface CallRecord {
  call: CallDetail
  parent?: CallDetail
  command?: import('../web/shared/task-center.ts').CommandOutcome
  web?: { kind: 'search' | 'read'; sites: string[]; queryCount?: number }
  screenshot?: { id: string; site?: string }
  pageReceipts?: Pick<import('./backends/native-tool-batch.ts').NativeToolBatch['items'][number],
    'status' | 'startedAt' | 'endedAt' | 'httpStatus' | 'failure' | 'reused'>[]
  remoteApproval?: RemoteApproval
  timing?: CallTiming
  deliveries?: {id: string; name: string}[]
  commits?: {kind: 'push' | 'project'; sha: string}[]
  connector?: ConnectorActivity
}
export interface CallPage {
  calls: CallDetail[]
  before?: string
  after?: string
  unlinked?: true
  choices?: import('./chat-call-search.ts').CallChoices
}

// Filtering must classify the projected record exactly as the reader does.
export const callOutcomes = ['completed','failed','interrupted','running','denied','uncertain','pending','cancelled','partial'] as const
export type CallOutcome = typeof callOutcomes[number]
export function callOutcome(call: Pick<CallDetail, 'state' | 'permission' | 'nativeBatch'>): CallOutcome {
  if (call.permission) return call.permission
  if (call.state === 'interrupted') return call.state
  const batch = call.nativeBatch
  return batch?.completed && (batch.failed || batch.skipped) ? 'partial' : call.state
}
export const callNeedsAttention = (state: CallOutcome) => state !== 'completed' && state !== 'running'
export const callSubject = (call: CallDetail) => call.trace?.label || call.target || ''

export type ToolOutcome = 'mixed' | 'completed' | 'failed' | 'running' | 'pending' | 'denied' | 'cancelled' | 'unknown'
export type ToolPhase = 'response' | 'enqueue' | 'queue' | 'dispatch' | 'hostQueue' | 'execution' | 'receipt' | 'handoff' | 'nextInference'
export interface ToolMetric {
  measured?: number
  name: string
  count: number
  failed: number
  mixed?: number
  unknown?: number
  cancelled?: number
  denied?: number
  activeMs: number | null
}
export interface PromptSample {
  step: number
  input: number
  cached?: number
  /** Provider-side token count before inference, not a billing counter. */
  preflight?: true
}
export interface ModelMetrics {
  retries?: number
  activityId: string
  role: string
  model?: string
  agentId?: string
  workerId?: string
  totalTokens: number | null
  partial: boolean
  promptSteps: number
  samples: PromptSample[]
  compactions: number
}
/** One final review per goal. Other denotes an explicit insufficient-evidence verdict. */
export interface AcceptanceMetrics { passed: number; failed: number; other: number }
export interface RunInsights {
  runId: string
  acceptance?: AcceptanceMetrics
  elapsedMs: number | null
  truncated: boolean
  partial: boolean
  tools: Record<ToolOutcome, number> & {
    count: number
    measured: number
    partial: boolean
    spanMs: number | null
    activeMs: number | null
    parallelMs: number | null
    longest?: {callId: string; name: string; ms: number}
    phases: {phase: ToolPhase; count: number; longest: {callId: string; ms: number; name: string}}[]
    groups: ToolMetric[]
    groupsTruncated: boolean
  }
  usage: {
    inputTokens: number | null
    cachedInputTokens: number | null
    outputTokens: number | null
    totalTokens: number | null
    cachePercent: number | null
    partial: boolean
    steps: number
    models: ModelMetrics[]
    modelsTruncated: boolean
  }
}
