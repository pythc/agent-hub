import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import { visibleRun, type StoredCall } from './chat-calls.ts'
import { ChatError } from './chat-errors.ts'
import { shareable } from './roppo-learning.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import type { RunSources } from '../web/shared/run-sources.ts'
import { isResultReply } from '../web/shared/task-center.ts'

// Reuse only the local user's explicit selection. A team member may have loaded
// a different skill with the same name. Never read a file or return instructions.
function selectedSkill(host: Runtime, run: ChatRun, message: ChatMessage): RunSources['skill'] {
  const skill = run.skill
  if (!skill?.id || typeof skill.name !== 'string' || !skill.name.trim() || !shareable(skill.name) ||
      message.skill?.id !== skill.id || message.skill.name !== skill.name) return
  const id = 'preparation:' + stableDigest([run.id, undefined, 'chat_skill_load', skill.id])
  const call = host.store.get<StoredCall>('chat-call', id)
  const loaded = !!call && call.id === id && call.runId === run.id && call.triggerId === run.triggerId &&
    call.conversationId === run.conversationId && !call.agentId && call.kind === 'tool' &&
    call.name === 'chat_skill_load' && call.target === skill.name && call.state === 'completed' &&
    !host.memory.cleanup.blocked('chat-call', id, call)
  return { name: skill.name, loaded }
}

function read(host: Runtime, bot: ChatConversation, run: ChatRun, replyId: string, detail: boolean) {
  if (bot.executionMode !== 'direct' || bot.archived || bot.roppoDelivery || run.executionMode !== 'direct' ||
      run.conversationId !== bot.id || run.triggerId !== run.id || run.cancelled || run.cancelRequested ||
      run.feedback || run.remotePeer || run.roppoDelivery || run.goalWake || run.planApproval || run.resumeAssistantId ||
      replyId !== 'reply:direct:' + run.id + (run.directReplyIndex ? ':reply:' + run.directReplyIndex : '')) return
  const {store, memory} = host
  const inputId = 'user:' + run.id
  const input = store.get<ChatMessage>('chat-message', inputId)
  const reply = store.get<ChatMessage>('chat-message', replyId)
  if (!input || input.id !== inputId || input.runId !== run.id || input.conversationId !== bot.id ||
      input.role !== 'user' || input.remotePeer || input.recipient || memory.cleanup.blocked('chat-message', inputId, input) ||
      !reply || reply.id !== replyId || reply.runId !== run.id || reply.conversationId !== bot.id ||
      !isResultReply(reply) || memory.cleanup.blocked('chat-message', replyId, reply) ||
      !store.db.prepare("SELECT 1 FROM jobs WHERE id=? AND kind='direct' AND state='done'").get('direct:' + run.id)) return
  return host.scopes.readOnly(() => memory.readOnly(() => {
    const library = host.chat.roppos.memory
    const skill = selectedSkill(host, run, input)
    const memories = library.recalledSources(bot, run.id).filter(item => {
      const source = visibleRun(host, bot.id, item.messageId.slice(5))
      return source && source.triggerId === source.id && !source.remotePeer && !source.roppoDelivery
    })
    if (!detail && !skill && !memories.length && !library.experience.hasRecordedSources(bot, run.id, replyId)) return
    return {runId: run.id, replyId, skill, memories,
      experience: detail ? library.experience.recordedSources(bot, run.id, replyId) : []}
  }))
}

// The result view gets a disclosure hint only. Do not scan the experience
// library, copy private summaries into the task list or reconcile on a read.
export function hasRunSources(host: Runtime, bot: ChatConversation, run: ChatRun, replyId: string) {
  if (!run.skill && !host.store.db.prepare(
    "SELECT 1 FROM records WHERE id=? AND kind IN ('roppo-recall','roppo-episode') LIMIT 1").get(run.id)) return false
  try { return !!read(host, bot, run, replyId, false) }
  catch { return false } // Unavailable provenance must not block the existing result.
}

export function runSources(host: Runtime, conversationId: string, owner: string, id: string, replyId: string): RunSources {
  const bot = host.chat.roppo(owner, conversationId)
  const run = bot.id === conversationId && visibleRun(host, conversationId, id)
  const data = run && read(host, bot, run, replyId, true)
  if (!data) throw new ChatError('run_missing', 'Turn unavailable.', 404)
  return data
}
