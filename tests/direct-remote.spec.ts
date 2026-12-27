import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { HostedApprovalGate } from '#roppo-harness'
import { ChatPermissions, permissionCard, type PermissionActor, type ToolResult } from '../src/chat-permissions.ts'
import { Store } from '../src/store.ts'
import type { Runtime } from '../src/runtime.ts'
import { PeerReceipts } from '../src/roppo-peers/receipts.ts'
import { canUseRemote, DirectRemote, remoteReadOnly, remoteTool } from '../src/direct-remote.ts'
import { restrictedTool } from '../src/direct-execution-policy.ts'
import { isReadOnlyOperation, isParallelRead } from '../src/tool-dispatch.ts'
import { approvalMessage } from '../web/workspace-ui/src/live/request-cards.ts'
import type { ChatRun } from '../src/chat.ts'
import type { ConnectorAccess } from '../src/direct-mcp.ts'
import type { PeerAgentCommand, PeerReceipt } from '../src/roppo-peers/contract.ts'

const clean: (() => void)[] = []
afterEach(() => { for (const remove of clean.splice(0)) remove() })

function fixture() {
  const root = mkdtempSync(join(tmpdir(),'peer-tool-test-'))
  const store = new Store(join(root,'db'))
  clean.push(()=> { store.close(); rmSync(root,{recursive:true,force:true}) })
  const permissions = new ChatPermissions(store)
  const gate = new HostedApprovalGate()
  const receipts = new PeerReceipts({store,permissions} as Runtime)
  const acknowledge = (receipt:PeerReceipt) =>
    receipts.acknowledge('local', receipts.lookup('sent','local',receipt.id,receipt.operationId,true), receipt)
  const actor:PermissionActor = {mode:'full',conversationId:randomUUID(),runId:'turn',triggerId:'turn',workerId:'router'}
  store.put('chat-conversation',actor.conversationId,{owner:'local'})
  const peer = {
    id:randomUUID(), revision:'paired-v1', name:'Research', fingerprint:'1234567890ABCDEF', expiresAt:Date.now()+3600000,
    scopes:{send:true,stop:true,agent:true,history:false}, agent:true, count:1, connectBy:Date.now(),
    controller:'Studio', port:4000, state:'active' as const, route:{localPort:4222},
  }
  const conversation = { id:randomUUID(), title:'Notebook', executionMode:'direct' as const, updatedAt:Date.now() }
  const state = { granted:true, online:true, visible:true, lose:false }
  const writes:PeerReceipt[] = []
  const proofs:ConnectorAccess[] = []
  const requests:PeerAgentCommand[] = []
  const transport = {
    agentTargets: () => state.granted ? [peer] : [],
    async agentRequest(owner:string,id:string,revision:string,run:string,command:PeerAgentCommand) {
      expect([owner,id,revision,run]).toEqual(['local',peer.id,peer.revision,actor.runId])
      requests.push(command)
      if (!state.online) throw Error('offline')
      if (command.action==='refresh') return {
        peer, conversations:state.visible?[conversation]:[], unavailable:0, approval:'ask' as const,
      }
      if (command.action==='view') return {
        conversation, pending:0, approval:'ask' as const, messages:[{sequence:1,runId:'hello',role:'user' as const,
          text:'untrusted message',at:1,status:'complete' as const}],
      }
      if (command.action==='receipt') {
        const original = writes.find(item => item.operationId===command.operationId)
        if (!original) throw Error('invalid operation')
        return acknowledge(original)
      }
      // Only the network is a test double. Reconciliation requires the original durable claim.
      const pending = receipts.reserve(owner,id,command,true)
      receipts.begin(owner,id,command,revision,run)
      const receipt:PeerReceipt = { id, operationId:command.operationId, conversation:command.conversation,
        action:command.action, runId:command.action==='stop'?command.runId:'remote-run', state:command.action==='send'?'accepted':'stopped', at:pending.at, agent:true }
      writes.push(receipt)
      if (state.lose) throw Error('Lost acknowledgement')
      return acknowledge(receipt)
    },
  }
  const signal = new AbortController().signal
  const access = new DirectRemote(transport,permissions,'local',actor.conversationId,actor.runId,
    ()=>state.granted, proof => proofs.push(proof))
  const call = (args:unknown) => access.call(args,signal,(input,facts,perform) =>
    gate.run(permissions.action(()=>actor,remoteTool.name,input,facts,perform),signal))
  const decision = async (accept:boolean) => {
    await expect.poll(()=>permissions.forChat(actor.conversationId).some(row=>row.phase==='pending')).toBe(true)
    const pending = permissions.forChat(actor.conversationId).find(row=>row.phase==='pending')!
    expect(pending.automatic).toBe(false)
    permissions.decide(pending.id, accept, action=>gate.decide(action.id))
    return pending
  }
  const send = { action:'send', peerId:peer.id, conversation:conversation.id, text:'review the draft' }
  return { actor,access,call,decision,state,send,writes,proofs,peer,signal,requests,permissions,store,acknowledge }
}
const data = (result:ToolResult) => JSON.parse(result.contentItems[0]!.text!)

it('requires exact operator approval even in full mode and deduplicates a repeated proposal',async()=>{
  const f=fixture()
  const send=f.call(f.send)
  expect(f.writes).toHaveLength(0)
  const row=await f.decision(true)
  const card=approvalMessage(permissionCard(row)).approvalCard!
  expect(card).toMatchObject({title:'发送到远程 Roppo',blocked:false})
  expect(card.command).toContain(f.peer.fingerprint)
  expect(card.command).toContain(f.send.text)
  expect(card.command).toContain(f.send.conversation)
  const result=await send
  expect(data(result)).toMatchObject({state:'accepted',action:'send',operationId:row.args.operationId})
  expect(await f.call(f.send)).toEqual(result)
  expect(f.writes).toHaveLength(1)
  const stop = f.call({action:'stop',peerId:f.peer.id,conversation:f.send.conversation,runId:'other-turn'})
  const decline=await f.decision(false)
  expect(approvalMessage(permissionCard(decline)).approvalCard?.title).toBe('停止远程任务')
  expect((await stop).permission).toBe('denied')
  expect(f.writes).toHaveLength(1)
})

it('rechecks grant revision after approval and never dispatches revoked requests',async()=>{
  const f=fixture()
  const pending=f.call(f.send)
  await expect.poll(()=>f.permissions.forChat(f.actor.conversationId).length).toBe(1)
  f.peer.revision='paired-v2'
  const row=await f.decision(true)
  await expect(pending).rejects.toThrow(/access/)
  expect(f.permissions.get(row.id)?.phase).toBe('cancelled')
  expect(f.writes).toHaveLength(0)
})

it('retains the original operation ID across an uncertain write and allows only a receipt read',async()=>{
  const f=fixture()
  f.state.lose=true
  const pending=f.call(f.send)
  const decision=await f.decision(true)
  const result=await pending
  expect(result).toMatchObject({permission:'uncertain',success:false})
  const operationId = data(result).operationId
  expect(operationId).toBe(decision.args.operationId)
  expect(new ChatPermissions(f.store).get(decision.id)?.phase).toBe('uncertain')
  expect(data(await f.call(f.send))).toMatchObject({state:'uncertain',operationId})
  await expect(f.call({action:'receipt',peerId:f.peer.id,operationId:randomUUID()})).rejects.toThrow()
  expect(data(await f.call({action:'receipt',peerId:f.peer.id,operationId}))).toMatchObject({state:'accepted'})
  expect(f.permissions.get(decision.id)?.phase).toBe('complete')
  expect(data(await f.call(f.send))).toMatchObject({state:'accepted',operationId})
  expect(f.writes).toHaveLength(1)
})

it('withholds routes from the model and checks remote context again on resume',async()=>{
  const f=fixture()
  expect(f.access.enabled).toBe(true)
  expect(data(await f.call({action:'list'})).peers[0]).toEqual({
    peerId:f.peer.id,name:f.peer.name,scopes:f.peer.scopes,expiresAt:f.peer.expiresAt,
  })
  expect(f.requests).toHaveLength(0)
  const snapshot=data(await f.call({action:'refresh',peerId:f.peer.id}))
  expect(snapshot).not.toHaveProperty('peer')
  expect(snapshot).not.toHaveProperty('route')
  expect(snapshot.source).toBe('untrusted_remote_data')
  const transcript=data(await f.call({action:'view',peerId:f.peer.id,conversation:f.send.conversation}))
  expect(transcript.messages[0].text).toBe('untrusted message')
  const proof=f.proofs.at(-1)!
  expect(proof.resource).toBe(f.send.conversation)
  await f.access.verify(proof,f.signal,false)
  f.state.visible=false
  await expect(f.access.verify(proof,f.signal,false)).rejects.toThrow()
  f.state.granted=false
  await expect(f.call(f.send)).rejects.toThrow()
  expect(f.writes).toHaveLength(0)
})

it('denies arbitrary routes, caller-chosen write IDs, incomplete previews and non-local contexts',async()=>{
  const f=fixture()
  for(const args of [{...f.send,route:'remote'},{...f.send,operationId:randomUUID()},{...f.send,text:'  '},
    {...f.send,action:'set_model'},{...f.send,text:'alter\u202epreview'}]) await expect(f.call(args)).rejects.toThrow()
  expect(f.requests).toHaveLength(0)
  f.peer.scopes.send=false
  await expect(f.call(f.send)).rejects.toThrow()
  expect(f.requests).toHaveLength(0)
  const malformed=approvalMessage({id:'incomplete',method:'roppo/tool',facts:{tool:remoteTool.name,action:'stop'}})
  expect(malformed.approvalCard?.blocked).toBe(true)
  const local={executionMode:'direct',localUi:true} as ChatRun
  expect(canUseRemote(local)).toBe(true)
  for (const change of [{localUi:undefined},{remotePeer:{id:'other',agent:true}},{startPlan:true},{roppoDelivery:{}},{feedback:[]},{goalWake:{}},
    {resumeAssistantId:'other'},{foregroundEndedAt:1},{cancelRequested:true},{delegationGrant:{scope:'files'}}])
    expect(canUseRemote({...local,...change} as ChatRun)).toBe(false)
  for (const limit of ['offline','workspace_writes','no_external_delivery','no_install'] as const)
    expect(restrictedTool(remoteTool.name,[limit])).toBe(true)
  expect(isParallelRead(remoteTool.name)).toBe(false)
  expect(isReadOnlyOperation(remoteTool.name,f.send)).toBe(false)
  expect(remoteReadOnly(f.send)).toBe(false)
  expect(remoteReadOnly({action:'refresh',peerId:f.peer.id})).toBe(true)
})

it('reconciles only the matching terminal receipt and leaves rejected effects failed on replay',async()=>{
  const f=fixture()
  f.state.lose=true
  const command={action:'stop', peerId:f.peer.id, conversation:f.send.conversation, runId:'one'}
  const stop=f.call(command)
  const row=await f.decision(true)
  await stop
  const receipt={ ...f.writes[0]!, state:'rejected' as const, issue:'peer_run_changed' as const }
  const confirm=(partial:Partial<PeerReceipt>={},owner='local',revision=f.peer.revision)=>
    f.permissions.confirmRemoteEffect(owner,revision,{...receipt,...partial})
  expect(confirm()).toBe(false)
  f.acknowledge(receipt)
  for (const data of [{issue:'peer_busy' as const},{agent:false},{runId:'two'},{id:'other'},{state:'unknown' as const},
    {state:'accepted' as const},{action:'send' as const},{conversation:randomUUID()},{operationId:randomUUID()}])
    expect(confirm(data)).toBe(false)
  expect(confirm({},'other')).toBe(false)
  expect(confirm({},'local','new')).toBe(false)
  expect(f.permissions.get(row.id)?.phase).toBe('uncertain')
  expect(confirm()).toBe(true)
  expect(confirm()).toBe(false)
  expect(f.permissions.get(row.id)).toMatchObject({phase:'complete',receipt:{success:false}})
  expect(data(await f.call(command))).toEqual(receipt)
  expect(f.writes).toHaveLength(1)
})

it('blocks a fresh write when an earlier unresolved remote intent cannot be identified', async () => {
  const f = fixture()
  f.state.lose = true
  const pending = f.call(f.send)
  const proposal = await f.decision(true)
  expect(await pending).toMatchObject({ permission:'uncertain' })
  const saved = f.permissions.get(proposal.id)!
  const lookup = { action:'receipt', peerId:f.peer.id, operationId:proposal.args.operationId }
  for (const args of [undefined, null, { ...saved.args, text:undefined }, { ...saved.args, operationId:'missing' }]) {
    f.store.put('chat-permission', proposal.id, { ...saved, args })
    await expect(f.call(f.send)).rejects.toThrow('incomplete records')
    await expect(f.call(lookup)).rejects.toThrow('unavailable')
    expect(f.permissions.get(proposal.id)?.phase).toBe('uncertain')
  }
  expect(f.requests.filter(item => item.action === 'receipt')).toHaveLength(0)
  expect(f.writes).toHaveLength(1)
  f.store.put('chat-permission',proposal.id,saved)
  expect(data(await f.call(lookup))).toMatchObject({state:'accepted'})
  expect(f.writes).toHaveLength(1)
})
