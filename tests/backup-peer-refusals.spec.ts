import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { backupState, restoreState, verifyBackup } from '../src/backup.ts'
import { configSchema } from '../src/config.ts'
import { connectorReceiptViews, peerCheckpointId, peerRefusalsId } from '../src/connector-records.ts'
import { identityFile, publicIdentity } from '../src/delegation/identity.ts'
import type { PeerWrite } from '../src/roppo-peers/contract.ts'
import { key, kind, recoverPeerLedger, saveReceipt, type Row } from '../src/roppo-peers/journal.ts'
import { exportReceipt } from '../src/roppo-peers/offline.ts'
import { peerIdentity } from '../src/roppo-peers/protocol.ts'
import { selected, type SharedSessions } from '../src/roppo-peers/sessions.ts'
import { Runtime } from '../src/runtime.ts'
import { applyScopeMigration, previewScopeMigration, rollbackScopeMigration } from '../src/scope-migration.ts'
import { stableDigest } from '../src/sources.ts'
import { Store } from '../src/store.ts'

const owner = 'operator'
const roots: string[] = []
const running = new Set<Runtime>()
afterEach(async () => {
  for (const host of running) await host.close()
  running.clear()
  for (const root of roots.splice(0)) rmSync(root, {recursive:true, force:true})
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'peer-refusal-')))
  roots.push(root)
  const stateDir = join(root, 'state')
  const config = configSchema.parse({stateDir, work:{network:false, sandboxDriver:'disabled', autoRecover:false},
    execution:{router:{mode:'assessment'}, workers:[]},
    sources:[{id:'local', kind:'local', cwd:root, allowedActors:[owner], sandbox:'workspace-write',
      workspace:{mode:'directory'}}]})
  const path = join(stateDir, 'state.sqlite')
  new Store(path).close()
  const spec = {operationId:randomUUID(), commands:[{action:'scope.put',operationId:'test',expectedRevision:0,
    scope:{id:'team',tenantId:'tenant',name:'Team',managers:[JSON.stringify(['local',owner])],
      workerIds:[],sourceIds:['local'],backendIds:['codex']}}]}
  function open() {
    const host = new Runtime(config, {model:{async run() { throw Error('Unexpected model call') }}})
    running.add(host)
    return host
  }
  async function close(host: Runtime) {
    await host.close()
    running.delete(host)
  }
  function edit<T>(fn: (s: Store) => T) {
    const s = new Store(path)
    try { return s.atomic(() => fn(s)) } finally { s.close() }
  }
  return {root, config, path, stateDir, open, close, edit,
    backup:async () => (await backupState(config,join(root,randomUUID()))).directory,
    restore:(dir:string) => restoreState(config,dir),
    preview:() => previewScopeMigration(config,spec),
    migrate:(fingerprint:string) => applyScopeMigration(config,spec,fingerprint),
    rollback:() => rollbackScopeMigration(config,spec.operationId)}
}

it('retains a lost refusal on ordinary restore so the original receiver can settle the disconnected sender', async () => {
  const a = fixture(), b = fixture(), sender = a.open(), receiver = b.open()
  const id = randomUUID(), me = peerIdentity(b.stateDir,true), responder = publicIdentity(me)
  const conversation = receiver.chat.create(owner,undefined,'direct').id
  const link: SharedSessions = {owner, selection:selected(receiver,owner,[conversation],false),
    grant:{id, name:'Fixture', state:'active', conversations:[conversation], scopes:{
      send:true, stop:true, agent:false, history:false}, expiresAt:Date.now()+60000,
      connectBy:Date.now()+30000, count:1, fingerprint:'A'.repeat(16), port:3111}}
  receiver.chat.setApprovalMode(owner,'full')
  receiver.store.put('settings','ordinary',{value:'restore me'})
  const backup = await b.backup()
  const send: PeerWrite = {action:'send', conversation, operationId:randomUUID(), text:'Not for the receipt'}
  sender.peers.receipts.reserve(owner,id,send,false)
  sender.peers.receipts.begin(owner,id,send,randomUUID(),undefined,responder)
  const result = await receiver.peers.receipts.apply(link,send,false,responder)
  expect(result).toMatchObject({state:'rejected',issue:'peer_approval_required'})
  const original = receiver.peers.receipts.export(owner,id,send.operationId,me)
  receiver.store.put('settings','ordinary',{value:'after backup'})
  await b.close(receiver)
  await a.close(sender)
  expect(a.preview().canApply).toBe(false)
  const restored = await b.restore(backup)
  expect(restored.retainedRemoteRefusals).toBe(1)
  expect(verifyBackup(restored.previous).schema).toBe(verifyBackup(backup).schema)
  const reopened = b.open()
  expect(reopened.store.get('settings','ordinary')).toEqual({value:'restore me'})
  expect(reopened.peers.receipts.history(owner,{action:'receipt_history',direction:'received'}).receipts).toEqual([result])
  expect(existsSync(identityFile(join(restored.previous,'roppo-peers')))).toBe(false)
  expect(reopened.peers.receipts.existing('received',owner,id,send,false)).toEqual(result)
  const proof = reopened.peers.receipts.export(owner,id,send.operationId,peerIdentity(b.stateDir,false))
  expect(proof).toEqual(original)
  expect(reopened.peers.receipts.history('other',{action:'receipt_history',direction:'received'}).receipts).toEqual([])
  expect(() => reopened.peers.receipts.export('other',id,send.operationId,me)).toThrow()
  expect(() => reopened.peers.receipts.export(owner,id,send.operationId,peerIdentity(a.stateDir,true))).toThrow()
  const caller = a.open()
  expect(caller.peers.receipts.import(owner,id,send.operationId,proof.proof)).toMatchObject({
    state:'rejected', issue:'peer_approval_required'})
  expect(caller.peers.receipts.import(owner,id,send.operationId,proof.proof).state).toBe('rejected')
  await a.close(caller)
  expect(a.preview().canApply).toBe(true)
})

type Fixture = ReturnType<typeof fixture>
function refusalFor(f: Fixture, stop = false): Row {
  const conversation = randomUUID(), operationId = randomUUID(), runId = stop ? randomUUID() : undefined
  const payload = stop ? {action:'stop', conversation, operationId, runId} :
    {action:'send', conversation, operationId, text:'Not for the receipt'}
  return {owner, direction:'received', digest:stableDigest([payload,false]),
    responder:publicIdentity(peerIdentity(f.stateDir,true)),
    receipt:{id:randomUUID(), conversation, operationId, agent:false, at:Date.now(), state:'rejected',
      action:stop ? 'stop' : 'send', ...(stop ? {runId,issue:'peer_run_changed'} : {issue:'peer_approval_required'})}}
}
function sent(row: Row): Row {
  return {...row, direction:'sent', dispatched:true, revision:randomUUID(),
    receipt:{...row.receipt, state:'accepted', runId:randomUUID(), issue:undefined}}
}
const idOf = (r: Row) => key(r.direction,r.owner,r.receipt.id,r.receipt.operationId)
const head = (s: Store) => s.get<{fingerprint:string}>('tool-receipt',peerRefusalsId)
const effectHead = (s: Store) => s.get<{fingerprint:string}>('tool-receipt',peerCheckpointId)
const save = (f: Fixture, row: Row) => f.edit(s => saveReceipt(s,row))

it.each([false,true])('adopts legacy signed refusals even beside an existing write checkpoint (%s)', async hasEffects => {
  const f = fixture(), row = refusalFor(f)
  if (hasEffects) save(f,sent(refusalFor(f)))
  const effects = f.edit(effectHead)
  const before = f.edit(head), early = await f.backup()
  f.edit(s => s.put(kind,idOf(row),row))
  const legacy = await f.backup()
  expect(f.edit(head)).toEqual(before)
  const initial = f.open()
  const upgraded = head(initial.store)!
  expect(upgraded.fingerprint).not.toEqual(before?.fingerprint)
  expect(JSON.stringify(upgraded)).not.toContain(row.owner)
  expect(JSON.stringify(upgraded)).not.toContain(row.responder!.publicKey)
  expect(connectorReceiptViews(initial.store)).toEqual([])
  await f.close(initial)
  const again = f.open()
  expect(head(again.store)).toEqual(upgraded)
  expect(effectHead(again.store)).toEqual(effects)
  await expect(again.resources.read({resource:'tool-call/' + peerRefusalsId})).rejects.toThrow('Unknown tool call')
  await f.close(again)
  for (const dir of [legacy,early,early]) {
    const checked = verifyBackup(dir)
    await f.restore(dir)
    expect(verifyBackup(dir)).toEqual(checked)
    expect(f.edit(head)).toEqual(upgraded)
    expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(row)
  }
})

it('protects a refusal before first reboot, through scope migration, rollback and same-version restore', async () => {
  const f = fixture(), row = refusalFor(f)
  const before = f.edit(s => s.db.prepare('PRAGMA user_version').get())
  const early = await f.backup()
  f.edit(s => s.put(kind,idOf(row),row))
  await f.restore(early)
  const current = await f.backup(), guard = f.edit(head)
  expect(guard?.fingerprint).toMatch(/^[a-f0-9]{64}$/)
  const proof = exportReceipt(row, peerIdentity(f.stateDir,false))
  const plan = f.preview()
  expect(plan.canApply).toBe(true)
  expect((await f.migrate(plan.fingerprint)).phase).toBe('verified_paused')
  expect((await f.rollback()).phase).toBe('rolled_back')
  await f.restore(current)
  expect(f.edit(head)).toEqual(guard)
  expect(f.edit(s => s.db.prepare('PRAGMA user_version').get())).toEqual(before)
  const recovered = f.open()
  expect(recovered.peers.receipts.export(owner,row.receipt.id,row.receipt.operationId,
    peerIdentity(f.stateDir,false))).toEqual(proof)
})

it('merges independently issued refusals without changing their owners, keys or account settings', async () => {
  const f = fixture(), other = fixture(), local = refusalFor(f)
  const foreign: Row = {...local,owner:'other-user',responder:publicIdentity(peerIdentity(other.stateDir,true))}
  save(f,local)
  save(other,foreign)
  f.edit(s => s.put('settings','roppo-peer-epoch',{generation:'local'}))
  const incoming = await other.backup()
  await f.restore(incoming)
  const recovered = f.open()
  expect(recovered.store.get('settings','roppo-peer-epoch')).toBeUndefined()
  expect(recovered.store.get(kind,idOf(local))).toEqual(local)
  expect(recovered.store.get(kind,idOf(foreign))).toEqual(foreign)
  const {id,operationId} = local.receipt, signer = peerIdentity(f.stateDir,false)
  expect(recovered.peers.receipts.history(owner,{action:'receipt_history',direction:'received'}).receipts).toHaveLength(1)
  expect(recovered.peers.receipts.export(owner,id,operationId,signer)).toEqual(exportReceipt(local,signer))
  expect(() => recovered.peers.receipts.export(foreign.owner,id,operationId,signer)).toThrow()
  expect(() => recovered.peers.receipts.export(owner,id,operationId,peerIdentity(other.stateDir,false))).toThrow()
})

it('preserves the terminal refusal over the same pending stop but never overwrites a conflicting receipt', async () => {
  const f = fixture(), row = refusalFor(f,true)
  const pending:Row = {...row,receipt:{...row.receipt,state:'unknown',issue:'peer_receipt_unknown'}}
  save(f,pending)
  const prior = await f.backup()
  save(f,refusalFor(f))
  save(f,row)
  const guard = f.edit(head)
  await f.restore(prior)
  expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(row)
  expect(f.edit(head)).toEqual(guard)
  expect(f.edit(s => s.list(kind))).toHaveLength(2)
  for (const conflict of [
    {...row,owner:'other'}, {...row,digest:'a'.repeat(64)}, {...row,responder:refusalFor(fixture()).responder},
    {...row,receipt:{...row.receipt,issue:'peer_busy'}}, {...pending,receipt:{...pending.receipt,runId:randomUUID()}},
  ]) {
    f.edit(s => s.put(kind,idOf(row),conflict))
    const backup = await f.backup()
    f.edit(s => s.put(kind,idOf(row),row))
    await expect(f.restore(backup)).rejects.toThrow('conflicts with backup')
    expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(row)
    expect(existsSync(join(f.stateDir,'host.lock'))).toBe(false)
  }
})

it('keeps external-effect guards strict even with a refusal in both snapshots', async () => {
  const f = fixture(), effect = sent(refusalFor(f))
  save(f,refusalFor(f))
  const early = await f.backup()
  save(f,effect)
  await expect(f.restore(early)).rejects.toThrow('Remote Chat receipts advanced')
  const recent = await f.backup()
  save(f,effect) // newer write checkpoint even with an identical operation body
  save(f,refusalFor(f))
  await expect(f.restore(recent)).rejects.toThrow('External tool or merge effects advanced')
  const newest = await f.backup()
  await f.restore(newest)
  expect(f.edit(s => s.get(kind,idOf(effect)))).toEqual(effect)
})

it('does not invent offline proof or a rollback barrier for an undispatched reservation or unsigned legacy refusal', async () => {
  const f = fixture(), row = refusalFor(f)
  const early = await f.backup()
  const unstarted: Row = {owner, direction:'sent', digest:row.digest, dispatched:false,
    receipt:{...row.receipt, state:'unknown',issue:'peer_receipt_unknown'}}
  save(f,unstarted)
  save(f,{...row,responder:undefined})
  expect(f.edit(head)).toBeUndefined()
  f.edit(recoverPeerLedger)
  expect(f.edit(s => s.get<Row>(kind,idOf(unstarted))?.receipt.issue)).toBe('peer_not_sent')
  expect(f.edit(head)).toBeUndefined()
  await f.restore(early)
  expect(f.edit(s => s.list(kind))).toEqual([])
})

it.each(['receipt','id','operationId','owner','runId','accepted','wrong-key','dispatched'] as const)(
  'keeps incomplete records intact and never treats %s damage as proof of non-dispatch', async field => {
    const f = fixture(), row = refusalFor(f,true)
    const raw: Row = {owner,direction:'sent',digest:row.digest,dispatched:false,
      receipt:{...row.receipt,state:'unknown',issue:'peer_receipt_unknown'}}
    const id = field === 'wrong-key' ? 'broken-key' : idOf(raw)
    const early = await f.backup()
    if (field === 'accepted') {
      raw.dispatched = true
      raw.receipt = {...raw.receipt, action:'send',state:'accepted',issue:undefined,runId:undefined}
    } else if (field === 'owner' || field === 'receipt' || field === 'dispatched') Reflect.deleteProperty(raw,field)
    else if (field !== 'wrong-key') Reflect.deleteProperty(raw.receipt,field)
    f.edit(s => s.put(kind,id,raw))
    for (let i = 0; i < 2; i++) {
      f.edit(recoverPeerLedger)
      expect(f.edit(s => s.get(kind,id))).toEqual(raw)
      expect(f.edit(s => s.list(kind))).toHaveLength(1)
      expect(f.edit(effectHead)?.fingerprint).toBeTruthy()
      expect(f.edit(head)).toBeUndefined()
    }
    await expect(f.restore(early)).rejects.toThrow('Remote Chat receipts advanced')
  },
)

it('rolls back a failed checkpoint write and a failed staged merge without replacing user state', async () => {
  const f = fixture(), row = refusalFor(f)
  f.edit(s => s.db.exec(`CREATE TRIGGER fail_guard BEFORE INSERT ON records WHEN NEW.kind='tool-receipt'
    BEGIN SELECT RAISE(ABORT,'simulated guard failure'); END`))
  expect(() => save(f,row)).toThrow('simulated guard failure')
  expect(f.edit(s => s.get(kind,idOf(row)))).toBeUndefined()
  f.edit(s => s.db.exec('DROP TRIGGER fail_guard'))
  f.edit(s => s.db.exec(`CREATE TRIGGER fail_merge BEFORE INSERT ON records WHEN NEW.kind='roppo-peer-receipt'
    BEGIN SELECT RAISE(ABORT,'simulated merge failure'); END`))
  const snapshot = await f.backup()
  f.edit(s => {
    s.db.exec('DROP TRIGGER fail_merge')
    s.put('settings','ordinary',{value:'must survive'})
    saveReceipt(s,row)
  })
  await expect(f.restore(snapshot)).rejects.toThrow('simulated merge failure')
  expect(existsSync(join(f.stateDir,'host.lock'))).toBe(false)
  expect(existsSync(join(f.stateDir,'restore-'+process.pid+'.sqlite'))).toBe(false)
  expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(row)
  expect(f.edit(s => s.get('settings','ordinary'))).toEqual({value:'must survive'})
})

it('keeps only confirmation metadata after both chats are cleared and the receiver is restored', async () => {
  const a = fixture(), b = fixture()
  const sender = a.open(), receiver = b.open()
  sender.chat.create(owner,undefined,'direct')
  const conversation = receiver.chat.create(owner,undefined,'direct').id
  const id = randomUUID(), command: PeerWrite = {action:'send',conversation,operationId:randomUUID(),text:'fixture-private-content'}
  const me = peerIdentity(b.stateDir,true), signer = publicIdentity(me)
  const link: SharedSessions = {owner,selection:selected(receiver,owner,[conversation],false),
    grant:{id,name:'Fixture',state:'active',conversations:[conversation],scopes:{
      send:true,stop:false,agent:false,history:false},expiresAt:Date.now()+60000,connectBy:Date.now()+30000,
      count:1,fingerprint:'A'.repeat(16),port:3111}}
  sender.peers.receipts.reserve(owner,id,command,false)
  sender.peers.receipts.begin(owner,id,command,randomUUID(),undefined,signer)
  receiver.chat.setApprovalMode(owner,'full')
  const result = await receiver.peers.receipts.apply(link,command,false,signer)
  expect(result.state).toBe('rejected')
  const offline = receiver.peers.receipts.export(owner,id,command.operationId,me)
  sender.chat.reset(owner,randomUUID())
  receiver.chat.reset(owner,randomUUID())
  await a.close(sender)
  await b.close(receiver)
  const saved = await b.backup()
  await b.restore(saved)
  const reopened = b.open()
  expect(reopened.chat.list(owner).map(c => c.id)).not.toContain(conversation)
  expect(reopened.peers.receipts.existing('received',owner,id,command,false)).toEqual(result)
  expect(() => reopened.peers.receipts.existing('received',owner,id,{...command,text:'different text'},false)).toThrow('peer_operation_conflict')
  expect(JSON.stringify(reopened.store.list(kind))).not.toContain(command.text)
  expect(reopened.store.list('roppo-peer-grant')).toEqual([])
  expect(reopened.peers.receipts.export(owner,id,command.operationId,me)).toEqual(offline)
  const caller = a.open()
  expect(caller.peers.receipts.import(owner,id,command.operationId,offline.proof)).toMatchObject({
    state:'rejected',issue:'peer_approval_required'})
  expect(caller.store.list('chat-run')).toEqual([])
  expect(caller.store.list('roppo-peer-link')).toEqual([])
})

it('preserves an explicit legacy erasure across an unrelated restore but cannot manufacture a receipt', async () => {
  const f = fixture(), row = refusalFor(f)
  save(f,row)
  const prior = await f.backup()
  const tombstone = {owner,digest:row.digest}
  f.edit(s => {
    s.put(kind,idOf(row),tombstone)
    s.put('settings','ordinary',{value:'initial'})
  })
  const reopened = f.open()
  expect(reopened.store.get(kind,idOf(row))).toEqual(tombstone)
  expect(() => reopened.peers.receipts.export(owner,row.receipt.id,row.receipt.operationId,
    peerIdentity(f.stateDir,false))).toThrow('peer_receipt_unknown')
  await f.close(reopened)
  const identical = await f.backup()
  f.edit(s => s.put('settings','ordinary',{value:'new'}))
  await f.restore(identical)
  expect(f.edit(s => s.get('settings','ordinary'))).toEqual({value:'initial'})
  await expect(f.restore(prior)).rejects.toThrow('Remote Chat receipts advanced')
  expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(tombstone)
})

it('rejects unverifiable receiver evidence and changed protected rows before replacing the live database', async () => {
  const f = fixture(), row = refusalFor(f,true), early = await f.backup()
  const damaged = [
    {...row,digest:'a'.repeat(64)},
    {...row,extra:'unexpected body'},
    {...row,receipt:{...row.receipt,issue:undefined}},
    {...row,receipt:{...row.receipt,issue:'peer_not_sent'}},
    {...row,receipt:{...row.receipt,issue:'peer_receipt_unknown'}},
    {...row,receipt:{...row.receipt,runId:undefined}},
    {...row,responder:{...row.responder,id:'invalid'}},
    {...row,responder:{...row.responder,publicKey:'invalid'}},
    {...row,responder:{...row.responder,privateKey:'unexpected field'}},
  ]
  for (const broken of damaged) {
    f.edit(s => s.put(kind,idOf(row),broken))
    await expect(f.restore(early)).rejects.toThrow('Remote Chat receipts advanced')
    expect(f.edit(s => s.get(kind,idOf(row)))).toEqual(JSON.parse(JSON.stringify(broken)))
    expect(existsSync(join(f.stateDir,'host.lock'))).toBe(false)
  }
  expect(() => save(f,row)).toThrow('conflicts with a recorded operation')
  f.edit(s => s.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind,idOf(row)))
  save(f,row)
  const marker = f.edit(head)
  f.edit(s => s.put(kind,idOf(row),{...row,receipt:{...row.receipt,issue:'peer_busy'}}))
  f.edit(recoverPeerLedger)
  expect(f.edit(head)).toEqual(marker)
  await expect(f.restore(early)).rejects.toThrow('refusal history is inconsistent')
  f.edit(s => s.db.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind,idOf(row)))
  await expect(f.restore(early)).rejects.toThrow('refusal history is inconsistent')
})

it('protects a receiver refusal appended by an earlier writer without changing the write guard', async () => {
  const f = fixture(), one = refusalFor(f), two = refusalFor(f), three = refusalFor(f)
  save(f,sent(refusalFor(f)))
  save(f,one)
  const before = await f.backup(), prior = f.edit(head), guarded = f.edit(effectHead)
  f.edit(s => s.put(kind,idOf(two),two))
  f.edit(recoverPeerLedger)
  expect(f.edit(head)).not.toEqual(prior)
  save(f,three)
  const final = f.edit(head)
  expect((await f.restore(before)).retainedRemoteRefusals).toBe(2)
  expect(f.edit(head)).toEqual(final)
  expect(f.edit(effectHead)).toEqual(guarded)
  expect(f.edit(s => s.list(kind))).toHaveLength(4)
})
