import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { Store } from '../src/store.ts'
import { WorkManager, type WorkOwner } from '../src/work.ts'

async function call(r:ModelRequest,name:string,args:object){
  const result=await r.onTool!(name,args,randomUUID())
  if(!result.success)throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}

// Only inference is stubbed. Use the actual Direct tool surface, work files,
// child lifecycle, grants, and approval mode on a disposable project.
async function runChat(perform:(request:ModelRequest)=>Promise<string>){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-progress-')))
  const cwd=join(root,'project')
  mkdirSync(cwd)
  const config=configSchema.parse({
    stateDir:join(root,'state'),port:0,
    execution:{router:{mode:'assessment'},workers:[]},
    work:{sandboxDriver:'disabled',network:true},
    sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]
  })
  let error:unknown
  const hub=new Runtime(config,{model:{async run(request){
    const threadId=request.threadId??randomUUID()
    request.onThread?.(threadId)
    try{return {threadId,turnId:randomUUID(),text:await perform(request)}}
    catch(e){error??=e;throw e}
  }}})
  try{
    hub.chat.setApprovalMode('owner','full')
    const chat=hub.chat.create('owner',{cwd,sourceId:'local'},'direct')
    const {runId}=hub.chat.send(chat.id,'owner',{text:'Check the job',clientMessageId:randomUUID(),allowSubagents:true})
    const end=performance.now()+20000
    while(performance.now()<end){
      await hub.tick()
      if(error)throw error
      const job=hub.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
      if(job?.state==='done')return
      if(job?.state==='failed')throw Error(String(job.error))
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    throw Error('Direct progress test timed out')
  }finally{
    await hub.close()
    rmSync(root,{recursive:true,force:true})
  }
}

it('waits for a shell marker and a failed row without replaying the log or waking on old output',async()=>{
  let modelCalls=0
  await runChat(async r=>{
    modelCalls++
    const tool=r.tools!.find(t=>t.name==='job_control')!
    expect(Buffer.byteLength(JSON.stringify(tool))).toBeLessThanOrEqual(2048)
    const schema=JSON.stringify(tool.inputSchema)
    for(const name of ['targetRevision','sourceRevision','until','after','report'])
      expect(schema).toContain('"'+name+'"')
    // Explicit input gates make the early delivery test independent of CPU speed.
    const {id}=await call(r,'workspace_shell',{
      command:[
        "printf '%45000s\\n' private-log-value",
        "printf '%s\\n' READY",
        'IFS= read -r first',
        "printf '%s\\n' '{\"status\":\"measured\",\"id\":\"sample-1\"}' '{\"status\":\"failed\",\"id\":\"sample-2\"}'",
        'IFS= read -r second',
        "printf '%s\\n' READY",
      ].join('\n'),
      inputMode:'pipe',yieldMs:0
    })
    const wait=(until:string,after?:string,yieldMs=6000)=>call(r,'job_control',
      {id,action:'wait',until,yieldMs,...(after && {after})})
    const ready=await wait('text:READY')
    expect(ready).toMatchObject({id,state:'running',reason:'text',after:expect.any(String)})
    expect(JSON.stringify(ready)).not.toContain('private-log-value')
    expect(JSON.stringify(ready).length).toBeLessThan(1024)
    expect((await call(r,'job_control',{id,action:'read',offset:ready.offset,limit:5})).output).toBe('READY')
    await expect(wait('failure',ready.after,0)).rejects.toThrow(/cursor/i)
    await expect(wait('checkpoint',undefined,0)).rejects.toThrow(/checkpoint/i)
    const timeout=await wait('text:READY',ready.after,35)
    expect(timeout).toMatchObject({id,state:'running',reason:'timeout',after:expect.any(String)})
    await call(r,'job_control',{action:'input',id,text:'continue\n'})
    const failure=await wait('failure')
    expect(failure).toMatchObject({id,state:'running',reason:'failure',after:expect.any(String)})
    expect(JSON.stringify(failure).length).toBeLessThan(1024)
    expect(JSON.stringify(failure)).not.toContain('private-log-value')
    await call(r,'job_control',{action:'input',id,text:'finish\n'})
    expect(await call(r,'job_control',{action:'wait',id,yieldMs:6000})).toMatchObject({id,state:'completed'})
    expect(await wait('text:READY',timeout.after,0)).toMatchObject({id,state:'completed',reason:'text',count:1})
    expect(await wait('failure',failure.after,0)).toMatchObject({state:'completed',reason:'completed'})
    return 'Complete'
  })
  expect(modelCalls).toBe(1)
},30000)

it('returns a readable report checkpoint while its child is still working',async()=>{
  let release!:()=>void,started=false,checked=false
  const gate=new Promise<void>(resolve=>{release=resolve})
  let advance!:()=>void
  const second=new Promise<void>(resolve=>{advance=resolve})
  try{
    await runChat(async r=>{
      if(r.role==='subagent'){
        await call(r,'report_checkpoint',{report:'Preliminary result on slice one',sources:['test log 1']})
        await second
        await call(r,'report_checkpoint',{report:'Later result on slice two',sources:['test log 2']})
        await gate
        return 'Complete'
      }
      if(started)return 'Joined'
      started=true
      const [job]=await call(r,'direct_delegate',{background:true,tasks:[{task:'record a finding',files:[],workKey:'study',stepBudget:12}]})
      try{
        const notice=await call(r,'job_control',{id:job.id,action:'wait',until:'checkpoint',yieldMs:6000})
        expect(notice).toMatchObject({id:job.id,state:'running',reason:'checkpoint',after:expect.any(String)})
        const page=await call(r,'job_control',{action:'report',id:job.id})
        expect(page.result.text).toContain('Preliminary result on slice one')
        const again=await call(r,'job_control',{id:job.id,action:'wait',until:'checkpoint',after:notice.after,yieldMs:35})
        expect(again).toMatchObject({state:'running',reason:'timeout'})
        advance()
        const newer=await call(r,'job_control',{id:job.id,action:'wait',until:'checkpoint',after:notice.after,yieldMs:6000})
        expect(newer).toMatchObject({state:'running',reason:'checkpoint',revision:2,first:2,count:1})
        const pinned=await call(r,'job_control',{action:'report',id:job.id,after:notice.after})
        expect(pinned.result.text).toEqual(page.result.text)
        const latest=await call(r,'job_control',{action:'report',id:job.id,after:newer.after})
        expect(latest.result.text).toContain('Later result on slice two')
        checked=true
      }finally{advance();release()}
      return 'Observed'
    })
  }finally{advance();release()}
  expect(checked).toBe(true)
},30000)

it('rechecks ownership and access at delivery, releases cancelled waits, leaves completion for the parent',async()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-progress-cancel-')))
  const config=configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled',network:true},
    sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
  const store=new Store(join(config.stateDir,'state.sqlite'))
  const wakes:string[]=[]
  const manager=new WorkManager(store,config,{valid:()=>true,wake:item=>{wakes.push(item.id)},
    agent:(_,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true}))})
  const owner:WorkOwner={ticketId:'owner',assignmentId:'turn',cwd:root,sandbox:'workspace-write',depth:0}
  try{
    const {id}=await manager.agent(owner,'child','job')
    const controller=new AbortController()
    const allow=async()=>{}
    await expect(manager.waitProgress({...owner,ticketId:'stranger'},id,'checkpoint',undefined,0,controller.signal,allow))
      .rejects.toThrow(/outside/i)
    const cancelled=manager.waitProgress(owner,id,'checkpoint',undefined,6000,controller.signal,allow)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({name:'AbortError'})
    expect(manager.agentItem(owner,id).state).toBe('running')

    const live=new AbortController()
    const revoked=manager.waitProgress(owner,id,'checkpoint',undefined,6000,live.signal,async()=>{throw Error('revoked')})
    const current=manager.agentItem(owner,id)
    store.put('work',id,{...current,reportCheckpoints:[{id:'1',report:'private'}]})
    await expect(revoked).rejects.toThrow('revoked')
    const note=await manager.waitProgress(owner,id,'checkpoint',undefined,0,live.signal,allow)
    expect(note.reason).toBe('checkpoint')
    const stopped=manager.waitProgress(owner,id,'checkpoint',note.after,6000,live.signal,allow)
    await manager.stop(owner,id)
    expect(await stopped).toMatchObject({id,reason:'cancelled',state:'cancelled'})
    await manager.tick()
    await manager.tick()
    expect(wakes).toEqual([id])
  }finally{
    await manager.close()
    store.close()
    rmSync(root,{recursive:true,force:true})
  }
})
