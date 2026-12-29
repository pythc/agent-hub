import type { ChatMessage, ChatRun } from './chat.ts'
import type { ScheduleOrigin } from '../web/shared/delivery-evidence.ts'
import type { ChatDelivery } from './chat-deliveries.ts'
import type { RetainedChatFile } from './chat-retained-artifacts.ts'
import { internalChatTools } from './chat-visible-tools.ts'
import type { ExecutionCall } from './execution-activity.ts'
import { chatDownloadMaxBytes } from './execution-limits.ts'
import type { Runtime } from './runtime.ts'
import type { Run } from './store.ts'

/** Internal receipt fields stay out of transcripts, model inputs and tool results. */
export type DeliveryRow = ChatDelivery & {
  published: boolean
  reference?: RetainedChatFile
  originalPath?: string
  provenance?: {
    sha256: string
    callId?: string
    assignmentId?: string
    pathKey?: string
  }
}

export function publicDelivery({ provenance, reference, originalPath, ...file }: DeliveryRow) {
  return file
}

type ToolCall = ExecutionCall & { conversationId: string; runId: string }
export function visibleCall(host: Runtime, conversationId: string, runId: string, id: string) {
  const call = host.store.get<ToolCall>('chat-call', id)
  if (call?.id === id && call.kind === 'tool' && call.conversationId === conversationId && call.runId === runId &&
      !internalChatTools.has(call.name) && !host.memory.cleanup.blocked('chat-call', id, call)) return call
}

export function deliveryProvenance(host: Runtime, item: ChatDelivery, sha256: string, pathKey?: string) {
  const active = host.activity.currentToolId()
  const call = active && item.runId ? visibleCall(host, item.conversationId, item.runId, active) : undefined
  const assignmentId = item.ticketId ? host.store.get<Run>('run', item.ticketId)?.assignmentId : undefined
  // One provider call ID may be reused on retry. Capture the host invocation UUID at
  // publication, and never infer a link from a tool name, argument, receipt text or time.
  // A retained file can be sent on behalf of a worker. The delivery record
  // belongs to the chat, so the worker grant is verified on each read.
  const linked = call && call.state === 'running' && (call.ticketId === item.ticketId || item.retained)
  return { sha256, pathKey, assignmentId, callId: linked ? call.id : undefined }
}

/** A delivery can outlive a worker's grant. Re-check access before disclosing the
 * task's inputs, verification and project receipts, independently of card access. */
export function taskSource(host: Runtime, conversationId: string, ticketId: string, runId?: string) {
  try {
    return host.scopes.readOnly(() => host.memory.readOnly(() => {
      const ticket = host.store.tickets.get(ticketId)
      const run = host.store.get<Run>('run', ticketId)
      if (!ticket || host.memory.cleanup.blocked('ticket',ticketId,ticket) ||
          (run && host.memory.cleanup.blocked('run',ticketId,run))) return
      // Use the original publication gate, including delegated Chat turns,
      // task result grants and memory scope validation.
      const origin = host.chat.deliverySource(ticketId)
      if (origin?.conversationId !== conversationId || (runId && origin.runId !== runId)) return
      return origin
    }))
  } catch { return }
}

export function deliveryCall(host: Runtime, file: DeliveryRow) {
  const id = file.provenance?.callId
  if (!id || !file.runId) return
  const call = visibleCall(host, file.conversationId, file.runId, id)
  if (!call || (call.ticketId !== file.ticketId && !file.retained)) return
  if (call.ticketId && !taskSource(host, file.conversationId, call.ticketId, file.runId)) return
  return call
}

type DeliveryRun = Pick<ChatRun, 'id' | 'wordPreviews'> & { schedule?: ScheduleOrigin }

export function deliveryRun(host: Runtime, conversationId: string, runId?: string): DeliveryRun | undefined {
  if (!runId) return
  if (runId.startsWith('scheduled:')) {
    const source = host.chat.scheduleOccurrence(conversationId, runId)
    // Never inherit the creating turn's uploads, previews, tasks or tool calls.
    return source && { id: runId, schedule: source.schedule }
  }
  const run = host.store.get<ChatRun>('chat-run', runId)
  if (run?.id === runId && run.conversationId === conversationId && !host.memory.cleanup.blocked('chat-run', runId, run)) return run
}

export function visibleDelivery(host: Runtime, conversationId: string, id: string) {
  const file = host.store.get<DeliveryRow>('chat-delivery', id)
  if (file?.id === id && file.published && file.mime && file.conversationId === conversationId &&
      Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= chatDownloadMaxBytes &&
      !host.memory.cleanup.blocked('chat-delivery', id, file)) return file
}

/** An Office edit may have saved private intermediate versions. Only expose files
 * that were actually published as cards to this conversation. */
export function deliveryMessage(host: Runtime, file: DeliveryRow) {
  if (!file.runId) return
  const row = host.store.db.prepare(`SELECT body FROM records WHERE kind='chat-message'
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
    AND EXISTS (SELECT 1 FROM json_each(body,'$.deliveries') AS f WHERE json_extract(f.value,'$.id')=?)
    LIMIT 1`).get(file.conversationId, file.runId, file.id)
  if (!row) return
  const message: ChatMessage = JSON.parse(String(row.body))
  if (message.role === 'assistant' && message.status !== 'streaming' &&
      !host.memory.cleanup.blocked('chat-message', message.id, message)) return message
}

/** Caller has already checked the operator's access to this conversation and call. */
export function deliveriesForCall(host: Runtime, conversationId: string, runId: string, callId: string) {
  if (!deliveryRun(host, conversationId, runId) || !visibleCall(host, conversationId, runId, callId)) return []
  const rows = host.store.db.prepare(`SELECT id FROM records WHERE kind='chat-delivery'
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
    AND json_extract(body,'$.provenance.callId')=? AND json_extract(body,'$.published')=1
    ORDER BY rowid LIMIT 128`).all(conversationId, runId, callId)
  return rows.flatMap(row => {
    const file = visibleDelivery(host, conversationId, String(row.id))
    if (!file || !deliveryCall(host, file) || !deliveryMessage(host, file)) return []
    if (file.retained && (!file.reference || !host.scopes.readOnly(() => host.memory.readOnly(() =>
      host.chat.retained.canDescribe(runId,file.reference!))))) return []
    return [{ id: file.id, name: file.name }]
  })
}
