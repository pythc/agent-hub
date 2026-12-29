import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { ChatPermissions } from '../src/chat-permissions.ts'
import { configSchema } from '../src/config.ts'
import { AppThreadEvidence } from '../src/connected-apps/thread-evidence.ts'
import { peerCheckpointId } from '../src/connector-records.ts'
import { putBook, readBook } from '../src/roppo-memory-store.ts'
import { key, saveReceipt, type Row } from '../src/roppo-peers/journal.ts'
import { Runtime } from '../src/runtime.ts'
import { applyScopeMigration, previewScopeMigration, rollbackScopeMigration } from '../src/scope-migration.ts'
import { stableDigest } from '../src/sources.ts'
import { DIRECT_CHAT_DB_SCHEMA, REMOTE_CHAT_DB_SCHEMA, Store, TEAM_RECOVERY_DB_SCHEMA } from '../src/store.ts'

const roots:string[]=[]
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
const owner='operator'
function fixture(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-scope-workbench-')))
  roots.push(root)
  const source=join(root,'source')
  mkdirSync(source)
  const config=configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
    execution:{router:{mode:'assessment'},workers:[]},
    sources:[{id:'local',kind:'local',cwd:source,allowedActors:[owner],sandbox:'workspace-write',workspace:{mode:'directory'}}]})
  const path=join(config.stateDir,'state.sqlite')
  const spec={operationId:randomUUID(),commands:[{action:'scope.put',operationId:'new',expectedRevision:0,
    scope:{id:'team',tenantId:'tenant',name:'Team',managers:[JSON.stringify(['local',owner])],
      workerIds:[],sourceIds:['local'],backendIds:['codex']}}]}
  function write(fn:(s:Store)=>void){
    const s=new Store(path)
    try{s.atomic(()=>fn(s))}finally{s.close()}
  }
  function records(){
    const db=new DatabaseSync(path,{readOnly:true})
    try{return db.prepare('SELECT rowid,kind,id,body FROM records ORDER BY rowid').all()}finally{db.close()}
  }
  const open=()=>new Runtime(config,{model:{async run(){throw Error('Unexpected model call')}}})
  return {source,path,open,write,records,preview:()=>previewScopeMigration(config,spec),
    apply:(fingerprint:string)=>applyScopeMigration(config,spec,fingerprint),
    rollback:()=>rollbackScopeMigration(config,spec.operationId)}
}

function receipt(direction:Row['direction'],state:Row['receipt']['state']):Row{
  const action=state==='stopped'||state==='unknown'&&direction==='received'?'stop':'send'
  const runId=action==='stop'||state==='accepted'?randomUUID():undefined
  const command={action,conversation:randomUUID(),operationId:randomUUID(),
    ...(action==='stop'?{runId}:{text:'private text'})}
  return {owner,direction,digest:stableDigest([command,false]),...(direction==='sent'&&{dispatched:true,revision:randomUUID()}),
    receipt:{id:randomUUID(),operationId:command.operationId,conversation:command.conversation,action,agent:false,state,at:Date.now(),runId,
      ...(state==='rejected'&&{issue:'peer_busy' as const})}}
}

it('preserves pinned and legacy branch operations through migration, rollback and restart',async()=>{
  const f=fixture()
  writeFileSync(join(f.source,'notes.md'),'original')
  const h=f.open()
  const seed=async()=>{
    const {id}=h.chat.create(owner,{cwd:f.source,sourceId:'local'},'direct')
    const cwd=await h.chat.prepareWorkbench(id,owner)
    const message={id:randomUUID(),conversationId:id,role:'user',runId:randomUUID(),text:'Review',sequence:1,createdAt:Date.now()}
    h.store.put('chat-message',message.id,message)
    putBook(h.store,id,{items:[],revision:3,floor:1})
    const point='m:'+message.id,operation=randomUUID(),legacyOperation=randomUUID()
    writeFileSync(join(cwd,'notes.md'),'selected')
    const saved=await h.chat.checkpointWorkspaces.save(id,owner,randomUUID(),()=>{},new AbortController().signal)
    const pin={point:saved.point,version:saved.version}
    writeFileSync(join(cwd,'notes.md'),'current')
    const branch=await h.chat.forkCheckpoint(id,owner,point,operation,pin)
    const legacy=await h.chat.forkCheckpoint(id,owner,point,legacyOperation)
    return {id,point,operation,legacyOperation,branch,legacy,pin}
  }
  const {id,point,operation,legacyOperation,branch,legacy,pin}=await seed().finally(()=>h.close())
  const before=f.records(),plan=f.preview()
  expect(plan.items.filter(item=>item.status!=='unchanged')).toEqual([])
  expect(plan.items.filter(item=>item.kind==='chat-workspace-snapshot')).toHaveLength(1)
  expect(plan.items.filter(item=>item.kind==='chat-workspace-fork')).toHaveLength(2)
  expect((await f.apply(plan.fingerprint)).phase).toBe('verified_paused')
  expect(f.records()).toEqual(expect.arrayContaining(before))
  expect(await f.rollback()).toMatchObject({requiresProgram:'schema-'+plan.schema+'-compatible'})
  expect(f.records()).toEqual(before)
  const restarted=f.open()
  try{
    const chat=restarted.chat
    expect(readBook(restarted.store,id)).toEqual({items:[],revision:3,floor:1})
    expect((await chat.forkCheckpoint(id,owner,point,operation,pin)).id).toBe(branch.id)
    expect((await chat.forkCheckpoint(id,owner,point,legacyOperation)).id).toBe(legacy.id)
    expect(readFileSync(join(await chat.prepareWorkbench(branch.id,owner),'notes.md'),'utf8')).toBe('selected')
    expect(readFileSync(join(await chat.prepareWorkbench(legacy.id,owner),'notes.md'),'utf8')).toBe('current')
    expect(()=>chat.checkpointOrigin(branch.id,'other')).toThrow()
    await expect(chat.forkCheckpoint(id,owner,point,operation)).rejects.toMatchObject({code:'checkpoint_conflict'})
  }finally{await restarted.close()}
},40000)

it.each([7,TEAM_RECOVERY_DB_SCHEMA,REMOTE_CHAT_DB_SCHEMA])('preserves peer authority and terminal receipts on schema %i',async schema=>{
  const f=fixture(),sent=receipt('sent','accepted'),incoming=receipt('received','accepted')
  const peer=sent.receipt.id,grant=incoming.receipt.id
  f.write(s=>{
    // Pairing from the device settings need not have created a local Direct turn yet.
    if(schema===7)s.db.exec('PRAGMA user_version=7')
    else s.requireTeamRecoverySchema()
    s.put('settings','roppo-peer-epoch',randomUUID())
    s.put('roppo-peer-link',stableDigest([owner,peer]),{owner,binding:'private-binding',generation:sent.revision,device:{id:peer,state:'active'}})
    s.put('roppo-peer-grant',grant,{owner,binding:'private-binding',grant:{id:grant,state:'revoked',conversations:[incoming.receipt.conversation]}})
    if(schema>=DIRECT_CHAT_DB_SCHEMA)s.put('chat-permission','proposal',{tool:'roppo_remote',phase:'pending',automatic:false})
    saveReceipt(s,sent)
    saveReceipt(s,receipt('sent','stopped'))
    saveReceipt(s,receipt('received','rejected'))
    if(schema===REMOTE_CHAT_DB_SCHEMA){
      s.requireRemoteChatSchema()
      s.put('chat-run',incoming.receipt.runId!,{id:incoming.receipt.runId,conversationId:incoming.receipt.conversation,remotePeer:{id:grant,agent:false}})
      saveReceipt(s,incoming)
    }
  })
  const before=f.records(),plan=f.preview()
  expect(before.some(row=>row.id===peerCheckpointId)).toBe(true)
  expect(plan).toMatchObject({schema,canApply:true,counts:{conflict:0,held:0,mapped:0},taskOwners:[]})
  expect(JSON.stringify(plan)).not.toContain('private-binding')
  expect(f.records()).toEqual(before)
  const result=await f.apply(plan.fingerprint)
  expect(result.phase).toBe('verified_paused')
  expect(await f.apply(plan.fingerprint)).toEqual(result)
  expect(f.records()).toEqual(expect.arrayContaining(before))
  expect(await f.rollback()).toMatchObject({phase:'rolled_back',requiresProgram:'schema-'+schema+'-compatible'})
  expect(f.records()).toEqual(before)
  expect(f.preview().fingerprint).toBe(plan.fingerprint)
})

it('keeps the Direct thread proof ledger intact so remote access is checked again on resume',async()=>{
  const f=fixture(),local=randomUUID(),thread=randomUUID(),remote=randomUUID()
  const proof={connection:'roppo-peer:'+randomUUID(),tool:'roppo_remote',revision:randomUUID(),resource:remote}
  const s=new Store(f.path)
  try{
    s.requireDirectChatSchema()
    s.put('chat-roppo-memory',local,{conversationId:local,items:[]})
    const evidence=new AppThreadEvidence(s)
    await evidence.resume(local,undefined,async()=>{})
    evidence.attach(thread)
    evidence.observe(proof)
  }finally{s.close()}
  const before=f.records(),plan=f.preview()
  expect(plan).toMatchObject({schema:DIRECT_CHAT_DB_SCHEMA,canApply:true})
  expect(JSON.stringify(plan)).not.toContain(remote)
  await f.apply(plan.fingerprint)
  const migrated=new Store(f.path)
  try{
    const checks:unknown[]=[]
    expect(await new AppThreadEvidence(migrated).resume(local,thread,async item=>{checks.push(item)})).toBe(true)
    expect(checks).toEqual([proof])
    expect(await new AppThreadEvidence(migrated).resume(local,thread,async()=>{throw Error('Revoked')})).toBe(false)
  }finally{migrated.close()}
  await f.rollback()
  expect(f.records()).toEqual(before)
})

it.each(['sent','received'] as const)('holds an unknown %s effect until confirmed and fences stale previews and rollback',async direction=>{
  const f=fixture(),row=receipt(direction,'unknown')
  const id=key(direction,owner,row.receipt.id,row.receipt.operationId)
  f.write(s=>saveReceipt(s,row))
  const before=f.records(),plan=f.preview()
  expect(plan.items.find(item=>item.id===id)).toMatchObject({status:'held',reason:'Reconcile in-flight external effects'})
  expect(plan.canApply).toBe(false)
  await expect(f.apply(plan.fingerprint)).rejects.toThrow('reconcile effects')
  expect(f.records()).toEqual(before)
  f.write(s=>saveReceipt(s,{...row,receipt:{...row.receipt,state:'rejected'}}))
  expect(f.preview().canApply).toBe(false)
  f.write(s=>saveReceipt(s,{...row,receipt:{...row.receipt,state:'rejected',issue:'peer_busy'}}))
  await expect(f.apply(plan.fingerprint)).rejects.toThrow('expired')
  const resolved=f.preview()
  expect(resolved.canApply).toBe(true)
  await f.apply(resolved.fingerprint)
  f.write(s=>saveReceipt(s,receipt('sent','accepted')))
  await expect(f.rollback()).rejects.toThrow('State advanced')
})

it('leaves unsent reservations for startup recovery and blocks unresolved remote approvals independently',async()=>{
  const f=fixture(),pending=receipt('sent','unknown')
  f.write(s=>{
    saveReceipt(s,{...pending,dispatched:false,revision:undefined})
    for(const phase of ['executing','uncertain'])s.put('chat-permission',phase,{id:phase,tool:'roppo_remote',phase})
  })
  const before=f.records(),plan=f.preview()
  expect(plan.counts).toMatchObject({held:3,conflict:0})
  await expect(f.apply(plan.fingerprint)).rejects.toThrow('reconcile effects')
  expect(f.records()).toEqual(before)
  f.write(s=>{
    new ChatPermissions(s)
    expect(s.list<Row>('roppo-peer-receipt')[0]?.receipt).toMatchObject({state:'rejected',issue:'peer_not_sent'})
  })
  const recovered=f.preview()
  expect(recovered.items.filter(item=>item.status==='held').map(item=>item.id)).toEqual(['executing','uncertain'])
  await expect(f.apply(recovered.fingerprint)).rejects.toThrow('reconcile effects')
})

it('does not accept undocumented peer or snapshot kinds and treats missing receipt state as unresolved',async()=>{
  const f=fixture()
  f.write(s=>{
    s.put('roppo-peer-receipt','incomplete',{direction:'sent',receipt:{}})
    s.put('roppo-peer-extension','other',{})
    s.put('chat-workspace-external','plugin',{})
    s.put('direct-app-extension','plugin',{})
  })
  const plan=f.preview()
  expect(plan.counts).toMatchObject({held:1,conflict:3})
  expect(plan.canApply).toBe(false)
  await expect(f.apply(plan.fingerprint)).rejects.toThrow('conflicting')
})

it('keeps a positive peer result without its run and a mismatched key out of the settled set',async()=>{
  const f=fixture(),sent=receipt('sent','accepted'),received=receipt('received','stopped')
  f.write(store=>{
    for(const row of [sent,received]){
      const recordId=key(row.direction,row.owner,row.receipt.id,row.receipt.operationId)
      store.put('roppo-peer-receipt',recordId,{...row,receipt:{...row.receipt,runId:undefined}})
    }
    store.put('roppo-peer-receipt','other-operation',sent)
  })
  const plan=f.preview()
  expect(plan.counts).toMatchObject({held:3,conflict:0})
  expect(plan.canApply).toBe(false)
  await expect(f.apply(plan.fingerprint)).rejects.toThrow('reconcile effects')
})
