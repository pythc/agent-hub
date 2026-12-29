import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appendNewer, canSendRemoteText, finishRemoteDraft, matchesOperation, matchesPeerChat, peerChatName, peerMarker, peerProblem, peerScopes,
  peerState, prependOlder, reconcileDraft, remoteControls, restoreRemoteDraft, type PeerDevice, type PeerReceipt, type PeerRunState,
  type PeerTranscript, type StationDrafts,
} from '../src/live/station.ts'
import { deviceReceipts, needsCheck, sameReceipt, validOperationId } from '../src/live/station-receipts.ts'
import { peerMessageLabel, quoteSpeaker } from '../src/live/peer-label.ts'
import { actOnPeer, readPeers } from '../src/live/useStation.ts'

const origin = 'https://operator.example:4463'
const endpoint = origin + '/api/settings/roppo-peers'
const peer: PeerDevice = {
  id: 'b', name: 'Office', port: 4100, controller: 'Laptop', route: { localPort: 4150 }, state: 'active',
  scopes: { send: true, stop: true, history: false, agent: true, workspace: true }, agent: false,
  fingerprint: 'ABCD12345678A123', expiresAt: 2000, connectBy: 1000, count: 2,
}
const conversation = { id: 'a', title: 'Review', agentName: 'Assistant', updatedAt: 1, executionMode: 'direct' as const }
const chat: PeerTranscript = { conversation, pending: 0, approval: 'ask', messages: [] }
const receipt: PeerReceipt = {
  id: peer.id, conversation: conversation.id, operationId: 'attempt', action: 'send', state: 'unknown', at: 1, agent: false,
}
const active = { id: 'current', createdAt: 1, state: 'running' as const }
afterEach(() => vi.unstubAllGlobals())

describe('Remote Roppo controls', () => {
  it('localizes verified roles without translating a display name or echoing an unavailable speaker', () => {
    const t = (value: string) => 'translated:' + value
    expect(quoteSpeaker({ speaker: '你' }, t)).toBe('你')
    expect(quoteSpeaker({ origin: 'self', speaker: '' }, t)).toBe('translated:你')
    expect(quoteSpeaker({ origin: 'remote', speaker: '你' }, t)).toBe('translated:来自远端')
    expect(quoteSpeaker({ origin: 'unavailable', speaker: 'private' }, t)).toBe('translated:原消息已不可用')
  })

  it('extracts a localizable sender only when the host marked the user message', () => {
    const text = '[Remote operator · Office [1]]\nOne\nTwo'
    expect(peerMessageLabel(text)).toBeUndefined()
    expect(peerMessageLabel(text, false)).toBeUndefined()
    expect(peerMessageLabel(text, true)).toEqual({ type: 'operator', name: 'Office [1]', body: 'One\nTwo' })
    expect(peerMessageLabel('[Remote Roppo · 测试设备]\n你好', true)).toEqual({ type: 'agent', name: '测试设备', body: '你好' })
    expect(peerMessageLabel('[Remote Roppo · \u202einvalid]\ntext', true)).toBeUndefined()
    expect(peerMessageLabel('preface\n' + text, true)).toBeUndefined()
  })

  it('ends an unused invitation at connectBy and an approved session only at expiresAt', () => {
    expect(peerState({ ...peer, state: 'invited', conversations: ['a'] }, 999)).toBe('invited')
    expect(peerState({ ...peer, state: 'pending', conversations: ['a'] }, 1000)).toBe('expired')
    expect(peerState({ ...peer, state: 'pending' }, 1000)).toBe('pending')
    expect(peerState({ ...peer, state: 'pending' }, 2000)).toBe('expired')
    expect(peerState(peer, 1000)).toBe('active')
    expect(peerState(peer, 2000)).toBe('expired')
    expect(peerState({ ...peer, state: 'revoked' }, 2100)).toBe('revoked')
    expect(peerState({ ...peer, state: 'denied' }, 2100)).toBe('denied')
  })

  it('requires an active grant and permits a new Direct turn only while idle under local review', () => {
    expect(remoteControls(peer, chat, 1500)).toEqual({ reason: undefined, canStop: false })
    for (const state of ['completed', 'failed', 'cancelled'] as PeerRunState[]) {
      const result = remoteControls(peer, { ...chat, run: { ...active, state } }, 1500)
      expect(result).toEqual({ reason: undefined, canStop: false })
    }
    for (const state of ['queued', 'running', 'blocked', 'waiting', 'paused', 'cancel_requested'] as PeerRunState[]) {
      const result = remoteControls(peer, { ...chat, run: { ...active, state } }, 1500)
      expect(result.reason).toBeTruthy()
      expect(result.canStop).toBe(state !== 'cancel_requested')
    }
    for (const state of ['pending', 'revoked', 'denied', 'expired', 'unavailable'] as const) {
      const inactive = { ...peer, state }
      expect(remoteControls(inactive, chat, 500).reason).toBeTruthy()
      expect(remoteControls(inactive, { ...chat, run: active }, 500).canStop).toBe(false)
    }
    expect(remoteControls(peer, chat, 2000).reason).toBeTruthy()
    expect(remoteControls(peer, { ...chat, run: active }, 2000).canStop).toBe(false)
    for (const restricted of [
      { ...chat, conversation: { ...conversation, executionMode: 'team' as const } },
      { ...chat, approval: 'full' as const }, { ...chat, pending: 1 },
    ]) {
      expect(remoteControls(peer, restricted, 1500).reason).toBeTruthy()
      expect(remoteControls(peer, { ...restricted, run: active }, 1500).canStop).toBe(true)
    }
    const readOnly = { ...peer, scopes: { send: false, stop: false, history: false, agent: false } }
    expect(remoteControls(readOnly, chat, 1500).reason).toBeTruthy()
    expect(remoteControls(readOnly, { ...chat, run: active }, 1500).canStop).toBe(false)
  })

  it('summarizes effective scope and validates text without silently truncating a paste', () => {
    expect(peerScopes({ send: false, stop: false, history: true, agent: false })).toEqual(['只读', '含历史消息'])
    expect(peerScopes(peer.scopes, peer.agent)).toEqual(['仅新消息', '发消息', '文件访问', '停止任务'])
    expect(peerScopes({ ...peer.scopes, agent: false }, true)).not.toContain('允许助理访问')
    expect(peerMarker(peer.fingerprint)).toBe('78A123')
    expect(peerChatName(conversation)).toBe('Assistant · Review')
    expect(matchesPeerChat(conversation, 'reVIEW')).toBe(true)
    expect(matchesPeerChat({ ...conversation, id: 'c67d4' }, ' C67 ')).toBe(true)
    expect(matchesPeerChat(conversation, 'missing')).toBe(false)
    expect(peerChatName({ ...conversation, agentName: 'Review' })).toBe('Review')
    expect(canSendRemoteText('  \n ')).toBe(false)
    expect(canSendRemoteText('x'.repeat(12000))).toBe(true)
    expect(canSendRemoteText('x'.repeat(12001))).toBe(false)
    expect(peerProblem('private response')).not.toContain('private')
    expect(peerProblem('__proto__')).toBe(peerProblem('unrecognized'))
  })
})


describe('Remote Roppo requests and recovery', () => {
  it('sends private inputs only in same-origin POST bodies, never in URLs, without a transparent retry', async () => {
    const send = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}))
    vi.stubGlobal('fetch', send)
    vi.stubGlobal('location', new URL('/chat#conversation/private', origin))
    const controller = new AbortController()
    await readPeers(controller.signal)
    await actOnPeer({ action: 'preview', invitation: 'sensitive' }, controller.signal)
    send.mockRejectedValueOnce(new Error('lost'))
    await expect(actOnPeer({ action: 'send', id: peer.id, operationId: 'attempt', conversation: 'a', text: 'secret' },
      controller.signal)).rejects.toThrow('lost')
    expect(send).toHaveBeenCalledTimes(3)
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe(endpoint)
      expect(init).toMatchObject({ credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
        mode: init.method === 'POST' ? 'cors' : 'same-origin', redirect: 'error' })
    }
    expect(send.mock.calls[0]![1].body).toBeUndefined()
    expect(send.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ action: 'preview', invitation: 'sensitive' }) })
    controller.abort()
    expect(send.mock.calls[2]![1].signal?.aborted).toBe(true)
  })

  it('keeps uncertain reservations separate by device, chat and actor across tab switches', () => {
    const entries = [{ ...receipt, id: 'other' }, { ...receipt, conversation: 'other' }, { ...receipt, agent: true }]
    expect(restoreRemoteDraft(undefined, entries, peer.id, conversation.id)).toEqual({ text: '' })
    const initial = { text: 'keep my next draft' }
    const restored = restoreRemoteDraft(initial, [...entries, receipt], peer.id, conversation.id)
    expect(restored).toEqual({ ...initial, pending: { operationId: 'attempt', action: 'send' } })
    expect(restoreRemoteDraft(restored, [], peer.id, conversation.id)).toBe(restored)
    expect(restoreRemoteDraft({ ...initial, checked: receipt.operationId }, [receipt], peer.id, conversation.id).pending).toBeUndefined()
  })

  it('matches authoritative acknowledgments to the exact original operation', () => {
    const match = (r: PeerReceipt) => matchesOperation(r, peer.id, conversation.id, receipt)
    const accepted = { ...receipt, state: 'accepted' as const, runId: 'remote' }
    expect(match(receipt)).toBe(false)
    expect(match(accepted)).toBe(true)
    expect(match({ ...accepted, runId: undefined })).toBe(false)
    expect(match({ ...accepted, issue: 'peer_offline' })).toBe(false)
    expect(match({ ...accepted, state: 'rejected' })).toBe(false)
    expect(match({ ...receipt, state: 'rejected' })).toBe(false)
    expect(match({ ...receipt, state: 'rejected', issue: 'peer_receipt_unknown' })).toBe(false)
    expect(match({ ...receipt, state: 'rejected', issue: 'peer_busy' })).toBe(true)
    expect(match({ ...receipt, state: 'rejected', issue: 'peer_not_sent' })).toBe(true)
    expect(match({ ...accepted, state: 'stopped' })).toBe(false)
    expect(match({ ...accepted, action: 'stop' })).toBe(false)
    expect(match({ ...accepted, agent: true })).toBe(false)
    for (const field of ['id', 'conversation', 'operationId']) expect(match({ ...accepted, [field]: 'other' })).toBe(false)
  })

  it('refreshes streaming text, keeps anchored history and discards stale pages and gaps', () => {
    const page = (sequences: number[], before?: number): PeerTranscript => ({
      ...chat, before, messages: sequences.map(sequence => ({
        sequence, role: 'assistant', at: sequence, text: String(sequence), runId: 'r', status: 'complete',
      })),
    })
    const sequences = (view: PeerTranscript) => view.messages.map(row => row.sequence)
    const first = page([3, 4], 3)
    const anchored = prependOlder(first, page([1, 2, 3]), 3)
    expect(anchored.before).toBeUndefined()
    expect(sequences(anchored)).toEqual([1, 2, 3, 4])
    expect(prependOlder(anchored, page([1, 2]), 3)).toBe(anchored)
    const next = page([4, 5], 4)
    next.messages[0]!.text = 'final'
    const merged = appendNewer(anchored, next)
    expect(sequences(merged)).toEqual([1, 2, 3, 4, 5])
    expect(merged.messages[3]!.text).toBe('final')
    expect(merged.before).toBeUndefined()
    expect(sequences(appendNewer(merged, page([8, 9], 8)))).toEqual([8, 9])
    const different = { ...page([1, 2]), conversation: { ...conversation, id: 'other' } }
    expect(prependOlder(first, different, 3)).toBe(first)
    expect(appendNewer(first, different)).toBe(different)
    expect(appendNewer(first, chat)).toBe(chat)
  })
})

describe('Remote operation history', () => {
  const operationId = '17558828-101f-476a-924f-c62feefd7882'
  const accepted: PeerReceipt = { ...receipt, operationId, state: 'accepted', runId: 'r' }
  const own = { action: 'send' as const, operationId, ownText: true, at: 2 }

  it('respects authoritative admission hints even when the latest turn already completed', () => {
    const completed = { ...chat, run: { ...active, state: 'completed' as const } }
    expect(remoteControls(peer, completed, 1500).reason).toBeUndefined()
    for (const issue of ['peer_busy', 'peer_input_pending', 'peer_scope', 'peer_approval_required'] as const) {
      expect(remoteControls(peer, { ...completed, canSend: false, sendIssue: issue }, 1500).reason).toBe(peerProblem(issue))
    }
    expect(remoteControls(peer, { ...completed, canSend: false }, 1500).reason).toBeTruthy()
    expect(remoteControls(peer, { ...chat, canSend: true, approval: 'full' }, 1500).reason).toBeTruthy()
    expect(remoteControls(peer, { ...chat, canSend: true, pending: 1 }, 1500).reason).toBeTruthy()
    expect(remoteControls(peer, { ...chat, canSend: false, sendIssue: 'peer_busy', run: active }, 1500).canStop).toBe(true)
    expect(remoteControls({ ...peer, state: 'revoked' }, { ...chat, canSend: true }, 1500).reason).toBeTruthy()
  })

  it('checks every outstanding manual operation in turn and keeps other actors and devices separate', () => {
    const second = { ...receipt, operationId: 'second', action: 'stop' as const, runId: 'run2', at: 3 }
    const assistant = { ...receipt, operationId: 'assistant', agent: true, at: 2 }
    const otherDevice = Array.from({ length: 50 }, (_, i) => ({ ...accepted, id: 'other', operationId: String(i) }))
    const records = deviceReceipts([...otherDevice, receipt, second, assistant], peer.id)
    expect(records.map(row => row.operationId)).toEqual(['second', 'assistant', 'attempt'])
    const draft = restoreRemoteDraft({ text: 'next' }, records, peer.id, conversation.id)
    expect(draft.pending?.operationId).toBe('second')
    expect(draft.pending?.runId).toBe('run2')
    expect(matchesOperation({ ...second, state: 'stopped', runId: 'other' }, peer.id, conversation.id, draft.pending!)).toBe(false)
    const next = restoreRemoteDraft(finishRemoteDraft(draft, draft.pending!, false), records, peer.id, conversation.id)
    expect(next.pending?.operationId).toBe('attempt')
    const done = finishRemoteDraft(next, next.pending!, true)
    expect(restoreRemoteDraft(done, records, peer.id, conversation.id)).toEqual(done)
    expect(done.text).toBe('next')
    expect(records.every(row => needsCheck(row))).toBe(true)
  })

  it('keeps the reserved ID without copying message text and only releases its matching manual draft', () => {
    const drafts: StationDrafts = new Map([[peer.id, new Map([[conversation.id, { text: 'private', pending: own }]])]])
    const rows = deviceReceipts([], peer.id, drafts)
    expect(rows).toMatchObject([{ operationId, state: 'unknown', agent: false }])
    expect(JSON.stringify(rows)).not.toContain('private')
    expect(deviceReceipts([], 'another', drafts)).toEqual([])
    expect(needsCheck(accepted, drafts)).toBe(true)
    for (const wrong of [{ ...accepted, agent: true }, { ...accepted, id: 'other' },
      { ...accepted, conversation: 'other' }, { ...accepted, operationId: 'other' }, ...rows]) {
      reconcileDraft(drafts, wrong)
      expect(drafts.get(peer.id)?.get(conversation.id)?.text).toBe('private')
      expect(drafts.get(peer.id)?.get(conversation.id)?.pending).toEqual(own)
    }
    reconcileDraft(drafts, accepted)
    expect(needsCheck(accepted, drafts)).toBe(false)
    expect(drafts.get(peer.id)?.get(conversation.id)?.text).toBe('')
    expect(deviceReceipts([], peer.id, drafts)).toEqual([])
  })

  it('checks exact sent actor, grant, action and stop run before accepting any older result', () => {
    expect(validOperationId(operationId)).toBe(true)
    for (const id of ['', 'attempt', 'a'.repeat(36), operationId.replace('-476a-', '-f76a-'), operationId + 'x', 'https://example.org/' + operationId]) {
      expect(validOperationId(id)).toBe(false)
    }
    const expected: PeerReceipt = { ...accepted, action: 'stop', agent: true, state: 'unknown' }
    const stopped: PeerReceipt = { ...expected, state: 'stopped' }
    expect(sameReceipt(stopped, peer.id, operationId)).toBe(true)
    expect(sameReceipt(stopped, peer.id, operationId, expected)).toBe(true)
    expect(sameReceipt(expected, peer.id, operationId, stopped)).toBe(false)
    for (const changes of [{ agent: false }, { id: 'other' }, { operationId: 'other' }, { conversation: 'other' },
      { action: 'send' as const }, { runId: 'other' }, { state: 'accepted' as const }, { at: Infinity }]) {
      expect(sameReceipt({ ...stopped, ...changes }, peer.id, operationId, expected)).toBe(false)
    }
  })

  it('sends exactly one receipt request without an operator command, run, message, or identity override', async () => {
    const send = vi.fn(async (_path: string, _init: RequestInit) => Response.json({ ...accepted, agent: true }))
    vi.stubGlobal('fetch', send)
    vi.stubGlobal('location', new URL('/chat', origin))
    const request = { action: 'receipt' as const, id: peer.id, operationId }
    const result = await actOnPeer(request, new AbortController().signal)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]?.[0]).toBe(endpoint)
    expect(send.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify(request), cache: 'no-store' })
    expect(result.agent).toBe(true)
  })
})
