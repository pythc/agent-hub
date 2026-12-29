import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  archiveRows, offlineProblem, receiptKey, sameReceipt, validReceiptPage, type ReceiptScope,
} from '../src/live/station-receipts.ts'
import { reconcileDraft, type PeerReceipt, type StationDrafts } from '../src/live/station.ts'
import { actOnPeer } from '../src/live/useStation.ts'

const id = '4ce815f9-6579-4448-ba61-6199f14d9548'
const other = '504d0b63-d13b-44d1-8751-8a4ac18cbcbc'
const conversation = 'dc724a15-b8f2-4838-b8ae-184ff7a278e9'
const operationId = 'dbc7cfbd-598b-4037-8546-747d15c05cd6'
const pending: PeerReceipt = { id, operationId, conversation, agent: true, state: 'unknown', action: 'send', at: 10 }
const verified: PeerReceipt = { ...pending, state: 'accepted', runId: 'r' }
const sent = { direction: 'sent' } as const
const received = { direction: 'received' } as const

describe('Local receipt verification', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps unknown sends in view beyond the 30 most recent operations while scoping search and direction', () => {
    const page = Array.from({ length: 30 }, () => ({ ...verified, operationId: crypto.randomUUID() }))
    const sameIdOtherPair = { ...pending, id: other }
    const old = [sameIdOtherPair, pending]
    expect(archiveRows(sent, old, page, [])).toEqual([...old, ...page])
    expect(archiveRows(received, old, [], [])).toEqual([])
    expect(archiveRows({ ...sent, id }, old, [], [])).toEqual([pending])
    expect(archiveRows({ ...sent, operationId }, old, [], [])).toEqual([])
    expect(archiveRows({ ...sent, operationId }, old, [verified, sameIdOtherPair], [])).toHaveLength(2)
    expect(receiptKey(pending)).not.toBe(receiptKey(sameIdOtherPair))
    expect(archiveRows({ ...sent, id, operationId }, old, [verified, sameIdOtherPair], [])).toEqual([verified])
  })

  it('replaces only a matching unknown receipt with an authoritative terminal result', () => {
    expect(archiveRows(sent, [pending], [pending], [verified])).toEqual([verified])
    expect(archiveRows(sent, [], [verified, pending], [])).toEqual([verified])
    expect(archiveRows(sent, [pending], [pending], [{ ...verified, agent: false }])).toEqual([pending])
    expect(archiveRows(sent, [], [], [verified])).toEqual([verified])
    expect(sameReceipt({ ...verified, state: 'stopped' }, id, operationId, pending)).toBe(false)
    expect(sameReceipt({ ...verified, conversation: other }, id, operationId, pending)).toBe(false)
    expect(sameReceipt({ ...verified, id: other }, id, operationId, pending)).toBe(false)
    expect(sameReceipt({ ...verified, agent: false }, id, operationId, pending)).toBe(false)
    expect(sameReceipt({ ...verified, operationId: other }, id, operationId, pending)).toBe(false)
  })

  it('rejects mismatched history replies and non-progressing cursors instead of rendering foreign records', () => {
    const row = { ...pending, id: other }
    const filter: ReceiptScope = { ...sent, id, operationId }
    const page = { receipts: [pending], next: 25 }
    expect(validReceiptPage(page, filter, 30)).toBe(true)
    expect(validReceiptPage({ receipts: [] }, filter)).toBe(true)
    expect(validReceiptPage({ receipts: [row] }, filter)).toBe(false)
    expect(validReceiptPage({ receipts: [{ ...pending, operationId: other }] }, filter)).toBe(false)
    expect(validReceiptPage({ receipts: [{ ...pending, operationId: 'invalid' }] }, received)).toBe(false)
    expect(validReceiptPage({ receipts: Array(31).fill(pending) }, filter)).toBe(false)
    expect(validReceiptPage({ receipts: [], next: 2 }, sent)).toBe(false)
    for (const next of [0, -1, 25, 50, 2.5, NaN]) expect(validReceiptPage({ ...page, next }, filter, 25)).toBe(false)
  })

  it('an assistant result cannot clear a manual reservation and a rejection preserves unsent text', () => {
    const draft = { text: 'private', pending: { operationId, action: 'send' as const, ownText: true } }
    const drafts: StationDrafts = new Map([[id, new Map([[conversation, draft]])]])
    reconcileDraft(drafts, verified)
    expect(drafts.get(id)?.get(conversation)).toBe(draft)
    reconcileDraft(drafts, { ...verified, agent: false, state: 'rejected' })
    expect(drafts.get(id)?.get(conversation)).toBe(draft)
    reconcileDraft(drafts, { ...pending, agent: false, state: 'rejected', issue: 'peer_busy' })
    expect(drafts.get(id)?.get(conversation)?.text).toBe('private')
    expect(drafts.get(id)?.get(conversation)?.pending).toBeUndefined()
    drafts.get(id)?.set(conversation, draft)
    reconcileDraft(drafts, { ...verified, agent: false })
    expect(drafts.get(id)?.get(conversation)?.text).toBe('')
  })

  it('uses only a local POST per operator gesture with no permission, network, or replay parameters', async () => {
    const fetch = vi.fn(async (_path: string, _init: RequestInit) => Response.json({}))
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('location', new URL('http://[::1]:4012/chat#conversation/example'))
    const signal = new AbortController().signal
    const history = { action: 'receipt_history', ...sent, before: 7 } as const
    const create = { action: 'export_receipt', id, operationId } as const
    const check = { action: 'import_receipt', id, operationId, proof: 'opaque-test-data' } as const
    for (const command of [history, create, check]) await actOnPeer(command, signal)
    expect(fetch).toHaveBeenCalledTimes(3)
    for (const [path, init] of fetch.mock.calls) {
      expect(path).toBe('http://[::1]:4012/api/settings/roppo-peers')
      expect(init).toMatchObject({ credentials: 'same-origin', mode: 'cors', method: 'POST',
        cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })
    }
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([history, create, check])
  })

  it('explains old records and missing or invalid local results without reflecting server text', () => {
    expect(offlineProblem('import', 'peer_unavailable')).toContain('旧版')
    expect(offlineProblem('import', 'peer_unverified')).toContain('原接收设备')
    expect(offlineProblem('import', 'peer_invalid')).toContain('回执码无效')
    expect(offlineProblem('import', 'peer_operation_conflict')).toContain('操作 ID')
    expect(offlineProblem('export', 'peer_receipt_unknown')).toContain('尚未确定')
    expect(offlineProblem('history', 'unexpected private message')).not.toContain('private')
  })
})
