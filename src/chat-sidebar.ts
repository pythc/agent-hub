import { inheritedCheckpointPreview, transcriptText } from './chat-checkpoints.ts'
import type { ChatConversation, ChatMessage } from './chat.ts'
import type { Runtime } from './runtime.ts'
import { isRuntimeRecoveryQuestion } from './business-decisions.ts'

export function sidebarPreviewText(text: string) {
  const chars = Array.from(text.replace(/\s+/gu, ' ').trim().slice(0, 360))
  return chars.length > 180 ? chars.slice(0, 179).join('') + '…' : chars.join('')
}

export function workspaceSidebarPreviews(host: Runtime, conversations: readonly ChatConversation[]) {
  // The transcript index gives direct access to the most recent entries of each
  // visible conversation, without loading its messages or calling the model.
  const latest = host.store.db.prepare(`SELECT id,body FROM records
    WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=?
      AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*'
      AND json_extract(body,'$.opening') IS NULL AND json_extract(body,'$.commentary') IS NULL
      AND json_extract(body,'$.workerPatchReceipt') IS NULL
      AND (length(trim(json_extract(body,'$.text')))>0 OR
        json_array_length(body,'$.attachments')>0 OR json_array_length(body,'$.deliveries')>0)
    ORDER BY json_extract(body,'$.sequence') DESC`)
  return conversations.map(conversation => {
    let preview = ''
    for (const row of latest.iterate(conversation.id)) {
      const id = String(row.id)
      const message: ChatMessage = JSON.parse(String(row.body))
      if (host.memory.cleanup.blocked('chat-message', id, message) ||
          (id.startsWith('worker:') && isRuntimeRecoveryQuestion(message.text))) continue
      preview = sidebarPreviewText(transcriptText(id,message.text)) ||
        sidebarPreviewText([...new Set([...(message.attachments ?? []), ...(message.deliveries ?? [])].map(file => file.name))].join(', '))
      if (preview) break
    }
    return { id: conversation.id, sequence: conversation.sequence, updatedAt: conversation.updatedAt,
      preview: preview || sidebarPreviewText(inheritedCheckpointPreview(host, conversation)) }
  })
}
