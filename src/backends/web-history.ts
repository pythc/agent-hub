import type { ToolResult } from '../chat-permissions.ts'
import { protocolBytes } from '../context-budget.ts'
import { webIndex } from '../direct-web-results.ts'

export type WebHistoryMode = 'auto' | 'focused' | 'full'
export type EvidenceEffect = {
  call?: {id:string; name:string; arguments:string}
  prefixCached?: boolean
  webEvidence?: 'search' | 'read'
  webPrefixCached?: boolean
  result?: ToolResult
}

/** OpenAI Chat and the Gemini adapter use different keys for a tool message. */
export function toolMessageId(message: { tool_call_id?: string; callId?: string }) {
  return message.tool_call_id ?? message.callId
}

export function resultIds(message: any): string[] {
  if (message.type === 'function_call_output') return [message.call_id]
  if (message.role === 'tool') {
    const id = toolMessageId(message)
    return id ? [id] : []
  }
  if (message.role === 'user' && Array.isArray(message.content))
    return message.content.filter((part: any) => part.type === 'tool_result').map((part: any) => part.tool_use_id)
  return []
}

/** Only replace completed web observations, in wire order. A parallel tool
 * batch must be shown to the model at least once before any of it is indexed. */
export function webHistory(
  history: { messages: any[]; turns: { wireStart?: number; responseStarts?: number[] }[]; effects: Record<string, EvidenceEffect> },
  mode?: WebHistoryMode,
  budgetBytes = Infinity,
) {
  const reduced = new Map<string, string>()
  if (!mode || mode === 'full') return reduced
  const items: { id: string; position: number; result: ToolResult; kind: 'search' | 'read' }[] = []
  let lastRequest = -1
  const add = (id: string, position: number) => {
    const effect = history.effects[id]
    if (effect?.webEvidence && effect.result) {
      items.push({ id, position, result: effect.result, kind: effect.webEvidence })
    }
  }
  for (const [i, m] of history.messages.entries()) {
    for (const id of resultIds(m)) add(id, i)
    if (m.role === 'assistant' || m.type === 'function_call') lastRequest = i
  }
  const start = mode === 'focused' ? (history.turns.at(-1)?.wireStart ?? 0) : 0
  let cursor = 0
  // An explicit focused resume indexes prior web data only. Keep messages,
  // reports, Todo, prior recall pages and pinned evidence in the working set.
  while (cursor < items.length && items[cursor]!.position < start) {
    const { result, kind, id } = items[cursor++]!
    const index = webIndex(result, kind, id)
    if (index) reduced.set(id, index)
  }
  // Use the cache reading captured at the original boundary. A later cache
  // miss must never bring indexed text back into the prefix. Coalesce at most
  // two groups on a warm prefix, keeping the newest parallel batch intact.
  let deferred: { position: number; changes: [string, string][] } | undefined
  for (; cursor + 6 <= items.length && items[cursor + 3]!.position < lastRequest; cursor += 4) {
    const changes: [string, string][] = []
    let saved = 0
    for (const { result, kind, id } of items.slice(cursor, cursor + 4)) {
      const index = webIndex(result, kind, id)
      if (!index) continue
      saved += Buffer.byteLength(result.contentItems[0]!.text!) - Buffer.byteLength(index)
      changes.push([id, index])
    }
    const boundary = items[cursor + 5]!
    const warm = history.effects[boundary.id]?.webPrefixCached
    const worthwhile = saved >= 12 * 1024
    if (deferred) {
      for (const [id, index] of deferred.changes) reduced.set(id, index)
      deferred = undefined
    } else if (warm && worthwhile) {
      deferred = { position: boundary.position, changes }
      continue
    }
    if (worthwhile) for (const [id, index] of changes) reduced.set(id, index)
  }
  // Bound the wait even if the next calls use unrelated tools. Only the last
  // pending group can expire, so later rounds never unpick a committed pair.
  if (deferred) {
    const turn = history.turns.at(-1)
    const recent = turn?.responseStarts?.at(-4) ?? turn?.wireStart ?? 0
    if (deferred.position < recent || (Number.isFinite(budgetBytes) && protocolBytes(history.messages) > budgetBytes)) {
      for (const [id, index] of deferred.changes) reduced.set(id, index)
    }
  }
  return reduced
}
