import type { ToolResult } from '../chat-permissions.ts'
import { webIndex } from '../direct-web-results.ts'

export type WebHistoryMode = 'auto' | 'focused' | 'full'
export type EvidenceEffect = { webEvidence?: 'search' | 'read'; result?: ToolResult }

/** Only replace completed web observations, in wire order. A parallel tool
 * batch must be shown to the model at least once before any of it is indexed. */
export function webHistory(
  history: { messages: any[]; turns: { wireStart?: number }[]; effects: Record<string, EvidenceEffect> },
  mode?: WebHistoryMode,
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
    if (m.type === 'function_call_output') add(m.call_id, i)
    else if (m.role === 'tool') add(m.tool_call_id, i)
    else if (m.role === 'user' && Array.isArray(m.content)) {
      for (const part of m.content) if (part.type === 'tool_result') add(part.tool_use_id, i)
    } else if (m.role === 'assistant' || m.type === 'function_call') lastRequest = i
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
  // A stable four-result boundary amortizes prefix invalidation. Never move
  // the boundary on every new message or trade a long prefix for tiny savings.
  for (; cursor + 6 <= items.length && items[cursor + 3]!.position < lastRequest; cursor += 4) {
    const changes: [string, string][] = []
    let saved = 0
    for (const { result, kind, id } of items.slice(cursor, cursor + 4)) {
      const index = webIndex(result, kind, id)
      if (!index) continue
      saved += Buffer.byteLength(result.contentItems[0]!.text!) - Buffer.byteLength(index)
      changes.push([id, index])
    }
    if (saved >= 12 * 1024) for (const [id, index] of changes) reduced.set(id, index)
  }
  return reduced
}
