import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ChatPermissions, permissionCard, type PermissionActor } from '../src/chat-permissions.ts'
import { PeerReceipts } from '../src/roppo-peers/receipts.ts'
import { key, kind, recordReceipt, type Row } from '../src/roppo-peers/journal.ts'
import type { PeerReceipt, PeerWrite } from '../src/roppo-peers/contract.ts'
import type { Runtime } from '../src/runtime.ts'
import { Store } from '../src/store.ts'
import { connectorReceiptViews, peerCheckpointId, type ProductConnectorReceipt } from '../src/connector-records.ts'
import { marketBlockers } from '../src/plugin-market.ts'

const cleanup: (() => void)[] = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })

/** Reopen a real on-disk database at each boundary, without asking a live peer. */
function claim(stop = false) {
  const path = mkdtempSync(join(tmpdir(), 'peer-journal-'))
  const owner = 'local', id = randomUUID(), revision = randomUUID()
  const actor: PermissionActor = { conversationId: randomUUID(), runId: 'source', workerId:'router', triggerId:'source', mode:'full' }
  const identity = { conversation:randomUUID(), operationId:randomUUID() }
  const command: PeerWrite = stop ? { ...identity, action:'stop', runId:'remote' } :
    { ...identity, action:'send', text:'review this draft privately' }
  function open() {
    const store = new Store(join(path, 'db.sqlite'))
    const permissions = new ChatPermissions(store)
    return { store, permissions, receipts:new PeerReceipts({ store, permissions } as Runtime) }
  }
  let current = open()
  cleanup.push(() => { current.store.close(); rmSync(path, { recursive:true, force:true }) })
  const { store, permissions, receipts } = current
  store.put('chat-conversation', actor.conversationId, { owner })
  const operation = permissions.action(() => actor, 'roppo_remote', { ...command, peerId:id, revision }, {},
    async () => { throw Error('No automatic replay permitted') })
  const request = operation.claim()
  if (request.state !== 'pending') throw Error('Host must ask')
  const approvalId = request.id
  permissions.decide(approvalId, true, () => {})
  expect(operation.claim()).toEqual({ state:'approved', id:approvalId })
  const reserve = () => receipts.reserve(owner, id, command, true)
  const begin = () => receipts.begin(owner, id, command, revision, actor.runId)
  const receiptKey = key('sent', owner, id, identity.operationId)
  const reopen = () => {
    current.store.close()
    current = open()
    const action = current.permissions.get(approvalId)!
    const row = current.store.get<Row>(kind, receiptKey)
    return { ...current, action, row }
  }
  return { ...current, owner, id, actor, command, approvalId, revision, reserve, begin, receiptKey, reopen, operation }
}

it.each([false, true])('releases an approval interrupted before the payload, reservation present = %s', reserved => {
  const f = claim()
  if (reserved) f.reserve()
  const { action, row, receipts } = f.reopen()
  expect(action).toMatchObject({ phase:'cancelled', receipt:{ permission:'cancelled', success:false } })
  expect(permissionCard(action)).toMatchObject({state:'approved', executionState:'not_sent'})
  if (reserved) {
    expect(row?.receipt).toMatchObject({ state:'rejected', issue:'peer_not_sent' })
    expect(receipts.existing('sent', f.owner, f.id, f.command, true)).toEqual(row?.receipt)
  } else expect(row).toBeUndefined()
  expect(f.reopen().action).toEqual(action)
})

it('closes an interrupted manual handshake and leaves old unmarked claims unresolved', () => {
  const f = claim()
  f.store.put('chat-permission', f.approvalId, { ...f.permissions.get(f.approvalId), remoteDispatch:undefined })
  f.receipts.reserve(f.owner, f.id, f.command, false)
  const { action, row } = f.reopen()
  expect(action.phase).toBe('uncertain')
  expect(row?.receipt).toMatchObject({ state:'rejected', agent:false, issue:'peer_not_sent' })
})

it('binds the origin, human approval and payload to the unique reservation in one transaction', () => {
  const f = claim()
  f.reserve()
  const begin = (run:string, revision:string, command:PeerWrite) =>
    f.receipts.begin(f.owner, f.id, command, revision, run)
  expect(() => begin('other', f.revision, f.command)).toThrow()
  expect(() => begin(f.actor.runId, 're-paired', f.command)).toThrow()
  expect(() => begin(f.actor.runId, f.revision, { ...f.command, action:'send', text:'other' })).toThrow()
  expect(() => f.receipts.begin(f.owner, f.id, f.command, f.revision)).toThrow()
  expect(() => f.store.atomic(() => { f.begin(); throw Error('transaction rollback') })).toThrow('transaction rollback')
  expect(f.permissions.get(f.approvalId)?.remoteDispatch).toBe('reserved')
  expect(f.store.get<Row>(kind, f.receiptKey)?.dispatched).toBe(false)
  f.begin()
  expect(() => f.begin()).toThrow()
  const { action, row } = f.reopen()
  expect(action).toMatchObject({ phase:'uncertain', remoteDispatch:'started' })
  expect(row?.receipt.state).toBe('unknown')
  expect(JSON.stringify(row)).not.toContain('review this draft privately')
  expect(f.reopen().action).toEqual(action)
})

it.each(['accepted','stopped','rejected'] as const)('reconciles a locally saved %s outcome after restart with no live link', state => {
  const f = claim(state !== 'accepted')
  const pending = f.reserve()
  f.begin()
  const receipt: PeerReceipt = { ...pending, state, runId:'remote', issue:state==='rejected' ? 'peer_run_changed' : undefined }
  f.receipts.acknowledge(f.owner, pending, receipt)
  const { action } = f.reopen()
  expect(action).toMatchObject({ phase:'complete', receipt:{ success:state!=='rejected' } })
  expect(JSON.parse(action.receipt!.contentItems[0]!.text!)).toEqual(receipt)
  expect(f.reopen().action).toEqual(action)
})

it.each(['id','operationId','revision','owner','digest','direction','agent','runId'] as const)(
  'does not reconcile a saved receipt with a mismatched %s', field => {
    const f = claim(true)
    const pending = f.reserve()
    f.begin()
    f.receipts.acknowledge(f.owner, pending, { ...pending, state:'stopped', issue:undefined })
    const row = f.store.get<Row>(kind, f.receiptKey)!
    const altered = field in row ? { ...row, [field]:'other' } :
      { ...row, receipt:{ ...row.receipt, [field]:field==='agent' ? false : randomUUID() } }
    f.store.put(kind, f.receiptKey, altered)
    expect(f.reopen().action.phase).toBe('uncertain')
  },
)

it.each(['missing-issue','uncertain','unsent','contradictory-run','dispatch-type'])(
  'does not settle a dispatched approval from an incomplete or inconsistent refusal (%s)', problem => {
    const f = claim()
    const pending = f.reserve()
    f.begin()
    const row = f.store.get<Row>(kind, f.receiptKey)!
    const receipt: PeerReceipt = { ...pending, state:'rejected', issue:'peer_approval_required' }
    if (problem === 'missing-issue') delete receipt.issue
    if (problem === 'uncertain') receipt.issue = 'peer_receipt_unknown'
    if (problem === 'unsent') receipt.issue = 'peer_not_sent'
    if (problem === 'contradictory-run') receipt.runId = randomUUID()
    f.store.put(kind, f.receiptKey, { ...row, receipt, dispatched:problem === 'dispatch-type' ? 'false' : true })
    expect(f.reopen().action.phase).toBe('uncertain')
  },
)

it('advances the schema-30 rollback guard only together with possible effects, outside connector and plugin status', () => {
  const f = claim()
  const head = () => f.store.get<ProductConnectorReceipt>('tool-receipt', peerCheckpointId)
  const pending = f.reserve()
  expect(head()).toBeUndefined()
  expect(() => f.store.atomic(() => { f.begin(); throw Error('rollback') })).toThrow('rollback')
  expect(head()).toBeUndefined()
  f.begin()
  const dispatched = head()!
  expect(dispatched.state).toBe('complete')
  for (const privateValue of [f.owner, f.id, f.command.conversation, f.command.operationId, 'review this draft privately'])
    expect(JSON.stringify(dispatched)).not.toContain(privateValue)
  expect(connectorReceiptViews(f.store)).toEqual([])
  expect(connectorReceiptViews(f.store, 'host')).toEqual([])
  expect(marketBlockers({ store:f.store })).toEqual([])
  f.receipts.acknowledge(f.owner, pending, { ...pending, state:'accepted', runId:'remote', issue:undefined })
  expect(head()?.fingerprint).not.toBe(dispatched.fingerprint)
  const accepted = head()
  const incoming = { owner:f.owner, direction:'received' as const, digest:'test', receipt:pending }
  f.store.atomic(() => recordReceipt(f.store, { ...incoming, receipt:{ ...pending, state:'rejected' } }))
  expect(head()).toEqual(accepted)
  f.store.atomic(() => recordReceipt(f.store, { ...incoming, receipt:{ ...pending, action:'stop', runId:'two' } }))
  expect(head()?.fingerprint).not.toBe(accepted?.fingerprint)
  expect(f.store.list('tool-receipt')).toHaveLength(1)
})

it.each([true, false])('protects existing operation history when upgrading a pre-checkpoint journal (dispatch field = %s)', hasDispatch => {
  const f = claim()
  const pending = f.reserve()
  f.begin()
  f.receipts.acknowledge(f.owner, pending, { ...pending, state:'accepted', runId:'remote', issue:undefined })
  const saved = f.store.get<Row>(kind, f.receiptKey)!
  const old = hasDispatch ? saved : { ...saved, dispatched:undefined, revision:undefined }
  f.store.put(kind, f.receiptKey, old)
  f.store.db.prepare("DELETE FROM records WHERE kind='tool-receipt' AND id=?").run(peerCheckpointId)
  const checkpoint = (s: Store) => s.get<ProductConnectorReceipt>('tool-receipt',peerCheckpointId)
  const first = f.reopen()
  expect(first.row).toEqual(old)
  expect(checkpoint(first.store)?.state).toBe('complete')
  const stamp = checkpoint(first.store)
  expect(JSON.stringify(stamp)).not.toContain(f.id)
  expect(connectorReceiptViews(first.store)).toEqual([])
  const second = f.reopen()
  expect(second.row).toEqual(old)
  expect(checkpoint(second.store)).toEqual(stamp)
})

it('leaves a host without possible dispatched effects free of a peer checkpoint', () => {
  const f = claim()
  f.reserve()
  const state = f.reopen()
  expect(state.row?.receipt.issue).toBe('peer_not_sent')
  expect(state.store.get('tool-receipt',peerCheckpointId)).toBeUndefined()
})

it.each(['matching','missing-fence','wrong-approval','wrong-target','wrong-digest','wrong-action'] as const)(
  'only closes a deleted approval with an exact dispatch binding on restart (%s)', mode => {
    const f = claim()
    const pending = f.reserve()
    f.begin()
    f.receipts.acknowledge(f.owner, pending, { ...pending, state:'accepted', runId:'delivered', issue:undefined })
    const action = f.permissions.get(f.approvalId)!
    const tombstone = { id:action.id, tool:action.tool, actor:{conversationId:f.actor.conversationId,
      triggerId:f.actor.triggerId}, createdAt:action.createdAt, phase:'uncertain' }
    if (mode !== 'missing-fence') f.store.put('history-plan', 'cleared', {
      roots:[f.actor.conversationId], records:[['chat-permission', action.id]],
    })
    f.store.put('chat-permission', f.approvalId, tombstone)
    const row = f.store.get<Row>(kind, f.receiptKey)!
    expect(row.consent?.id).toEqual(action.id)
    if (mode === 'wrong-approval') row.consent!.id = randomUUID()
    if (mode === 'wrong-target') row.receipt.conversation = randomUUID()
    if (mode === 'wrong-digest') row.digest = 'different'
    if (mode === 'wrong-action') row.receipt.action = 'stop'
    f.store.put(kind, f.receiptKey, row)
    const expected = { ...tombstone, phase:mode === 'matching' ? 'complete' : 'uncertain' }
    expect(f.reopen().action).toEqual(expected)
    expect(f.reopen().action).toEqual(expected)
  },
)

it('isolates broken receipts without inventing outcomes, releasing IDs or stranding older pages', () => {
  const f = claim()
  f.reserve()
  f.begin()
  const reserved = f.store.get<Row>(kind, f.receiptKey)!
  const {owner, id, command} = f
  const intact = Array.from({length:31}, (_, index) => {
    const operationId = randomUUID()
    const saved: PeerReceipt = {...reserved.receipt, operationId, state:'accepted', issue:undefined, runId:'run-' + index}
    f.store.put(kind,key('sent',owner,id,operationId),{...reserved, receipt:saved})
    if (index === 0) f.store.put(kind,'missing-body',{owner,direction:'sent'})
    return saved
  }).reverse()
  const broken = { ...reserved, receipt:{ ...reserved.receipt, state:'accepted', issue:undefined } }
  f.store.put(kind, f.receiptKey, broken)
  f.store.put(kind, 'mismatched-key', {...reserved, receipt:intact[0]})
  f.store.put(kind, 'unrelated', {owner:'other',direction:'sent'})
  const fresh = f.reopen()
  expect(fresh.receipts.list('sent', owner)).toEqual({receipts:intact,incomplete:3})
  const input = {action:'receipt_history',direction:'sent'} as const
  const first = fresh.receipts.history(owner,input)
  expect(first).toEqual({receipts:intact.slice(0,30),incomplete:2,next:expect.any(Number)})
  expect(first.next).toBeGreaterThan(0)
  expect(fresh.receipts.history(owner,{...input,before:first.next})).toEqual({receipts:intact.slice(30),incomplete:1})
  expect(fresh.receipts.history(owner,{...input,id,operationId:command.operationId})).toEqual({receipts:[],incomplete:1})
  expect(() => fresh.receipts.reserve(owner,id,command,true)).toThrow('peer_receipt_unknown')
  expect(() => fresh.receipts.lookup('sent',owner,id,command.operationId,true)).toThrow('peer_receipt_unknown')
  expect(fresh.action.phase).toBe('uncertain')
  expect(fresh.store.get(kind,f.receiptKey)).toEqual(JSON.parse(JSON.stringify(broken)))
})

it.each(['missing', 'foreign-id', 'fingerprint', 'actor'] as const)(
  'holds a remote approval with a damaged consent binding both online and on recovery (%s)', problem => {
    const f = claim(true)
    const pending = f.reserve()
    f.begin()
    const ack = f.receipts.acknowledge(f.owner, pending, {...pending,state:'stopped',issue:undefined})
    const row = f.store.get<Row>(kind, f.receiptKey)!
    const consent = problem === 'missing' ? undefined : problem === 'foreign-id' ? {...row.consent!, id:'other'} :
      problem === 'fingerprint' ? {...row.consent!, fingerprint:'wrong'} : row.consent
    const action = f.permissions.get(f.approvalId)!
    f.store.put(kind, f.receiptKey, {...row,consent})
    f.store.put('chat-permission', f.approvalId, {...action,phase:'uncertain',
      actor:problem === 'actor' ? undefined : action.actor,remoteExecutionCallId:randomUUID()})
    expect(f.permissions.confirmRemoteEffect(f.owner, f.revision, ack)).toBe(false)
    expect(f.reopen().action.phase).toBe('uncertain')
    expect(f.reopen().row?.receipt.state).toBe('stopped')
  },
)

it('can still reconcile an exact pre-binding receipt without call metadata', () => {
  const f = claim(true)
  const pending = f.reserve()
  f.begin()
  f.receipts.acknowledge(f.owner, pending, {...pending,state:'stopped',issue:undefined})
  const row = f.store.get<Row>(kind, f.receiptKey)!
  f.store.put(kind, f.receiptKey, {...row,consent:undefined})
  expect(f.reopen().action.phase).toBe('complete')
})

it('retains a reservation and its original outcome when offered contradictory acknowledgements', () => {
  const f = claim()
  const pending = f.reserve()
  const accepted: PeerReceipt = {...pending,state:'accepted',runId:'remote',issue:undefined}
  const receive = (next: PeerReceipt, initial = pending) => f.receipts.acknowledge(f.owner,initial,next)
  expect(() => receive(accepted)).toThrow('peer_unverified')
  f.begin()
  expect(() => receive({...pending, state:'rejected', issue:'peer_not_sent'})).toThrow('peer_unverified')
  expect(() => receive({...pending, state:'rejected', issue:undefined})).toThrow('peer_unverified')
  expect(() => receive({...pending, state:'rejected'})).toThrow('peer_unverified')
  expect(() => receive({...accepted, state:'rejected',issue:'peer_busy'})).toThrow('peer_unverified')
  const other = randomUUID()
  expect(() => receive({...accepted,conversation:other},{...pending,conversation:other})).toThrow('peer_unverified')
  expect(f.receipts.lookup('sent', f.owner, f.id, pending.operationId, true)).toEqual(pending)
  expect(receive(accepted)).toEqual(accepted)
  expect(receive({...pending,state:'rejected',issue:'peer_busy'})).toEqual(accepted)
  expect(f.reopen().action.phase).toBe('complete')
})
