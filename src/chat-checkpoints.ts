import type { ChatConversation, ChatMessage } from './chat.ts'
import { measuredEnd } from './chat-calls.ts'
import { deliveryRun, publicDelivery, visibleDelivery } from './chat-delivery-links.ts'
import { ChatError } from './chat-errors.ts'
import type { CallDetail } from './chat-insight-contract.ts'
import { messageText } from './chat-interactions.ts'
import { isRuntimeRecoveryQuestion } from './business-decisions.ts'
import type { ExecutionCall } from './execution-activity.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'

import { internalChatTools } from './chat-visible-tools.ts'
import { isResultReply } from '../web/shared/task-center.ts'

export interface CheckpointRef {
  conversation: string
  point: string
  digest: string
}

export interface CheckpointFork {
  parent: string
  point: string
  operation: string
  history: CheckpointRef[]
  truncated?: true
}

export interface ChatCheckpoint {
  id: string
  at: number
  kind: 'user' | 'assistant' | 'tool' | 'edit' | 'delivery' | 'handoff'
  text: string
  label?: string
  files?: string[]
  /** Only present when displaying checkpoints in the originating conversation. */
  links?: Array<{kind:'patch' | 'delivery' | 'attachment'; id:string; name:string}>
  speaker?: string
  tool?: Pick<ExecutionCall, 'name' | 'action' | 'trace' | 'receipt' | 'state' | 'permission'>
  duration?: number
  /** Counts for the inspector only. Never include provider call IDs or item targets. */
  nativeBatch?: CallDetail['nativeBatch']
}

type ChatCall = ExecutionCall & { conversationId: string; runId: string }
// Older branch digests include the raw timestamp difference even for receipt-only
// calls and interrupted tools. Keep it until validation, then strip it for display.
type ProjectedCheckpoint = ChatCheckpoint & {unmeasured?: true}
type RecordRow = { serial: number; kind: string; id: string; body: string; at: number }
const pageSize = 60
const historySize = 100
const missing = () => new ChatError('checkpoint_unavailable', 'The selected checkpoint is unavailable.', 404)
const time = `coalesce(json_extract(body,'$.checkpointAt'), CASE kind WHEN 'chat-message' THEN
  json_extract(body,'$.createdAt') ELSE json_extract(body,'$.endedAt') END)`

// A message and a tool can finish in the same millisecond in the opposite order from their creation.
export const checkpointNow = () => performance.timeOrigin + performance.now()

const eligible = `((kind='chat-message' AND json_extract(body,'$.opening') IS NULL AND json_extract(body,'$.commentary') IS NULL
      AND coalesce(json_extract(body,'$.status'),'complete') != 'streaming')
    OR (kind='chat-call' AND json_extract(body,'$.kind')='tool' AND json_extract(body,'$.endedAt') IS NOT NULL))`

export function ensureCheckpointIndex(host: Runtime) {
  host.store.db.exec(`CREATE INDEX IF NOT EXISTS chat_checkpoint_page
    ON records(json_extract(body,'$.conversationId'),${time}) WHERE ${eligible}`)
}

export function transcriptText(id:string,text:string){
  if(!id.startsWith('delegated:')||!text.startsWith('{"objective":'))return text
  try{
    const {node,criteria}=JSON.parse(text)
    if(typeof node?.instruction==='string'&&Array.isArray(criteria)){
      return [node.title,node.instruction,...criteria.map((c:{description?:string})=>c.description)].filter(Boolean).join('\n\n')
    }
  }catch{/* A plain assignment can start with a JSON example. */}
  return text
}

function project(host: Runtime, conversation: string, row: RecordRow, displayLinks = false): ProjectedCheckpoint | undefined {
  if (row.kind === 'chat-call') {
    const call: ChatCall = JSON.parse(row.body)
    if (call.conversationId !== conversation || call.kind !== 'tool' || !call.endedAt ||
        internalChatTools.has(call.name) || host.memory.cleanup.blocked(row.kind, row.id, call)) return
    const {name, action, trace, receipt, state, permission} = call
    const measured = Number.isSafeInteger(call.startedAt) && call.startedAt >= 0 && measuredEnd(call) !== undefined
    const nativeBatch = call.webBatch?.items.reduce((counts, item) => {
      counts[item.status]++
      return counts
    }, {completed:0, failed:0, skipped:0})
    return {id: 't:' + row.id, at: row.at, kind: 'tool', text: trace?.label || name,
      ...(!measured && {unmeasured:true}),
      ...(nativeBatch && {nativeBatch}),
      tool: {name, action, trace, receipt, state, permission}, duration: Math.max(0, call.endedAt - call.startedAt)}
  }
  const message: ChatMessage = JSON.parse(row.body)
  if (message.conversationId !== conversation || message.opening || message.commentary ||
      message.status === 'streaming' || row.id.startsWith('card-preview:') || row.id.startsWith('worker:failure:') ||
      (row.id.startsWith('worker:') && isRuntimeRecoveryQuestion(message.text)) ||
      host.memory.cleanup.blocked(row.kind, row.id, message)) return
  const files = [...new Set([...(message.fileChanges ?? []).map(file => file.path),
    ...(message.deliveries ?? []).map(file => file.name), ...(message.attachments ?? []).map(file => file.name)])]
  const text = transcriptText(message.id, message.text).trim() || files.join(', ')
  if (!text) return
  const kind = message.fileChanges?.length ? 'edit' : message.deliveries?.length ? 'delivery' :
    message.handoff ? 'handoff' : message.role
  const links = displayLinks && files.length ? checkpointLinks(message) : []
  return {id: 'm:' + row.id, at: row.at, kind, text, files:files.length ? files : undefined,
    ...(links.length ? {links} : {}),
    speaker:message.speaker?.kind === 'worker' ? message.speaker.label : undefined}
}

function target(host: Runtime, conversation: string, key: string) {
  const kind = key.startsWith('t:') ? 'chat-call' : key.startsWith('m:') ? 'chat-message' : ''
  const row = host.store.db.prepare(`SELECT rowid AS serial,kind,id,body,${time} AS at
    FROM records WHERE kind=? AND id=?`).get(kind, key.slice(2)) as RecordRow | undefined
  const point = row && project(host, conversation, row)
  if (!point || !row) throw missing()
  return {point,row}
}

export function checkpointPage(host: Runtime, conversation: string, before?: string,
  {inclusive, limit = pageSize, displayLinks}: {inclusive?:boolean; limit?:number; displayLinks?:boolean} = {}) {
  const bound = before ? target(host, conversation, before).row : undefined
  let at = bound?.at ?? Number.MAX_SAFE_INTEGER, serial = bound?.serial ?? Number.MAX_SAFE_INTEGER
  // Both streams use the same records table. Its rowid breaks millisecond ties on old histories.
  const query = host.store.db.prepare(`SELECT rowid AS serial,kind,id,body,${time} AS at FROM records
    WHERE json_extract(body,'$.conversationId')=? AND ${eligible}
    AND ${time}<=? AND (${time},rowid)<(?,?) ORDER BY at DESC,serial DESC LIMIT ?`)
  if (inclusive && bound) serial++
  const points: ProjectedCheckpoint[] = []
  const batch = limit + 1
  while (points.length <= limit) {
    const rows = query.all(conversation, at, at, serial, batch) as RecordRow[]
    for (const row of rows) {
      const point = project(host, conversation, row, displayLinks)
      if (point) points.push(point)
    }
    if (rows.length < batch) break
    const last = rows[rows.length-1]!
    at = last.at; serial = last.serial
  }
  const hasMore = points.length > limit
  const records = points.slice(0, limit).reverse()
  return {records, before:hasMore ? records[0]?.id : undefined}
}

// Old streamed replies only recorded their first chunk time. When their model was still active
// at the boundary, its eventual reply cannot be safely inherited as an earlier fact.
function settledAtBoundary(host: Runtime, conversation: string, records: ChatCheckpoint[], selected: ChatCheckpoint) {
  const replies = records.filter(p => p.id !== selected.id && p.id.startsWith('m:reply:')).map(p => p.id.slice(2))
  if (!replies.length) return records
  const rows = host.store.db.prepare(`SELECT m.id FROM json_each(?) AS ids
    JOIN records m ON m.kind='chat-message' AND m.id=ids.value
    WHERE json_extract(m.body,'$.checkpointAt') IS NULL AND EXISTS (
      SELECT 1 FROM records c WHERE c.kind='chat-call' AND json_extract(c.body,'$.conversationId')=?
      AND json_extract(c.body,'$.runId')=json_extract(m.body,'$.runId')
      AND json_extract(c.body,'$.kind') IN ('direct','router')
      AND json_extract(c.body,'$.startedAt')<=json_extract(m.body,'$.createdAt')
      AND coalesce(json_extract(c.body,'$.endedAt'),?)>=?)`).all(JSON.stringify(replies),conversation,selected.at,selected.at)
  const uncertain = new Set(rows.map(row => 'm:' + row.id))
  return records.filter(p => !uncertain.has(p.id))
}

// Display metadata is outside the durable identity of the record.
function checkpointDigest({nativeBatch, unmeasured, ...record}: ProjectedCheckpoint) {
  return stableDigest(record)
}

export function checkpointForkHistory(host: Runtime, source: ChatConversation, key: string) {
  const page = checkpointPage(host, source.id, key, {inclusive:true, limit:historySize})
  const selected = page.records.at(-1)
  if (!selected || selected.id !== key) throw missing()
  const records = settledAtBoundary(host, source.id, page.records, selected)
  const previous = source.fork?.history ?? []
  const retained = records.length === historySize ? [] : previous.slice(records.length - historySize)
  if (retained.length) resolveRefs(host, source.owner, retained)
  const history = [...retained, ...records.map(p => ({
    conversation:source.id, point:p.id, digest:checkpointDigest(p),
  }))]
  const truncated = page.before || source.fork?.truncated || retained.length < previous.length
  return {history, ...(truncated ? {truncated:true as const} : {}), selected}
}

// Only references are retained. Re-check source ownership, visibility and record content on read.
export function inheritedCheckpoints(host: Runtime, c: ChatConversation) {
  return resolveRefs(host, c.owner, c.fork?.history ?? [])
}

// A sidebar line can outlive a stream or a failed turn. Keep user requests and
// actionable cards, but never let a draft or internal handoff replace the answer.
export function canPreviewMessage(message: ChatMessage) {
  if ((message.status && message.status !== 'complete') || message.recipient ||
      message.speaker?.kind === 'worker' || message.handoff) return false
  return message.role === 'user' || !!message.fileReview || !!message.decision ||
    isResultReply(message.status ? message : {...message, status:'complete'})
}

export function inheritedCheckpointPreview(host: Runtime, c: ChatConversation) {
  const history = c.fork?.history ?? []
  try {
    for (let i = history.length - 1; i >= 0; i--) {
      const ref = history[i]!
      if (!ref.point.startsWith('m:')) continue
      const point = resolveRefs(host, c.owner, [ref])[0]
      const message = host.store.get<ChatMessage>('chat-message', ref.point.slice(2))
      if (point && message && canPreviewMessage(message)) return point.text
    }
    return ''
  } catch (error) {
    if (error instanceof ChatError && error.code === 'checkpoint_unavailable') return ''
    throw error
  }
}

// Approving a Router draft publishes one file on the original message. A branch
// created before that decision saw only an assistant message with the file name.
// Reconstruct that one earlier projection only for the exact published review.
function beforeFileApproval(host: Runtime, row: RecordRow, point: ChatCheckpoint): ChatCheckpoint | undefined {
  if (point.kind !== 'delivery' || !row.id.startsWith('router-file:')) return
  const message: ChatMessage = JSON.parse(row.body)
  const {fileReview, deliveries} = message
  if (message.id !== row.id || message.role !== 'assistant' || message.status !== 'complete' ||
      message.handoff || message.attachments?.length || message.fileChanges?.length ||
      fileReview?.state !== 'approved' || !Number.isSafeInteger(fileReview.resolvedAt) || deliveries?.length !== 1) return
  const file = deliveries[0]!
  if (file.id !== fileReview.fileId || file.runId !== message.runId || file.ticketId || file.name !== message.text ||
      !deliveryRun(host, message.conversationId, message.runId)) return
  const saved = visibleDelivery(host, message.conversationId, file.id)
  if (!saved || stableDigest(publicDelivery(saved)) !== stableDigest({...file, published:true})) return
  return {...point, kind:'assistant', files:undefined}
}

function resolveRefs(host: Runtime, owner: string, refs: CheckpointRef[]) {
  const sources = new Map<string, ChatConversation>()
  return refs.map(ref => {
    let source = sources.get(ref.conversation)
    if (!source) {
      source = host.store.get<ChatConversation>('chat-conversation', ref.conversation)
      if (!source || source.owner !== owner || host.memory.cleanup.blocked('chat-conversation',source.id,source)) throw missing()
      sources.set(source.id, source)
    }
    const {point, row} = target(host, source.id, ref.point)
    if (checkpointDigest(point) === ref.digest) return point
    const earlier = beforeFileApproval(host, row, point)
    if (!earlier || checkpointDigest(earlier) !== ref.digest) throw missing()
    return earlier
  })
}

// Display formatting is intentionally outside the fingerprint. A UI copy edit cannot invalidate a branch.
export function displayCheckpoint({unmeasured, ...point}: ProjectedCheckpoint): ChatCheckpoint {
  if (unmeasured) delete point.duration
  const text = point.text.length > 6000 ? point.text.slice(0, 5999) + '…' : point.text
  const label = point.kind === 'assistant' ? messageText(text.slice(0, 300)).slice(0, 180) : undefined
  return {...point, text, label}
}

// Keep file destinations out of durable fork digests and inherited model context.
function checkpointLinks(message: ChatMessage) {
  const conversation = message.conversationId
  return [
    ...(message.fileChanges ?? []).flatMap(file => file.id ? [{kind:'patch' as const, id:file.id, name:file.path}] : []),
    ...(message.deliveries ?? []).filter(file => file.conversationId === conversation)
      .map(file => ({kind:'delivery' as const, id:file.id, name:file.name})),
    // Shared output images can appear both as deliveries and attachments. Never
    // trust a message-provided URL or mistake a delivery for an uploaded file.
    ...(message.attachments ?? []).filter(file => file.url === '/api/chat/conversations/'+conversation+'/attachments/'+file.id)
      .map(file => ({kind:'attachment' as const, id:file.id, name:file.name})),
  ]
}

export function checkpointModelContext(points: ChatCheckpoint[]) {
  let remaining = 32_000
  const records = []
  for (const p of points.toReversed()) {
    if (remaining <= 0) break
    const text = p.text.slice(0, Math.min(remaining, 6000))
    const record = {kind:p.kind, text, files:p.files?.slice(0,32), tool:p.tool}
    remaining -= JSON.stringify(record).length
    records.push(record)
  }
  return records.reverse()
}
