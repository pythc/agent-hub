import type { BackendIssue } from '../../src/backends/plugin-contract.ts'
import type { CallOutcome } from '../../src/chat-insight-contract.ts'
import type { CommandOutcome } from './task-center.ts'

export type WorkSearchView = 'all' | 'files' | 'issues' | 'deliveries' | 'calls'
export type WorkSearchCommand = Pick<CommandOutcome,'state' | 'background' | 'exitCode'>

/** Visible labels and exact navigation handles. Reauthorize the original on open. */
export type WorkSearchHit = {
  conversationId: string
  conversation: string
  runId: string
  at: number
} & (
  | { kind: 'patch'; patchId: string; messageId: string; path: string; previousPath?: string; added?: number; removed?: number }
  | { kind: 'upload'; attachmentId: string; messageId: string; name: string; size?: number }
  | { kind: 'delivery'; deliveryId: string; messageId: string; name: string; size?: number }
  /** A command may exit after its call returned. Never rewrite the invocation's outcome. */
  | { kind: 'call'; callId: string; name: string; action?: string; subject?: string; outcome: CallOutcome
      command?: WorkSearchCommand; fileIssue?: import('../../src/workspace-file-issues.ts').WorkspaceFileIssue }
  /** The host activity identifies a model attempt. Only the owning run has a detail page. */
  | { kind: 'model'; callId: string; name: string; outcome: 'failed' | 'interrupted'; issue?: BackendIssue }
  | { kind: 'run'; outcome: 'failed' | 'uncertain' }
)

export interface WorkSearchPage {
  items: WorkSearchHit[]
  next?: string
}

/** Last issue observed on a failed or interrupted model attempt. */
export const workSearchIssues: Record<BackendIssue['code'], { zh: string; en: string }> = {
  auth_required: { zh: '需要登录', en: 'Authentication required' },
  provider_rejected: { zh: '服务商拒绝请求', en: 'Provider rejected the request' },
  quota_exhausted: { zh: '额度已用尽', en: 'Quota exhausted' },
  rate_limited: { zh: '请求频率受限', en: 'Rate limit reached' },
  transient: { zh: '暂时性故障', en: 'Temporary error' },
  cancelled: { zh: '已取消', en: 'Cancelled' },
  invalid_output: { zh: '输出无效', en: 'Invalid output' },
  unsupported: { zh: '不支持此操作', en: 'Unsupported operation' },
  process_failed: { zh: '进程失败', en: 'Process failed' },
  outcome_unknown: { zh: '结果未知', en: 'Unknown outcome' },
  configuration_invalid: { zh: '配置无效', en: 'Invalid configuration' },
  context_budget_exceeded: { zh: '上下文超出预算', en: 'Context budget exceeded' },
  read_loop: { zh: '重复读取', en: 'Repeated reads' },
}
