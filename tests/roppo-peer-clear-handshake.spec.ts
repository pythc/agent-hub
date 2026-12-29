import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { HostedApprovalGate, ToolNotExecutedError } from '#roppo-harness'
import { configSchema } from '../src/config.ts'
import { publicIdentity } from '../src/delegation/identity.ts'
import { deploymentMaintenance } from '../src/deployment-maintenance.ts'
import { DirectRemote } from '../src/direct-remote.ts'
import { key, kind, type Row } from '../src/roppo-peers/journal.ts'
import { exportReceipt } from '../src/roppo-peers/offline.ts'
import { peerIdentity } from '../src/roppo-peers/protocol.ts'
import { selected, transcript, type SharedSessions } from '../src/roppo-peers/sessions.ts'
import { Runtime } from '../src/runtime.ts'
import { applyScopeMigration, previewScopeMigration, rollbackScopeMigration } from '../src/scope-migration.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })
const owner = 'operator'

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'peer-clear-')))
  const source = join(root, 'source')
  mkdirSync(source)
  const config = configSchema.parse({ stateDir:join(root,'state'), port:0, work:{ sandboxDriver:'disabled' },
    execution:{ router:{ mode:'assessment' }, workers:[] },
    sources:[{ id:'local', kind:'local', cwd:source, allowedActors:[owner], sandbox:'workspace-write', workspace:{ mode:'directory' } }] })
  const open = () => new Runtime(config, { model:{ async run() { throw Error('Unexpected model call') } } })
  let host = open()
  const close = async () => { if (!host.shuttingDown) await host.close() }
  cleanup.push(async () => { await close(); rmSync(root, { recursive:true, force:true }) })
  const conversation = host.chat.create(owner, undefined, 'direct').id
  const spec = { operationId:randomUUID(), commands:[{ action:'scope.put', operationId:'new', expectedRevision:0,
    scope:{ id:'team', tenantId:'tenant', name:'Team', managers:[JSON.stringify(['local',owner])],
      workerIds:[], sourceIds:['local'], backendIds:['codex'] } }] }
  return {
    get host() { return host }, conversation, responder:peerIdentity(join(root, 'remote'), true),
    reopen:async () => { await close(); host = open() },
    preview:() => previewScopeMigration(config, spec),
    migrate:async (fingerprint:string) => {
      await close()
      return applyScopeMigration(config, spec, fingerprint, { historyReader:async () => { throw Error('No native history') } })
    },
    rollback:() => rollbackScopeMigration(config, spec.operationId),
  }
}

function claim() {
  const f = fixture()
  const actor = { conversationId:f.conversation, triggerId:'turn', runId:'turn', workerId:'router', mode:'ask' as const }
  const peerId = randomUUID(), revision = randomUUID()
  const command = { action:'send' as const, conversation:randomUUID(), operationId:randomUUID(), text:'private draft' }
  const operation = f.host.permissions.action(() => actor, 'roppo_remote', { ...command, peerId, revision },
    { change:command.text }, async () => { throw Error('Unexpected replay') })
  const pending = operation.claim()
  if (pending.state !== 'pending') throw Error('Expected human approval')
  const { id } = pending
  f.host.permissions.decide(id, true, () => {})
  expect(operation.claim()).toEqual({ state:'approved', id })
  const row = () => f.host.store.get<Row>(kind, key('sent', owner, peerId, command.operationId))
  const reserve = () => f.host.peers.receipts.reserve(owner, peerId, command, true)
  const begin = () => f.host.peers.receipts.begin(owner, peerId, command, revision, actor.runId, publicIdentity(f.responder))
  const proof = () => {
    const saved = row()!
    return exportReceipt({ ...saved, direction:'received',
      receipt:{ ...saved.receipt, state:'accepted', issue:undefined, runId:'remote-run' } }, f.responder).proof
  }
  return Object.assign(f, { id, operation, row, reserve, begin, proof,
    action:() => f.host.permissions.get(id)!,
    reset:() => f.host.chat.reset(owner, randomUUID()),
    reconcile:(code:string) => f.host.peers.receipts.import(owner, peerId, command.operationId, code),
  })
}

it.each(['claim', 'reserved', 'interrupted'])('clears an unsent approval at %s without a migration deadlock', async stage => {
  const f = claim()
  const pending = stage === 'claim' ? undefined : f.reserve()
  f.reset()
  expect(f.action()).toMatchObject({ phase:'cancelled', remoteDispatch:'reserved' })
  expect(f.action().args).toBeUndefined()
  expect(f.action().facts).toBeUndefined()
  expect(f.action().receipt).toBeUndefined()
  expect(JSON.stringify(f.action())).not.toContain('private draft')
  if (pending) expect(f.begin).toThrow('peer_scope')
  if (stage === 'interrupted') {
    f.host.peers.receipts.acknowledge(owner, pending!, { ...pending!, state:'rejected', issue:'peer_offline' })
    f.operation.uncertain(f.id)
    expect(f.action().phase).toBe('cancelled')
  }
  await f.reopen()
  const saved = f.action()
  expect(saved.phase).toBe('cancelled')
  expect(saved.receipt).toBeUndefined()
  if (pending) expect(f.row()).toMatchObject({ dispatched:false,
    receipt:{ state:'rejected', issue:stage === 'interrupted' ? 'peer_offline' : 'peer_not_sent' } })
  else expect(f.row()).toBeUndefined()
  const cleanup = f.host.memory.cleanup
  await cleanup.process({ async run() { throw Error('Unexpected model call') } }, async () => true)
  expect(cleanup.receipts()).toMatchObject([{ status:'completed', phase:'verified' }])
  await f.reopen()
  expect(f.action()).toEqual(saved)
  const plan = f.preview()
  expect(plan).toMatchObject({ canApply:true, counts:{ held:0, conflict:0 } })
  if (stage === 'reserved') {
    expect(await f.migrate(plan.fingerprint)).toMatchObject({ phase:'verified_paused' })
    await expect(f.rollback()).rejects.toThrow('Memory revocations require forward repair')
    await f.reopen()
    expect(f.action()).toEqual(saved)
  }
})

it('reports an interrupted handshake as unsent through the Direct approval gate after clearing', async () => {
  const f = fixture()
  const { host } = f
  const actor = { conversationId:f.conversation, triggerId:'turn', runId:'turn', workerId:'router', mode:'ask' as const }
  const peer = { id:randomUUID(), revision:randomUUID(), name:'Desk', fingerprint:'1234567890ABCDEF',
    expiresAt:Date.now()+3600000, connectBy:Date.now()+1000, scopes:{ send:true, stop:true, agent:true, history:false },
    count:1, port:4337, controller:'Studio', agent:true, state:'active' as const, route:{ localPort:4222 } }
  const conversation = { id:randomUUID(), title:'Notes', executionMode:'direct' as const, updatedAt:Date.now() }
  const remote = new DirectRemote({
    agentTargets:() => [peer],
    async agentRequest(account, id, _revision, _runId, command) {
      if (command.action === 'refresh') return { peer, conversations:[conversation], unavailable:0, approval:'ask' }
      if (command.action !== 'send') throw Error('Unexpected operation')
      const pending = host.peers.receipts.reserve(account, id, command, true)
      host.chat.reset(account, randomUUID())
      host.peers.receipts.acknowledge(account, pending, { ...pending, state:'rejected', issue:'peer_offline' })
      throw Error('Handshake interrupted')
    },
  }, host.permissions, owner, f.conversation, actor.runId, () => true, () => {})
  const send = { action:'send', peerId:peer.id, conversation:conversation.id, text:'private draft' }
  const signal = new AbortController().signal
  const call = remote.call(send, signal, (args, facts, execute) => {
    const operation = host.permissions.action(() => actor, 'roppo_remote', args, facts, execute)
    const pending = operation.claim()
    if (pending.state !== 'pending') throw Error('Expected human approval')
    host.permissions.decide(pending.id, true, () => {})
    return new HostedApprovalGate().run(operation, signal)
  })
  await expect(call).rejects.toBeInstanceOf(ToolNotExecutedError)
  expect(host.permissions.forChat(f.conversation)).toMatchObject([{ phase:'cancelled' }])
  await f.reopen()
  expect(f.host.peers.receipts.list('sent', owner)).toMatchObject({
    receipts:[{ state:'rejected', issue:'peer_offline' }], incomplete:0,
  })
  expect(f.preview().canApply).toBe(true)
})

it('keeps an erased legacy approval unresolved when no dispatch marker survived', async () => {
  const f = claim()
  f.reserve()
  f.host.store.put('chat-permission', f.id, { ...f.action(), remoteDispatch:undefined })
  f.reset()
  await f.reopen()
  expect(f.row()?.receipt.issue).toBe('peer_not_sent')
  expect(f.action().phase).toBe('uncertain')
  expect(f.preview()).toMatchObject({ canApply:false, counts:{ held:1 } })
})

it('requires the signed result for an erased dispatched write after restart', async () => {
  const f = claim()
  f.reserve()
  f.begin()
  const proof = f.proof()
  f.reset()
  // A stale preflight error cannot undo an already committed dispatch.
  f.operation.notExecuted(f.id)
  expect(f.action().phase).toBe('uncertain')
  await f.reopen()
  expect(f.action().phase).toBe('uncertain')
  expect(f.row()).toMatchObject({ dispatched:true, receipt:{ state:'unknown' } })
  expect(f.preview()).toMatchObject({ canApply:false, counts:{ held:2 } })
  expect(f.reserve).toThrow('peer_operation_conflict')
  expect(() => f.reconcile('invalid')).toThrow()
  expect(f.action().phase).toBe('uncertain')
  expect(f.reconcile(proof)).toMatchObject({ state:'accepted' })
  await f.reopen()
  expect(f.action().phase).toBe('complete')
  expect(f.action().args).toBeUndefined()
  expect(f.action().receipt).toBeUndefined()
  expect(f.preview()).toMatchObject({ canApply:true, counts:{ held:0 } })
})

it('does not reopen a verified erased outcome when the gate reports a late timeout', () => {
  const f = claim()
  f.reserve()
  f.begin()
  f.reset()
  f.reconcile(f.proof())
  expect(f.action().phase).toBe('complete')
  f.operation.complete(f.id, { success:false, permission:'uncertain', contentItems:[] })
  expect(f.action().phase).toBe('complete')
  f.operation.uncertain(f.id)
  expect(f.action().phase).toBe('complete')
  f.operation.notExecuted(f.id)
  expect(f.action().phase).toBe('complete')
  expect(f.preview().canApply).toBe(true)
})

it.each([undefined, null])('keeps damaged dispatched args (%s) on hold without preventing startup', async args => {
  const f = claim()
  f.reserve()
  f.begin()
  f.reconcile(f.proof())
  f.host.store.put('chat-permission', f.id, { ...f.action(), phase:args === null ? 'uncertain' : 'executing', args })
  await f.reopen()
  expect(f.action()).toMatchObject({ phase:'uncertain', remoteDispatch:'started' })
  expect(f.action().args).toBe(args)
  expect(f.row()?.receipt.state).toBe('accepted')
  expect(f.reserve).toThrow('peer_operation_conflict')
  const plan = f.preview()
  expect(plan).toMatchObject({ canApply:false, counts:{ held:1 } })
  await expect(f.migrate(plan.fingerprint)).rejects.toThrow('reconcile effects')
})

it.each([false, true])('advertises a paused receiver across maintenance and restart, initially paused = %s', async paused => {
  const f = fixture()
  const { conversation } = f
  const link:SharedSessions = { owner, selection:selected(f.host, owner, [conversation], false),
    grant:{ id:randomUUID(), name:'Desk', fingerprint:'1234567890ABCDEF', port:4337, count:1, controller:'Studio',
      expiresAt:Date.now()+3600000, connectBy:Date.now()+1000, scopes:{ send:true, stop:true, agent:true, history:false },
      state:'active', conversations:[conversation] } }
  const view = () => transcript(f.host, link, conversation)
  const schema = () => f.host.store.db.prepare('PRAGMA user_version').get()?.user_version
  const original = schema()
  expect(view().canSend).toBe(true)
  if (paused) f.host.pause(true)
  const operationId = randomUUID()
  await deploymentMaintenance(f.host, { action:'prepare', operationId, expectedRevision:f.host.settings.current().revision })
  expect(view()).toMatchObject({ canSend:false, sendIssue:'peer_busy' })
  await f.reopen()
  expect(view()).toMatchObject({ canSend:false, sendIssue:'peer_busy' })
  const command = { action:'send' as const, conversation, operationId:randomUUID(), text:'outdated client' }
  const apply = () => f.host.peers.receipts.apply(link, command, false, publicIdentity(f.responder))
  const refused = await apply()
  expect(refused).toMatchObject({ state:'rejected', issue:'peer_busy' })
  expect(await deploymentMaintenance(f.host, { action:'finish', operationId })).toMatchObject({ resumed:!paused })
  expect(view().canSend).toBe(!paused)
  if (paused) f.host.pause(false)
  expect(view().canSend).toBe(true)
  expect(await apply()).toEqual(refused)
  expect(view().messages).toEqual([])
  expect(schema()).toBe(original)
})
