import { createHash } from 'node:crypto'
import { createTwoFilesPatch } from 'diff'
import type { DeliveryComparison, DeliveryEvidence, DeliveryInput, DeliveryVersion } from '../web/shared/delivery-evidence.ts'
import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import { deliveryChecks, reviewSource } from './chat-delivery-checks.ts'
import { deliveryCall, deliveryMessage, deliveryRun, taskSource, visibleDelivery, type DeliveryRow } from './chat-delivery-links.ts'
import { ChatError } from './chat-errors.ts'
import type { OpenedChatArtifact } from './chat-retained-artifacts.ts'
import type { Runtime } from './runtime.ts'

const missing = () => new ChatError('delivery_missing', 'Delivery unavailable.', 404)
const pageSize = 16
const digest = (file: DeliveryRow) => file.provenance?.sha256 ?? file.sha256
const recorded = (value?: string): value is string => !!value && /^[0-9a-f]{64}$/.test(value)
const samePath = (file: DeliveryRow, other: DeliveryRow) =>
  file.provenance?.pathKey && file.provenance.pathKey === other.provenance?.pathKey ||
  file.ticketId && file.ticketId === other.ticketId && file.originalPath && file.originalPath === other.originalPath

function version(file: DeliveryRow, message: ChatMessage, selected: DeliveryRow): DeliveryVersion {
  const sha256 = digest(file)
  return {
    id: file.id, size: file.size, createdAt: message.createdAt, speaker: message.speaker?.label,
    sha256: recorded(sha256) ? sha256 : undefined,
    relation: file.id === selected.id ? 'selected' : samePath(file, selected) ? 'path' : 'name',
  }
}

function retained(host: Runtime, file: DeliveryRow) {
  return !file.retained || !!(file.reference && file.runId && file.reference.sha256 === digest(file) &&
    host.chat.retained.canDescribe(file.runId, file.reference))
}

// Recompute the selected digest only for small blobs. The download ceiling is
// 512 MiB. A history click must not materialize that many bytes in the host.
function inspect(host: Runtime, file: DeliveryRow, selected: DeliveryVersion): DeliveryEvidence['version'] {
  const result = { ...selected, name: file.name, preview: file.preview ?? undefined }
  if (file.retained) return { ...result, integrity: 'retained' }
  const size = host.store.db.prepare('SELECT length(bytes) AS size FROM chat_delivery_bytes WHERE id=?').get(file.id)
  if (!size || size.size !== file.size) return { ...result, integrity: 'missing' }
  const row = host.store.db.prepare('SELECT bytes FROM chat_delivery_bytes WHERE id=? AND length(bytes)<=?')
    .get(file.id, 4 * 1024 * 1024)
  if (!row) return { ...result, integrity: 'recorded' }
  const sha256 = createHash('sha256').update(row.bytes as Uint8Array).digest('hex')
  if (selected.sha256 && sha256 !== selected.sha256) return { ...result, integrity: 'mismatch' }
  return { ...result, sha256, integrity: selected.sha256 ? 'checked' : 'computed' }
}

function history(host: Runtime, selected: DeliveryRow, before?: string) {
  let sequence = Number.MAX_SAFE_INTEGER, ordinal = 0
  if (before) {
    const cursor = visibleDelivery(host, selected.conversationId, before)
    const message = cursor && deliveryMessage(host, cursor)
    if (!cursor || !message || cursor.name !== selected.name || !retained(host, cursor)) throw missing()
    sequence = message.sequence
    ordinal = message.deliveries!.findIndex(file => file.id === before)
  }
  // The chat sequence is the publication order. Timestamps can tie. Distinct
  // files with the same display name remain discoverable but are not revisions.
  const rows = host.store.db.prepare(`SELECT m.id AS message, json_extract(file.value,'$.id') AS id
    FROM records m, json_each(m.body,'$.deliveries') file
    WHERE m.kind='chat-message' AND json_extract(m.body,'$.conversationId')=?
      AND json_extract(file.value,'$.name')=?
      AND (json_extract(m.body,'$.sequence'),file.key)<(?,?)
    ORDER BY json_extract(m.body,'$.sequence') DESC,file.key DESC`)
    .iterate(selected.conversationId, selected.name, sequence, ordinal)
  const history: DeliveryVersion[] = []
  for (const row of rows) {
    const file = visibleDelivery(host, selected.conversationId, String(row.id))
    const message = host.store.get<ChatMessage>('chat-message', String(row.message))
    if (!file || file.name !== selected.name || !message || message.role !== 'assistant' ||
        message.status === 'streaming' || message.runId !== file.runId ||
        host.memory.cleanup.blocked('chat-message', message.id, message) ||
        !deliveryRun(host, file.conversationId, file.runId) || !retained(host, file)) continue
    if (history.length === pageSize) return { history, before: history.at(-1)!.id }
    history.push(version(file, message, selected))
  }
  return {history}
}

function inputs(host: Runtime, file: DeliveryRow, run: Pick<ChatRun, 'id' | 'wordPreviews'>, fromWorker: boolean) {
  const result = new Map<string, DeliveryInput>()
  const upload = (id: string, kind: DeliveryInput['kind'], expected?: string) => {
    try {
      const source = host.chat.uploads.authorize(id, {chatTriggerId: run.id})
      if (source.conversationId !== file.conversationId || !recorded(source.sha256) || (expected && source.sha256 !== expected)) return
      result.set(id, {attachmentId: id, name: source.name, size: source.bytes, sha256: source.sha256, kind})
    } catch { /* A removed upload should not disable the rest of the receipt. */ }
  }
  const delivery = (id: string, kind: DeliveryInput['kind'], expected: string) => {
    if (file.id === id) return
    const source = visibleDelivery(host, file.conversationId, id)
    if (!source || !deliveryMessage(host, source) || !retained(host, source) ||
        !deliveryRun(host, file.conversationId, source.runId) || !recorded(expected) || digest(source) !== expected) return
    result.set(id, {deliveryId: id, name: source.name, size: source.size, sha256: expected, kind})
  }
  const request = host.store.get<ChatMessage>('chat-message', 'user:' + run.id)
  if (request?.conversationId === file.conversationId && request.role === 'user' && request.runId === run.id &&
      !host.memory.cleanup.blocked('chat-message', request.id, request)) {
    for (const input of request.attachments ?? []) upload(input.id, 'supplied', input.reference?.sha256 ?? undefined)
  }
  const doc = Object.values(run.wordPreviews ?? {}).find(preview => preview.deliveryId === file.id && preview.phase === 'applied')
  if (doc?.sourceDeliveryId) delivery(doc.sourceDeliveryId, 'document', doc.revision)
  else if (doc && !doc.sourceFilePath) upload(doc.attachmentId, 'document', doc.revision)
  if (file.reference) delivery(file.reference.id, 'retained', file.reference.sha256)
  // The assignment binding matters. A later assignment of this worker can have
  // completely different inputs, even when its output has the same name.
  const assignment = file.provenance?.assignmentId
  if (fromWorker && file.ticketId && assignment) {
    const rows = host.store.db.prepare(`SELECT body FROM records WHERE kind='asset'
      AND json_extract(body,'$.kind')='chat-artifact-input' AND json_extract(body,'$.ticketId')=?
      AND json_extract(body,'$.assignmentId')=? AND json_extract(body,'$.triggerId')=? LIMIT 128`)
      .all(file.ticketId, assignment, run.id)
    for (const row of rows) {
      const material: OpenedChatArtifact = JSON.parse(String(row.body))
      if (!recorded(material.sha256) || !host.chat.retained.canReadInput(material,{
        ticketId:file.ticketId,assignmentId:assignment,
      })) continue
      // A workspace input identifies an immutable copy for the worker. It does
      // not identify any published file, even if the path or digest matches.
      if (material.workspaceInput) {
        result.set(material.id,{name:material.name,size:material.bytes,sha256:material.sha256,kind:'worker'})
        continue
      }
      if (host.store.get('asset', material.artifactId)) upload(material.artifactId,'worker',material.sha256)
      else delivery(material.artifactId,'worker',material.sha256)
    }
  }
  return { inputs: [...result.values()], edited: !!doc }
}

function previousCheck(host: Runtime, chat: ChatConversation, selected: DeliveryRow, message: ChatMessage,
  source: NonNullable<ReturnType<typeof reviewSource>>) {
  // Check only the already authorized proposal, independent of the history
  // page. Name, time, a matching digest or a different turn cannot prove lineage.
  if (!selected.originalPath || selected.provenance?.assignmentId !== source.proposal.assignmentId) return
  for (const id of source.files) {
    const file = visibleDelivery(host, chat.id, id)
    if (!file || file.ticketId !== selected.ticketId || file.runId !== selected.runId ||
        file.provenance?.assignmentId !== selected.provenance.assignmentId ||
        file.provenance.pathKey !== selected.provenance.pathKey ||
        file.originalPath !== selected.originalPath || file.name !== selected.name || file.retained) continue
    const prior = deliveryMessage(host, file)
    if (!prior || prior.sequence >= message.sequence) continue
    const old = inspect(host, file, version(file, prior, file))
    if (deliveryChecks(host, chat, file, old, true, source).coverage.state === 'passed') return file.id
  }
}

function subject(host: Runtime, chat: ChatConversation, id: string) {
  const file = visibleDelivery(host,chat.id,id)
  const message = file && deliveryMessage(host,file)
  const run = file && deliveryRun(host,chat.id,file.runId)
  if (!file || !run || !message || !retained(host,file)) throw missing()
  return {file,message,run}
}

export function deliveryEvidence(host: Runtime, chat: ChatConversation, id: string, before?: string): DeliveryEvidence {
  const {file,message,run} = subject(host,chat,id)
  const assignment = file.provenance?.assignmentId
  const worker = !!file.ticketId && !!taskSource(host,chat.id,file.ticketId,run.id) &&
    (!assignment || host.store.tickets.get(file.ticketId)?.assignments.at(-1)?.id === assignment)
  const source = worker ? reviewSource(host,file) : undefined
  const review = source?.files.includes(id) ? source : undefined
  const taskId = review ? 'goal:' + review.goal.id : undefined
  const selected = inspect(host,file,version(file,message,file))
  const available = selected.integrity !== 'missing' && selected.integrity !== 'mismatch'
  const call = !file.ticketId || worker ? deliveryCall(host,file) : undefined
  const material = inputs(host,file,run,worker)
  const reviews = deliveryChecks(host,chat,file,selected,worker,review)
  if (source && !review && reviews.coverage.state === 'unchecked') {
    const previous = previousCheck(host,chat,file,message,source)
    if (previous) reviews.coverage = {state:'previous',deliveryId:previous}
  }
  if (available && message.fileReview?.state === 'approved' && message.fileReview.fileId === id)
    reviews.approvedAt = message.fileReview.resolvedAt
  const changes = host.store.db.prepare(`SELECT id,body FROM records WHERE kind='chat-message'
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
    AND json_array_length(body,'$.fileChanges')>0 LIMIT 1`).get(chat.id,run.id)
  return {
    version: selected,
    origin: {
      messageId: message.id, runId: run.id, ...(run.schedule && {schedule:run.schedule}), issuedAt: file.createdAt, ...(taskId && {taskId}),
      mode: file.retained ? 'retained' : material.edited ? 'document' : file.ticketId ? 'worker' : 'assistant',
      ...(call && {call: {id: call.id, name: call.name}}),
      ...(message.handoff === 'files' && {handoffTo: message.recipient?.label}),
      ...(changes && !host.memory.cleanup.blocked('chat-message',String(changes.id),JSON.parse(String(changes.body))) && {changes:true}),
    },
    reviews, inputs: material.inputs, ...history(host,file,before),
  }
}

// Do not consult current workspace paths. Only bounded, operator-visible copies
// can contribute bytes to a comparison, ordered by publication, not click order.
export function deliveryComparison(host: Runtime, chat: ChatConversation, id: string, other: string): DeliveryComparison {
  if (id === other) throw missing()
  const selected = subject(host,chat,id)
  const candidate = subject(host,chat,other)
  if (candidate.file.name !== selected.file.name) throw missing()
  const position = (item: typeof selected) => item.message.deliveries!.findIndex(f => f.id === item.file.id)
  const [older,newer] = selected.message.sequence < candidate.message.sequence ||
    (selected.message.sequence === candidate.message.sequence && position(selected) < position(candidate))
    ? [selected,candidate] : [candidate,selected]
  const from = version(older.file,older.message,selected.file)
  const to = version(newer.file,newer.message,selected.file)
  if (older.file.retained || newer.file.retained) return {from,to,kind:'retained'}
  const limit = 256 * 1024
  if (from.size > limit || to.size > limit) return {from,to,kind:'large'}
  const bytes = host.store.db.prepare('SELECT bytes FROM chat_delivery_bytes WHERE id=? AND length(bytes)=?')
  const read = (value: DeliveryVersion) => {
    const data = bytes.get(value.id,value.size)?.bytes as Uint8Array | undefined
    if (!data) return
    const sha256 = createHash('sha256').update(data).digest('hex')
    if (value.sha256 && value.sha256 !== sha256) return
    value.sha256 = sha256
    return data
  }
  const left = read(from), right = read(to)
  if (!left || !right) return {from,to,kind:'unavailable'}
  if (from.sha256 === to.sha256) return {from,to,kind:'same'}
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  let a: string, b: string
  try {
    if (left.includes(0) || right.includes(0)) return {from,to,kind:'binary'}
    a = decoder.decode(left)
    b = decoder.decode(right)
  } catch { return {from,to,kind:'binary'} }
  if (a.split('\n',40001).length > 40000 || b.split('\n',40001).length > 40000) return {from,to,kind:'large'}
  const patch = createTwoFilesPatch('a','b',a,b,undefined,undefined,{timeout:35,maxEditLength:2000,context:3})
  return patch ? {from,to,kind:'text',patch} : {from,to,kind:'large'}
}
