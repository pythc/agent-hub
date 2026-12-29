import type { ConnectorActivity } from './chat-insight-contract.ts'
import type { ExecutionCall, ToolObservation } from './execution-activity.ts'

// Called only after the host has resolved the binding and its effective read policy.
// Ignore incidental connector use inside other tools, including code and delegation.
export function observeConnector(current: ToolObservation | undefined, source: ConnectorActivity['source'], readOnly: boolean): ConnectorActivity | undefined {
  if (!current || (current.name !== 'connector_tool_call' && !(current.name === 'direct_connector_read' && readOnly))) return
  const access = readOnly ? 'read' : 'may_write'
  const fact = current.connector ??= {source, access}
  if (fact.source === source && fact.access === access) return fact
}

// These are status constants authored by specific built-in adapters. Returned documents,
// arbitrary MCP content and unrelated tools with the same field never certify acceptance.
export function appReceipt(provider: string, tool: string, value: unknown): NonNullable<ConnectorActivity['receipt']> {
  if (!value || typeof value !== 'object') return 'returned'
  if (provider === 'slack' && tool === 'message_post' && 'ts' in value && typeof value.ts === 'string' && value.ts &&
      'channel' in value && typeof value.channel === 'string' && value.channel) return 'accepted'
  if ('status' in value) {
    if (tool === 'message_send') {
      if (provider === 'gmail' && value.status === 'submitted' && 'messageId' in value &&
          typeof value.messageId === 'string' && value.messageId) return 'submitted'
      if (provider === 'outlook' && value.status === 'accepted_for_delivery') return 'accepted'
      if ((provider === 'qq' || provider === 'wechat') && value.status === 'accepted') return 'accepted'
    }
    if (tool === 'reply' && ['feishu','wecom','dingtalk'].includes(provider) && value.status === 'accepted') return 'accepted'
    if (provider === 'outlook' && 'id' in value && typeof value.id === 'string' && value.id) {
      if (tool === 'event_respond' && value.status === 'accepted_for_processing') return 'processing'
      if (tool === 'event_create' && value.status === 'created' || tool === 'event_update' && value.status === 'updated' ||
          tool === 'event_delete' && value.status === 'deleted') return 'calendar'
    }
  }
  return 'returned'
}

// Whitelist on both write and read. No joins to an approval, request ID, or possibly
// inherited proof. A later failure (e.g. an expired grant) suppresses earlier success.
export function connectorActivity(call: ExecutionCall, raw?: ConnectorActivity): ConnectorActivity | undefined {
  if (!raw || call.kind !== 'tool' || (call.state !== 'completed' && call.state !== 'failed')) return
  const {source, access, receipt} = raw
  if (call.name !== 'connector_tool_call' && !(call.name === 'direct_connector_read' && access === 'read')) return
  if (access !== 'read' && access !== 'may_write') return
  if (source !== 'mcp' && source !== 'app' && !(source === 'plugin' && access === 'read')) return
  const fact: ConnectorActivity = {source, access}
  if (call.permission && call.permission !== 'uncertain') return fact
  if (access === 'may_write' && raw.authorized === true) fact.authorized = true
  if (call.state === 'completed' && !call.permission) {
    if (raw.reused === true) fact.reused = true
    if (receipt === 'returned' && (access === 'read' || fact.authorized)) fact.receipt = receipt
    if (source === 'app' && access === 'read' && receipt === 'live_view') fact.receipt = receipt
    if (source === 'app' && fact.authorized && (receipt === 'submitted' || receipt === 'accepted' || receipt === 'processing' || receipt === 'calendar'))
      fact.receipt = receipt
  } else if (receipt === 'uncertain' || (!call.permission && (receipt === 'withheld' || receipt === 'failed'))) {
    fact.receipt = receipt
    if (raw.reused === true) fact.reused = true
  }
  return fact
}
