import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ConnectorManager } from '#roppo-harness'
import { afterEach, expect, it } from 'vitest'
import { officeConnection } from '../src/connected-apps/office-word.ts'
import { createSharedWord, queueSharedWord, sharedWord, sharedWordRecord, type SharedWord } from '../src/connected-apps/shared-word.ts'
import { HistoryCleanup, planChatHistory } from '../src/history-cleanup.ts'
import { RouterMemory } from '../src/router-memory.ts'
import type { RouterScopes } from '../src/router-scope.ts'
import type { Runtime } from '../src/runtime.ts'
import { Store } from '../src/store.ts'
import type { WorkOwner } from '../src/work.ts'

const close: (()=>void)[]=[]
afterEach(()=>{for(const fn of close.splice(0).reverse())fn()})
function temporaryRoot(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-shared-word-')))
  close.push(()=>rmSync(root,{recursive:true,force:true}))
  return root
}

it.skipIf(process.platform==='win32')('isolates concurrent private Office reads of the same relative path',async()=>{
  const root=temporaryRoot(),binary=join(root,'officecli')
  writeFileSync(binary,'#!/usr/bin/env node\n'+
    "const text=require('node:fs').readFileSync(process.argv[3]).subarray(4).toString()\n"+
    "console.log(JSON.stringify({success:true,data:{totalElements:1,elements:[{type:'paragraph',path:'/body/p[1]',text}]}}))",
    {mode:0o700})
  for(const id of ['A','B']){
    mkdirSync(join(root,id))
    writeFileSync(join(root,id,'data.docx'),Buffer.concat([Buffer.from('504b0304','hex'),Buffer.from(id)]))
  }
  const host={config:{officeCliPath:binary,stateDir:root},direct:{
    valid:()=>true,
    officeFileScope:(_:unknown,id:string)=>({conversation:{id:'chat'},cwd:join(root,id),writable:true}),
  }} as unknown as Runtime
  const manager=new ConnectorManager()
  manager.register(officeConnection(host,{assignmentId:'run',cwd:root} as WorkOwner,'owner','word')!)
  const reader=manager.bind('owner',[{connection:'office-word',tool:'word_read'}]).tools[0]!
  const read=(taskId:string)=>reader.execute({filePath:'data.docx'},{
    principal:'owner',runId:'run',taskId,callId:randomUUID(),operationId:randomUUID(),signal:new AbortController().signal,
  })
  for(const order of [['A','B'],['B','A']]){
    expect(await Promise.all(order.map(read))).toMatchObject(order.map(text=>({
      blocks:[{text}],revision:createHash('sha256').update(readFileSync(join(root,text,'data.docx'))).digest('hex'),
    })))
  }
})

function history(){
  const root=temporaryRoot(),store=new Store(join(root,'state.sqlite'))
  close.push(()=>store.close())
  const host={store,config:{stateDir:root}} as unknown as Runtime
  const cleanup=new HistoryCleanup(store,root)
  for(const id of ['one','two'])store.put('chat-conversation',id,{id,owner:'owner',executionMode:'direct'})
  const create=(id:string)=>createSharedWord(host,id,'notes.docx',Buffer.from(id),()=>{})
  const plan=()=>planChatHistory(store,root,'account','reset',1,['one'])
  const process=(worker=cleanup)=>worker.process({async run(){throw Error('no model needed')}},async()=>true)
  return {root,store,host,cleanup,create,plan,process}
}

it('fences shared Word copies and waits for active edits and creates before verifying cleanup',async()=>{
  const {root,host,cleanup,create,plan,process}=history()
  const path=await create('one'),other=await create('two')
  const original=join(root,'notes.docx')
  writeFileSync(original,'original')
  let release!:()=>void
  const pending=new Promise<void>(resolve=>{release=resolve})
  const edit=queueSharedWord(path,()=>pending,()=>{})
  const creating=expect(create('one')).rejects.toThrow('cleared')
  const selected=plan()
  expect(selected.files).toContain(dirname(path))
  cleanup.apply(selected)
  expect(sharedWord(host,'one',path)).toBeUndefined()
  await process()
  expect(cleanup.receipts()[0]).toMatchObject({status:'processing',phase:'quiescing'})
  expect(existsSync(path)).toBe(true)
  release()
  await Promise.all([edit,creating])
  await process()
  expect(cleanup.receipts()[0]).toMatchObject({status:'completed',local:'verified'})
  expect(existsSync(dirname(path))).toBe(false)
  expect(readFileSync(other,'utf8')).toBe('two')
  expect(readFileSync(original,'utf8')).toBe('original')
})

it('rechecks old verified history plans that omitted shared Word directories',async()=>{
  const {store,root,cleanup,create,plan,process}=history()
  const path=await create('one')
  const oldFile=join(root,'jobs','reused.output')
  const old={...plan(),files:[oldFile]}
  cleanup.apply(old)
  store.put('history-cleanup',old.id,{...cleanup.receipts()[0],status:'completed',phase:'verified',local:'verified',nativeDone:['old']})
  mkdirSync(dirname(oldFile),{recursive:true})
  writeFileSync(oldFile,'newer data')
  const reopened=new HistoryCleanup(store,root)
  expect(reopened.receipts()[0]).toMatchObject({status:'processing',nativeDone:['old']})
  await process(reopened)
  expect(existsSync(path)).toBe(false)
  expect(readFileSync(oldFile,'utf8')).toBe('newer data')
  expect(new HistoryCleanup(store,root).receipts()[0]).toMatchObject({status:'completed',local:'verified'})
})

it('records pending ownership before writing bytes and preserves it if rollback cannot remove the copy',async()=>{
  const {store,host,root,plan,process}=history()
  let path=''
  store.recordObservers.set(sharedWordRecord,(_id,row:SharedWord)=>{
    if(row.state==='pending'&&!path){
      path=row.path
      expect(existsSync(path)).toBe(false)
    }
  })
  await expect(createSharedWord(host,'one','notes.docx',Buffer.from('one'),()=>{
    expect(readFileSync(path,'utf8')).toBe('one')
    expect(sharedWord(host,'one',path)).toBeUndefined()
    writeFileSync(join(dirname(path),'unrelated'),'other')
    throw Error('aborted')
  })).rejects.toThrow('unrecognized files')
  expect(store.list(sharedWordRecord)).toMatchObject([{path,state:'pending'}])
  expect(sharedWord(host,'one',path)).toBeUndefined()
  rmSync(join(dirname(path),'unrelated'))
  const restarted=new HistoryCleanup(store,root)
  restarted.apply(plan())
  await process(restarted)
  expect(restarted.receipts()[0]).toMatchObject({status:'completed',local:'verified'})
  expect(existsSync(path)).toBe(false)
})

it.each([false,true])('replays a newer revocation over a database predating a shared Word copy (directory present %s)',async present=>{
  const {store,root,create,process}=history()
  const scopes={bindings:()=>[]} as unknown as RouterScopes
  const memory=new RouterMemory(store,scopes,root)
  const path=await create('one')
  memory.resetChat('owner',randomUUID(),['one'])
  if(!present)rmSync(dirname(path),{recursive:true})
  const older=new Store(join(root,'older.sqlite'))
  close.push(()=>older.close())
  const replay=new RouterMemory(older,scopes,root)
  await process(replay.cleanup)
  if(present){
    expect(replay.cleanup.receipts()[0]).toMatchObject({status:'processing',error:expect.stringContaining('missing shared Word record')})
    expect(readFileSync(path,'utf8')).toBe('one')
  }else{
    expect(replay.cleanup.receipts()[0]).toMatchObject({status:'completed',local:'verified'})
    expect(new HistoryCleanup(older,root).receipts()[0]?.status).toBe('completed')
  }
})

it('leaves another chat intact on a stale shared Word deletion plan',async()=>{
  const {cleanup,create,plan,process}=history()
  await create('one')
  const other=await create('two')
  cleanup.apply({...plan(),files:[dirname(other)]})
  await process()
  expect(cleanup.receipts()[0]).toMatchObject({status:'processing',phase:'files'})
  expect(readFileSync(other,'utf8')).toBe('two')
})

it('rechecks shared Word ownership after waiting for the active work to stop',async()=>{
  const {store,cleanup,create,plan}=history()
  const path=await create('one')
  cleanup.apply(plan())
  await cleanup.process({async run(){throw Error('no model needed')}},async()=>{
    store.put('chat-conversation','one',{id:'one',owner:'someone-else'})
    return true
  })
  expect(cleanup.receipts()[0]).toMatchObject({status:'processing',error:expect.stringContaining('ownership changed')})
  expect(readFileSync(path,'utf8')).toBe('one')
})

it('leaves unrecognized files intact if a shared Word directory is reused',async()=>{
  const {cleanup,create,plan,process}=history()
  const mine=await create('one')
  const unexpected=join(dirname(mine),'user.docx')
  writeFileSync(unexpected,'unrelated')
  cleanup.apply(plan())
  await process()
  expect(cleanup.receipts()[0]).toMatchObject({status:'processing',phase:'files'})
  expect(readFileSync(unexpected,'utf8')).toBe('unrelated')
})

it.skipIf(process.platform==='win32')('refuses a replaced shared Word storage root',async()=>{
  const {root,cleanup,create,plan,process}=history()
  const path=await create('one')
  cleanup.apply(plan())
  const managed=join(root,'shared-word'),moved=join(root,'moved')
  renameSync(managed,moved)
  symlinkSync(moved,managed,'dir')
  await process()
  expect(cleanup.receipts()[0]).toMatchObject({status:'processing',phase:'files'})
  expect(readFileSync(path,'utf8')).toBe('one')
})
