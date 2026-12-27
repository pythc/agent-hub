import { randomUUID } from 'node:crypto'
import { ChatError } from '../chat-errors.ts'
import type { ChatConversation, ChatMessage, ChatRun } from '../chat.ts'
import type { Runtime } from '../runtime.ts'
import { stableDigest } from '../sources.ts'
import {
  peerConversation, peerTranscript, PeerError, requirePeer,
  type PeerGrant, type PeerTranscript, type PeerWrite,
} from './contract.ts'

export interface Selection { id: string; revision: string; floor: number }
export interface SharedSessions {
  owner: string
  grant: PeerGrant
  selection: Selection[]
}

function unavailable(): never { throw new PeerError('peer_conversation_unavailable') }

/** Bind to the selected resource and local principal, never a title or a newly
 * created chat that happens to use the same project. */
function resolve(host: Runtime, owner: string, id: string) {
  try { host.chat.assertVisibleConversation(id, owner) } catch { unavailable() }
  const c = host.store.get<ChatConversation>('chat-conversation', id)
  if (!c || c.owner !== owner || c.archived || c.deletedAt !== undefined || c.roppoDelivery) unavailable()
  const source = host.sources.get(c.sourceId)?.config
  if (!source?.enabled || source.kind !== 'local' || !source.capabilities.events || !source.allowedActors.includes(c.actor))
    unavailable()
  const summary = peerConversation.parse({
    id, title: c.title.slice(0, 256), agentName: c.roppoProfile?.name.slice(0, 100),
    executionMode: c.executionMode ?? 'team', updatedAt: c.updatedAt,
  })
  const revision = stableDigest([
    c.id, c.createdAt, c.owner, c.actor, c.sourceId, c.project, c.discussion, c.executionMode,
    c.directWorkspaceOrigin, source.cwd, source.sandbox, source.workspace,
  ])
  return { summary, revision, conversation: c }
}

function available<T>(read: () => T) {
  try { return [read()] } catch { return [] }
}
export function shareable(host: Runtime, owner: string) {
  return host.chat.list(owner).flatMap(c => available(() => resolve(host, owner, c.id).summary))
}
export function selected(host: Runtime, owner: string, ids: string[], history: boolean) {
  return ids.map(id => {
    const { revision, conversation } = resolve(host, owner, id)
    return { id, revision, floor: history ? 0 : conversation.sequence }
  })
}
export function session(host: Runtime, grant: SharedSessions, id: string) {
  const selected = grant.selection.find(value => value.id === id)
  requirePeer(selected, 'peer_scope')
  const result = resolve(host, grant.owner, selected.id)
  requirePeer(result.revision === selected.revision && result.conversation.sequence >= selected.floor,
    'peer_conversation_unavailable')
  return { ...result, floor: selected.floor }
}
export function shared(host: Runtime, link: SharedSessions) {
  return link.selection.flatMap(s => available(() => session(host, link, s.id).summary))
}

/** Whitelist only ordinary chat text. Do not forward tool events, approvals, cards,
 * uploads, private exchanges or reply metadata. A reply from a turn that began
 * before confirmation stays hidden as well, even if it streams in later. */
function visibleText(host: Runtime, id: string, m: ChatMessage, floor: number) {
  if (!m.text.trim() || m.sequence <= floor || m.commentary || m.opening || m.decision || m.fileReview ||
      m.recipient || m.handoff || m.speaker?.kind === 'worker' || m.ticketId || m.planningOnly ||
      m.conversationId !== id || m.role === 'user' && m.id !== 'user:' + m.runId ||
      m.role === 'assistant' && !m.id.startsWith('reply:')) return false
  const original = host.store.get<ChatMessage>('chat-message', 'user:' + m.runId)
  return original && original.conversationId === id && original.role === 'user' && original.sequence > floor &&
    !host.memory.cleanup.blocked('chat-message', original.id, original)
}

export function transcript(host: Runtime, link: SharedSessions, id: string, before?: number): PeerTranscript {
  const { summary, floor } = session(host, link, id)
  const view = host.chat.view(id, link.owner, before, undefined, undefined, undefined, undefined, true)
  const messages: PeerTranscript['messages'] = []
  let bytes = 0
  let cursor: number | undefined
  for (const m of view.messages.slice().reverse()) {
    if (!visibleText(host, id, m, floor)) continue
    const text = m.text.slice(0, 12_000)
    bytes += Buffer.byteLength(JSON.stringify(text))
    if (messages.length >= 24 || bytes > 192 * 1024) {
      cursor = messages[0]?.sequence
      break
    }
    messages.unshift({
      sequence: m.sequence, runId: m.runId, role: m.role, at: m.createdAt, text,
      ...(m.role === 'user' && m.remotePeer && { remotePeer: true as const }),
      status: m.status ?? 'complete', ...(text.length < m.text.length && { truncated: true }),
    })
  }
  if (!cursor && view.hasMore && view.messages[0] && view.messages[0].sequence > floor + 1)
    cursor = view.messages[0].sequence
  const { run } = view
  const status = {
    conversation: summary, run: run && { id: run.id, state: run.state, createdAt: run.createdAt } || undefined,
    pending: view.pendingCards.length + view.harnessCards.length + (view.systemPermissions?.length ?? 0),
    approval: host.chat.directApprovalMode(link.owner),
  }
  const sendIssue = sendBlocker(host, link, status)
  return peerTranscript.parse({ ...status, canSend: !sendIssue, sendIssue, messages, before: cursor })
}

const finished = (run: PeerTranscript['run']) => !run || ['completed', 'failed', 'cancelled'].includes(run.state)

function sendBlocker(
  host: Runtime, link: SharedSessions,
  { conversation, run, approval, pending }: Pick<PeerTranscript, 'conversation' | 'run' | 'approval' | 'pending'>,
): PeerTranscript['sendIssue'] {
  if (!link.grant.scopes.send || conversation.executionMode !== 'direct') return 'peer_scope'
  if (approval !== 'ask') return 'peer_approval_required'
  if (pending) return 'peer_input_pending'
  if (host.schedulingPaused || !finished(run)) return 'peer_busy'
  // A queued local message or background turn can be older than the latest reply.
  const busy = host.store.db.prepare(
    "SELECT 1 FROM jobs j JOIN records r ON r.kind='chat-run' AND r.id=json_extract(j.payload,'$.triggerId') " +
    "WHERE j.kind='direct' AND j.state IN ('pending','running','background') AND json_extract(r.body,'$.conversationId')=?",
  ).get(conversation.id)
  if (busy) return 'peer_busy'
}

export function validateWrite(host: Runtime, link: SharedSessions, command: PeerWrite) {
  requirePeer(link.grant.scopes[command.action], 'peer_scope')
  // Recompute on the host inside the admission transaction, even after a recent view.
  const { run, canSend, sendIssue } = transcript(host, link, command.conversation)
  if (command.action === 'stop') {
    requirePeer(!finished(run) && run?.id === command.runId && run.state !== 'cancel_requested', 'peer_run_changed')
    return
  }
  requirePeer(canSend, sendIssue ?? 'peer_scope')
}

export function submit(host: Runtime, link: SharedSessions, command: Extract<PeerWrite, { action: 'send' }>, agent: boolean) {
  const label = (agent ? 'Remote Roppo' : 'Remote operator') + ' · ' + link.grant.controller
  try {
    const { runId } = host.chat.send(command.conversation, link.owner, {
      clientMessageId: randomUUID(), text: '[' + label + ']\n' + command.text, remotePeer: { id: link.grant.id, agent },
    })
    return runId
  } catch (error) {
    if (error instanceof ChatError) throw new PeerError('peer_send_failed')
    throw error
  }
}

export function controllerRun(host: Runtime, owner: string, runId: string) {
  const run = host.store.get<ChatRun>('chat-run', runId)
  requirePeer(run?.executionMode === 'direct' && run.localUi && !run.remotePeer && !run.roppoDelivery &&
    !run.goalWake && !run.cancelRequested && !run.cancelled, 'peer_scope')
  resolve(host, owner, run.conversationId)
  requirePeer(host.store.db.prepare("SELECT 1 FROM jobs WHERE id=? AND kind='direct' AND state='running'").get('direct:' + runId),
    'peer_run_changed')
}
