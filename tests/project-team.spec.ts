import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'

const cleanup:Array<()=>Promise<void>>=[]
afterEach(async()=>{for(const dispose of cleanup.splice(0))await dispose()})
const owner='owner'
type Step=(r:ModelRequest)=>Promise<void>

function fixture(){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'project-team-')))
  const cwd=join(dir,'project')
  mkdirSync(cwd)
  const config=configSchema.parse({stateDir:join(dir,'state'),port:0,
    execution:{direct:{tools:['project_team']},router:{mode:'assessment'},workers:[]},
    work:{sandboxDriver:'disabled',network:false},sources:[{id:'local',kind:'local',cwd,
      allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  let step:Step|undefined, failure:unknown
  const model={async run(r:ModelRequest){
    const callback=step
    step=undefined
    if(!callback)throw Error('Unexpected model invocation')
    const threadId=r.threadId??randomUUID(),turnId=randomUUID()
    r.onThread?.(threadId)
    r.onTurn?.(turnId)
    try{await callback(r)}catch(error){failure=error;throw error}
    return {threadId,turnId,text:'Done'}
  }}
  let h=new Runtime(config,{model})
  cleanup.push(async()=>{await h.close();rmSync(dir,{recursive:true,force:true})})
  const create=(project=true)=>h.chat.create(owner,project?{cwd,sourceId:'local'}:undefined,'direct').id
  const invite=(members:string[],reviewers:string[]=[])=>{
    config.sources[0]!.projectTeam={id:'lab',owner,members,reviewers}
  }
  const send=async(id:string,callback:Step,text='Check the study')=>{
    step=callback
    failure=undefined
    const {runId}=h.chat.send(id,owner,{text,clientMessageId:randomUUID()})
    const end=Date.now()+8000
    do{
      await h.tick()
      const job=h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
      if(failure)throw failure
      if(job?.state==='failed')throw Error(String(job.error))
      if(job?.state==='done'){
        expect(step).toBeUndefined()
        return
      }
      await new Promise(resolve=>setTimeout(resolve,10))
    }while(Date.now()<end)
    throw Error('Project team turn timed out')
  }
  return {create,invite,send,config,
    named:()=>h.chat.createNamedRoppo(owner,{name:'Contributor',systemPrompt:''}).id,
    restart:async()=>{await h.close();h=new Runtime(config,{model})}}
}

const offered=(r:ModelRequest)=>r.tools?.find(t=>t.name==='project_team')
const invoke=(r:ModelRequest,action:string,args:object={})=>r.onTool!('project_team',{action,...args},randomUUID())
async function use(r:ModelRequest,action:string,args:object={}){
  const result=await invoke(r,action,args)
  if(!result.success)throw Error(result.contentItems[0]?.text)
  return JSON.parse(result.contentItems[0]!.text!)
}
async function absent(r:ModelRequest){
  expect(offered(r)).toBeUndefined()
  expect((await invoke(r,'task_list')).success).toBe(false)
}

it('requires unique member IDs and invited reviewers within a local absolute project',()=>{
  const actor=randomUUID()
  const team={id:'lab',owner,members:[actor]}
  const valid=(grant:object,source:object={})=>configSchema.safeParse({sources:[{
    id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator'],projectTeam:grant,...source,
  }]}).success
  expect(valid({...team,reviewers:[actor]})).toBe(true)
  for(const members of [[],[actor,actor],['name']])expect(valid({...team,members})).toBe(false)
  expect(valid({...team,reviewers:[randomUUID()]})).toBe(false)
  expect(valid(team,{cwd:'.'})).toBe(false)
  expect(valid(team,{kind:'remote'})).toBe(false)
})

it('keeps the tool off by default, outside invited projects and under explicit restrictions',async()=>{
  const {create,invite,send,config}=fixture()
  const member=create(),other=create(),personal=create(false)
  await send(member,absent)
  invite([member,personal])
  await send(other,absent)
  await send(personal,absent)
  await send(member,async r=>{
    expect(offered(r)).toBeDefined()
    expect(offered(r)?.description).toContain('no published methods or shared tasks')
    expect(JSON.stringify(offered(r))).not.toContain('knowledge_review')
    expect(await use(r,'knowledge_list',{limit:50})).toEqual({items:[]})
    expect(await use(r,'task_list',{limit:100})).toEqual({items:[]})
    expect((await invoke(r,'task_list',{limit:-1})).success).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(offered(r)))).toBeLessThanOrEqual(2048)
    expect(await use(r,'task_list')).toMatchObject({items:[]})
  })
  await send(member,absent,'No external delivery')
  config.execution.direct!.tools=['direct_read']
  await send(member,absent)
},20000)

it('shares only reviewed material on demand, across invited Roppos, project chats and restarts',async()=>{
  const {named,create,invite,send,restart}=fixture()
  const author=named(), reviewer=create(), reader=create()
  invite([author,reviewer,reader],[reviewer])
  const body='Pair by batch and compare paired changes.'
  const privateMarker='Unpublished calibration notes'
  const taskBody='Repeat the measurement twice.'
  let id='', task=''
  await send(author,async r=>{
    const pending=await use(r,'knowledge_propose',{kind:'skill',title:'Paired test',when:'Same batch',
      body,exception:'Unrelated samples',evidence:['report/repeat-2']})
    expect(pending.status).toBe('pending')
    id=pending.id
    const created=await use(r,'task_create',{title:'Check pairs',body:taskBody})
    expect(created).toMatchObject({actor:author,revision:1})
    task=created.id
  },privateMarker)
  await send(reader,async r=>{
    expect(await use(r,'knowledge_list')).toEqual({items:[]})
    expect((await invoke(r,'knowledge_read',{id,revision:1})).success).toBe(false)
    expect((await invoke(r,'knowledge_list',{view:'pending'})).success).toBe(false)
  })
  await send(reviewer,async r=>{
    expect(JSON.stringify(offered(r))).toContain('knowledge_review')
    expect(offered(r)?.description).toContain('top-level fields')
    expect(offered(r)?.description).toContain('decision=approve|reject')
    expect(Buffer.byteLength(JSON.stringify(offered(r)))).toBeLessThanOrEqual(2048)
    const {revision,digest}=await use(r,'knowledge_read',{id,revision:1})
    expect(await use(r,'knowledge_review',{id,revision,digest,decision:'approve'})).toMatchObject({status:'published'})
    expect(await use(r,'task_update',{id:task,revision:1,status:'checked'})).toMatchObject({actor:reviewer,revision:2})
  })
  await restart()
  await send(reader,async r=>{
    const wire=JSON.stringify([r.input,r.instructions,r.tools])
    expect(wire).not.toContain('Paired test')
    expect(wire).not.toContain('Check pairs')
    const list=await use(r,'knowledge_list')
    expect(list.items).toMatchObject([{id,revision:1,title:'Paired test'}])
    const tasks=await use(r,'task_list')
    expect(tasks.items).toMatchObject([{id:task,revision:2,status:'checked'}])
    for(const marker of [body,taskBody,privateMarker]){
      expect(wire).not.toContain(marker)
      expect(JSON.stringify([list,tasks])).not.toContain(marker)
    }
    const detail=await use(r,'knowledge_read',{id})
    expect(detail.body).toBe(body)
    expect(JSON.stringify(detail)).not.toContain(privateMarker)
    expect(await use(r,'task_read',{id:task})).toMatchObject({body:taskBody})
    const stale=await use(r,'task_update',{id:task,revision:1,status:'retest'})
    expect(stale).toMatchObject({revision:2,baseRevision:1,fields:['status'],conflict:expect.any(String)})
    const fork=await use(r,'task_fork',{id:task,conflict:stale.conflict})
    expect(fork).toMatchObject({revision:1,status:'retest',from:{id:task,revision:1,conflict:stale.conflict}})
    expect(await use(r,'task_read',{id:task})).toMatchObject({status:'checked',revision:2})
  })
},20000)

it('rechecks the live member, role, board identity and tool policy before each call',async()=>{
  const {create,invite,send,config}=fixture()
  const actor=create(),other=create()
  invite([actor,other],[actor])
  await send(actor,async r=>{
    expect(await use(r,'knowledge_list',{view:'pending'})).toEqual({items:[]})
    expect((await invoke(r,'task_create',{actor:other,title:'Spoofed'})).success).toBe(false)
    invite([actor,other])
    expect((await invoke(r,'knowledge_list',{view:'pending'})).success).toBe(false)
    invite([other])
    expect((await invoke(r,'task_create',{title:'Uninvited'})).success).toBe(false)
  })
  invite([actor,other])
  await send(actor,async r=>{
    expect(await use(r,'task_list')).toEqual({items:[]})
    config.sources[0]!.projectTeam!.id='other'
    expect((await invoke(r,'task_create',{title:'Stale board'})).success).toBe(false)
  })
  await send(actor,async r=>{
    expect(await use(r,'task_list')).toEqual({items:[]})
    config.execution.direct!.tools=['direct_read']
    expect((await invoke(r,'task_list')).success).toBe(false)
  })
},20000)
