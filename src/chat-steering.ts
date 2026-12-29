import type { ChatMessage, ChatRun } from './chat.ts'
import type { Runtime } from './runtime.ts'
import { visibleRun } from './chat-calls.ts'

export type TurnOrigin = Pick<ChatRun,'executionMode' | 'remotePeer' | 'roppoDelivery' | 'goalWake' | 'resumeAssistantId'>
export function localDirectInput(run: TurnOrigin | undefined) {
  return run?.executionMode === 'direct' && !run.remotePeer && !run.roppoDelivery && !run.goalWake && !run.resumeAssistantId
}

// A model step can enter history before the send promise resolves. In that
// case stamp the original insert. Otherwise update only the admitted message,
// without producing another user message or changing its checkpoint.
export function operatorReceipt(host: Runtime, run: ChatRun, id: string, turn: string, text: string, authorize: () => void) {
  let entered = false, sequence: number | undefined
  return {
    entered: () => entered,
    commit: (written: number | undefined) => { sequence = written },
    onHistory() {
      if (entered) return
      entered = true
      if (sequence === undefined || host.shuttingDown) return
      const { store, chat, memory } = host
      try {
        store.atomic(() => {
          authorize()
          const current = visibleRun(host, run.conversationId, run.id)
          const message = store.get<ChatMessage>('chat-message', id)
          if (!current || !localDirectInput(current) ||
              current.cancelRequested || current.cancelled || !message || message.role !== 'user' ||
              message.id !== id || message.sequence !== sequence || message.conversationId !== run.conversationId ||
              message.runId !== run.id || message.remotePeer || message.recipient ||
              message.text !== text || message.steeringTurnId !== turn || message.steeringState === 'entered' ||
              memory.cleanup.blocked('chat-message', id, message)) return
          store.put('chat-message', id, { ...message, steeringState: 'entered' })
          chat.changed(run.conversationId)
        })
      } catch {
        // A missing conversation or a failed optional receipt must never
        // reject the underlying model step. Keep the weaker admission proof.
      }
    },
  }
}
