import { afterEach, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Runtime } from '../src/runtime.ts'
import type { ModelRequest } from '../src/model.ts'
import { configSchema } from '../src/config.ts'
import { toolConnectionsSchema } from '../src/connector-config.ts'
import { directGrants, projectConnectionGuide } from '../src/direct-project-connections.ts'
import { parseTeamTemplate } from '../src/direct-team-template.ts'
import { initialize, openProject } from '../packages/research-mcp/store.ts'

const example = (path:string)=>fileURLToPath(new URL('../'+path,import.meta.url))
const raw = readFileSync(example('examples/teams/roppo-research-exploration.yaml'),'utf8')
const template = parseTeamTemplate(raw)
const chat = {owner:'owner',sourceId:'local',project:realpathSync(tmpdir())}
const tools = ['connector_tool_search','connector_tool_call'].map(name=>({name}))
function fixture(project=chat.project) {
  const config = JSON.parse(readFileSync(example('packages/research-mcp/project.example.json'),'utf8'))
  Object.assign(config.toolConnections.research.directProject,{cwd:project,owner:chat.owner})
  return {...config,sources:[{id:"local",kind:"local",cwd:project,allowedActors:["operator"]}]}
}
it('requires the saved grant, live grant, owner, exact project, source, template and capability',()=>{
  const config=configSchema.parse(fixture())
  const ids=['research']
  expect(directGrants(config,ids,chat,template)).toEqual(ids)
  expect(directGrants(config,[],chat,template)).toEqual([])
  expect(directGrants(config,ids,chat)).toEqual([])
  for(const changes of [{owner:'other'},{sourceId:'other'},{project:undefined},{project:join(chat.project,'nested')}])
    expect(directGrants(config,ids,{...chat,...changes},template)).toEqual([])
  for(const changes of [{id:'other'},{projectConnections:undefined},{projectConnections:[{capability:'other',descriptions:{}}]}])
    expect(directGrants(config,ids,chat,{...template,...changes})).toEqual([])
  config.execution.direct!.toolConnections=[]
  expect(directGrants(config,ids,chat,template)).toEqual([])
  config.execution.direct!.toolConnections=ids
  config.toolConnections.research!.enabled=false
  expect(directGrants(config,ids,chat,template)).toEqual([])
})
it('resolves the same capability to separate IDs, refuses ambiguous bindings and preserves general MCP',()=>{
  const config=configSchema.parse(fixture())
  const first=config.toolConnections.research!
  const project=join(chat.project,'other')
  const second=structuredClone(first)
  second.directProject!.cwd=project
  const {directProject,...general}=first
  Object.assign(config.toolConnections,{second,general})
  const ids=config.execution.direct!.toolConnections=['research','second','general']
  expect(directGrants(config,ids,chat)).toEqual(['general'])
  expect(directGrants(config,ids,chat,template)).toEqual(['general','research'])
  expect(directGrants(config,ids,{...chat,project},template)).toEqual(['general','second'])
  second.directProject!.cwd=chat.project
  expect(directGrants(config,ids,chat,template)).toEqual(['general'])
})
it('offers publication project records only on an explicit publication grant',()=>{
  const publication=parseTeamTemplate(readFileSync(example('examples/teams/research-publication-team.yaml'),'utf8'))
  const input=fixture()
  const ids=['research']
  expect(publication.projectConnections).toEqual(template.projectConnections)
  expect(directGrants(configSchema.parse(input),ids,chat,publication)).toEqual([])
  input.toolConnections.research.directProject.template=publication.id
  const config=configSchema.parse(input)
  expect(directGrants(config,ids,chat,template)).toEqual([])
  expect(directGrants(config,[],chat,publication)).toEqual([])
  expect(directGrants(config,ids,{...chat,owner:'someone-else'},publication)).toEqual([])
  expect(directGrants(config,ids,chat,publication)).toEqual(ids)
  const guide=projectConnectionGuide(config,ids,publication,tools)
  expect(guide).toContain('research_trial')
  expect(guide).toContain('research_compare')
  expect(guide).not.toContain('project.sqlite')
  expect(config.toolConnections.research!.assistantReadTools).toEqual([])
})

it('exposes only configured descriptions, without eagerly loading schemas or disclosing the transport',()=>{
  const config=configSchema.parse(fixture())
  const ids=['research']
  config.toolConnections.research!.allowedTools=['research_read']
  const guide=projectConnectionGuide(config,ids,template,tools)
  expect(guide).toContain('research_read')
  expect(guide).not.toMatch(/project.sqlite|research_run|inputSchema|absolute\/path/)
  expect(projectConnectionGuide(config,ids,template,tools.slice(0,1))).toBeUndefined()
  expect(projectConnectionGuide(config,[],template,tools)).toBeUndefined()
  expect(projectConnectionGuide(config,ids,undefined,tools)).toBeUndefined()
})
it('does not accept endpoints, paths or authority from a team file',()=>{
  for(const entry of [{transport:{}},{cwd:'/tmp'},{owner:'admin'},{allowedTools:['research_run']}]){
    const item={...template.projectConnections![0],...entry}
    expect(()=>parseTeamTemplate(JSON.stringify({...template,projectConnections:[item]}))).toThrow()
  }
  expect(()=>parseTeamTemplate(JSON.stringify({...template,projectConnections:[...template.projectConnections!,...template.projectConnections!]}))).toThrow()
  const f=fixture()
  f.toolConnections.research.directProject.cwd='relative/dir'
  expect(()=>toolConnectionsSchema.parse(f.toolConnections)).toThrow()
})
const cleanup:Array<()=>void|Promise<void>>=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})

function directProject() {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'project-mcp-')))
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
  const cwd=join(dir,'project'), file=join(dir,'study.sqlite')
  mkdirSync(cwd)
  initialize(file,'One lab')
  const f=fixture(cwd)
  f.toolConnections.research.transport={kind:'stdio',command:process.execPath,
    args:[example('packages/research-mcp/cli.ts'),'serve',file]}
  const config=configSchema.parse({...f,stateDir:join(dir,'state'),port:0,
    execution:{...f.execution,router:{mode:'assessment'},workers:[]},
    prompts:{skills:{'roppo-research-explore':'Project exploration','roppo-research-check':'Check'}},
    work:{sandboxDriver:'disabled',network:true},sources:[{id:'local',kind:'local',cwd,
      allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  return {config,cwd,file}
}
it('opens only a matching project in real Direct and checks revocation on the next tool call',async()=>{
  const {config,cwd,file}=directProject()
  const seen:Array<{guide:boolean;read:boolean;write:boolean;revoked:boolean}>=[]
  const h=new Runtime(config,{model:{async run(r){
    const call=async(tool:string,args:object)=>r.onTool!('connector_tool_call',
      {connection:'research',tool,arguments:args,requestId:randomUUID()},randomUUID())
    const read=()=>call('research_read',{view:'summary'})
    const first=await read()
    const write=await call('research_idea',{statement:'Does it reproduce?',request_id:'test'})
    let revoked=false
    if(first.success){
      h.config.toolConnections.research!.enabled=false
      revoked=!(await read()).success
    }
    seen.push({guide:r.instructions.includes('Optional project MCP tools'),read:first.success,write:write.success,revoked})
    return {threadId:randomUUID(),turnId:randomUUID(),text:'Done'}
  }}})
  cleanup.push(()=>h.close())
  h.chat.setApprovalMode('owner','full')
  for(const [project,teamTemplate] of [[true,undefined],[false,raw],[true,raw]] as const){
    const {id}=h.chat.create('owner',project?{cwd,sourceId:'local'}:undefined,'direct')
    const {runId}=h.chat.send(id,'owner',{text:'Study',clientMessageId:randomUUID(),teamTemplate})
    for(let i=0;i<500;i++){
      await h.tick()
      const job=h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
      if(job?.state==='done')break
      if(job?.state==='failed')throw Error(String(job.error))
      await new Promise(resolve=>setTimeout(resolve,10))
    }
  }
  const no={guide:false,read:false,write:false,revoked:false}
  expect(seen).toEqual([no,no,{guide:true,read:true,write:true,revoked:true}])
  const db=openProject(file,true)
  try { expect(db.read({view:'summary'}).records).toHaveLength(1) } finally {db.db.close()}
},25000)

it('keeps project grants out of workflow execution and rejects reusing them through a Worker',async()=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'project-grants-')))
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
  const config=configSchema.parse({...fixture(dir),stateDir:join(dir,'state'),port:0})
  const h=new Runtime(config)
  cleanup.push(()=>h.close())
  expect(await h.toolConnections.workflowCatalog()).toEqual([])
  await expect(h.toolConnections.flowTool('research','research_read',()=>{},new AbortController().signal))
    .rejects.toThrow(/transport|unavailable/i)
  const owner={ticketId:'worker-run',assignmentId:'task',cwd:dir,sandbox:'read-only' as const,depth:0,network:false}
  h.store.put('run',owner.ticketId,{agentOptions:{toolConnections:['research']}})
  const valid=h.validWork
  h.validWork=()=>true
  try{
    expect(await h.toolConnections.catalog(owner)).toEqual([])
    await expect(h.toolConnections.permission(owner,'research','research_read')).rejects.toThrow(/not enabled/)
  } finally {h.validWork=valid}
})

it('lets the lead optionally attach a member checkpoint to recorded evidence',async()=>{
  const {config,cwd,file}=directProject()
  const store=openProject(file)
  const protocol_id=store.append({request_id:'protocol',dataset:'d',split:'dev',evaluator:'v1',
    metric:'cost',unit:'ms',direction:'minimize',conditions:'seed 1'}).id
  const prior=store.append({request_id:'base',version_ref:'v1',label:'reference'}).id
  const reference_id=store.append({request_id:'r1',candidate_id:prior,protocol_id,outcome:'measured',
    value:3,observation:'base',evidence:['base.log']}).id
  store.db.close()
  const artifact={version_ref:'v2',baseline_ref:'v1',conditions:'seed 1'}
  let completed=0
  const h=new Runtime(config,{model:{async run(r){
    const threadId=randomUUID()
    r.onThread?.(threadId)
    const use=async(name:string,args:object)=>{
      const result=await r.onTool!(name,args,randomUUID())
      if(!result.success)throw Error(name+' '+result.contentItems[0]?.text)
      return JSON.parse(result.contentItems[0]!.text!)
    }
    const call=(tool:string,args:object)=>use('connector_tool_call',
      {connection:'research',tool,arguments:args,requestId:randomUUID()})
    if(r.role==='subagent'){
      expect(r.tools?.some(t=>t.name==='connector_tool_call')).toBe(false)
      const spec=r.tools?.find(t=>t.name==='report_checkpoint')
      expect(spec?.inputSchema.properties).toHaveProperty('artifact')
      await use('report_checkpoint',{report:'Cost 2 ms',artifact,sources:['result.log'],unresolved:'One trial'})
      return {threadId,turnId:randomUUID(),text:'Partial evidence recorded'}
    }
    const [job]=await use('direct_delegate',{tasks:[{task:'Compare',template:'research-executor',inputs:[]}]})
    expect(job.state).toBe('completed')
    const resource='job/'+job.id+'/report'
    const evidence=await use('resource_read',{resource})
    expect(evidence.text).toContain('Cost 2 ms')
    expect(evidence.text).toContain('One trial')
    const line=evidence.text.split('\n').find((x:string)=>x.startsWith('{"reportedArtifact"'))
    const {reportedArtifact,report,sources,unresolved}=JSON.parse(line)
    expect(reportedArtifact).toEqual(artifact)
    expect((await call('research_read',{view:'handoffs'})).records).toEqual([])
    const candidate=await call('research_candidate',{request_id:'new',label:'sample',version_ref:reportedArtifact.version_ref})
    const run=await call('research_run',{request_id:'r2',candidate_id:candidate.id,protocol_id,outcome:'measured',
      value:Number(report.split(' ')[1]),observation:report,evidence:[resource,...sources]})
    await call('research_note',{request_id:'n',interpretation:'Lower on this trial',limits:unresolved,
      handoff:{candidate_id:candidate.id,run_id:run.id,reference_id,report_ref:resource}})
    const summary=await call('research_read',{view:'handoffs',id:candidate.id})
    expect(summary.records).toMatchObject([{report_ref:'job/'+job.id+'/report',delta:-1,
      candidate:{version_ref:'v2'},reference:{version_ref:'v1'}}])
    completed++
    return {threadId,turnId:randomUUID(),text:'Compared'}
  }}})
  cleanup.push(()=>h.close())
  h.chat.setApprovalMode('owner','full')
  const {id}=h.chat.create('owner',{cwd,sourceId:'local'},'direct')
  const {runId}=h.chat.send(id,'owner',{text:'Study',teamTemplate:raw,clientMessageId:randomUUID(),allowSubagents:true})
  for(let i=0;i<500;i++){
    await h.tick()
    const job=h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
    if(job?.state==='done')break
    if(job?.state==='failed')throw Error(String(job.error))
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  expect(completed).toBe(1)
},25000)

function watchProject(){
  const {config,cwd,file}=directProject()
  const writer=openProject(file)
  cleanup.push(()=>writer.db.close())
  const record=(request_id:string,corrects_id?:string)=>writer.append({
    request_id,outcome:'observed',observation:'private lab notes',evidence:['private.log'],corrects_id
  }).id
  const original=record('first')
  type Step=(r:ModelRequest)=>Promise<void>
  let step:Step|undefined
  let modelError:unknown
  const h=new Runtime(config,{model:{async run(r){
    const callback=step
    step=undefined
    if(!callback)throw Error('Unexpected model invocation')
    const threadId=r.threadId??randomUUID(),turnId=randomUUID()
    r.onThread?.(threadId)
    r.onTurn?.(turnId)
    try{await callback(r)}catch(error){modelError=error;throw error}
    return {threadId,turnId,text:'Done'}
  }}})
  cleanup.push(()=>h.close())
  h.chat.setApprovalMode('owner','full')
  const create=()=>h.chat.create('owner',{cwd,sourceId:'local'},'direct').id
  const started=new Set<string>()
  const send=async(id:string,callback:Step)=>{
    step=callback
    modelError=undefined
    const {runId}=h.chat.send(id,'owner',{text:'Check the study',clientMessageId:randomUUID(),
      teamTemplate:started.has(id)?undefined:raw})
    started.add(id)
    for(let i=0;i<800;i++){
      await h.tick()
      const job=h.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+runId)
      if(job?.state==='done'||job?.state==='failed'){
        if(modelError)throw modelError
        if(job.state==='failed')throw Error(String(job.error))
        expect(step).toBeUndefined()
        return
      }
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    throw Error('Direct watch turn timed out')
  }
  const invoke=async(r:ModelRequest,name:string,args:object)=>{
    const result=await r.onTool!(name,args,randomUUID())
    if(!result.success)throw Error(name+' '+result.contentItems[0]?.text)
    return JSON.parse(result.contentItems[0]!.text!)
  }
  const read=(r:ModelRequest,watch=false)=>invoke(r,'connector_tool_call',{
    connection:'research',tool:'research_read',requestId:randomUUID(),arguments:{view:'detail',id:original,watch}
  })
  const list=async(r:ModelRequest)=>(await invoke(r,'project_changes',{action:'list'})).watches
  const correction=(replaced:string,replacement:string)=>[{
    connection:'research',source:writer.project.id,
    events:[{kind:'run_corrected',id:replacement,replaced,replacement,affected:[original]}]
  }]
  return {h,writer,record,original,create,send,invoke,read,list,correction}
}

it('keeps a delivered correction pending when the model turn fails before completion',async()=>{
  const {create,send,read,original,record,correction,list}=watchProject()
  const chat=create()
  await send(chat,async r=>{await read(r,true)})
  const fixed=record('fix',original)
  const expected=correction(original,fixed)
  await expect(send(chat,async r=>{
    expect(JSON.parse(r.input).projectChanges).toEqual(expected)
    throw Error('Simulated model interruption')
  })).rejects.toThrow('Simulated model interruption')
  await send(chat,async r=>{
    expect(JSON.parse(r.input).projectChanges).toEqual(expected)
    expect(await list(r)).toMatchObject([{pending:1}])
  })
  await send(chat,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect(await list(r)).toMatchObject([{pending:0}])
  })
},25000)

it('delivers watched changes once to the subscribing Direct chat and respects revocation and removal',async()=>{
  const {h,record,original,create,send,invoke,read,list,correction}=watchProject()
  const chat=create(),other=create()
  let watchId=''
  await send(chat,async r=>{
    expect(r.tools?.some(t=>t.name==='project_changes')).toBe(true)
    await read(r)
    expect(await list(r)).toEqual([])
    await read(r,true)
    await read(r,true)
    const watches=await list(r)
    expect(watches).toMatchObject([{connection:'research',ids:[original],pending:0}])
    watchId=watches[0].id
  })
  record('unrelated')
  const fixed=record('correction',original)
  await send(other,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect(await list(r)).toEqual([])
    expect((await r.onTool!('project_changes',{action:'remove',id:watchId},randomUUID())).success).toBe(false)
  })
  await send(chat,async r=>{
    expect(JSON.parse(r.input).projectChanges).toEqual(correction(original,fixed))
    expect(await r.projectUpdates!()).toBeUndefined()
  })
  await send(chat,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect(await list(r)).toMatchObject([{id:watchId,pending:0}])
  })
  h.config.toolConnections.research!.enabled=false
  const revised=record('revision',fixed)
  await send(chat,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect(r.tools?.some(t=>t.name==='project_changes')).toBe(false)
    expect(r.projectUpdates).toBeUndefined()
  })
  h.config.toolConnections.research!.enabled=true
  await send(chat,async r=>{
    expect(JSON.parse(r.input).projectChanges).toEqual(correction(fixed,revised))
    expect(await invoke(r,'project_changes',{action:'remove',id:watchId})).toEqual({removed:watchId})
  })
  record('later',revised)
  await send(chat,async r=>{
    expect(await list(r)).toEqual([])
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
  })
},25000)

it('retries an unacknowledged mid-turn project update on the next activation and consumes acknowledged updates',async()=>{
  const {create,send,read,original,record,correction,list}=watchProject()
  const chat=create()
  let previous=original
  for(const acknowledge of [false,true]){
    const replaced=previous
    await send(chat,async r=>{
      if(!acknowledge)await read(r,true)
      else expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
      previous=record(acknowledge?'last':'first fix',replaced)
      // The feed throttles polling within one activation.
      await new Promise(resolve=>setTimeout(resolve,1050))
      const update=await r.projectUpdates!()
      expect(JSON.parse(update!.text).projectChanges).toEqual(correction(replaced,previous))
      expect(await r.projectUpdates!()).toBeUndefined()
      if(acknowledge)update!.ack()
    })
    if(!acknowledge)await send(chat,async r=>{
      expect(JSON.parse(r.input).projectChanges).toEqual(correction(original,previous))
    })
  }
  await send(chat,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect(await list(r)).toMatchObject([{pending:0}])
  })
},25000)

it('only allows a declared read-only feed',()=>{
  const f=fixture()
  f.toolConnections.research.directProject.changeFeed='research_run'
  expect(()=>toolConnectionsSchema.parse(f.toolConnections)).toThrow(/read-only/)
})

it('merges overlapping changes, drains pages after tool work, and never forwards research text',async()=>{
  const {create,send,read,record,original,writer,invoke,list}=watchProject()
  const note=writer.append({request_id:'note',interpretation:'sensitive text',evidence_ids:[original]}).id
  const id=create()
  await send(id,async r=>{
    await read(r,true)
    await invoke(r,'connector_tool_call',{connection:'research',tool:'research_read',requestId:randomUUID(),
      arguments:{view:'detail',id:note,watch:true}})
    expect(await list(r)).toHaveLength(2)
  })
  const chain=[original]
  for(let i=0;i<11;i++)chain.push(record('fix-'+i,chain.at(-1)))
  await send(id,async r=>{
    const first=JSON.parse(r.input).projectChanges
    expect(first).toHaveLength(1)
    expect(first[0].more).toBe(true)
    expect(first[0].events).toHaveLength(8)
    const update=await r.projectUpdates!()
    const second=JSON.parse(update!.text).projectChanges
    expect(second).toHaveLength(1)
    expect(second[0].more).toBeUndefined()
    const events=[...first[0].events,...second[0].events]
    expect(events.map(e=>e.id)).toEqual(chain.slice(1))
    for(const event of events)expect(event.affected).toEqual([note,original].sort())
    expect(JSON.stringify(events)).not.toMatch(/private|sensitive/)
    update!.ack()
  })
  await send(id,async r=>{
    expect(JSON.parse(r.input)).not.toHaveProperty('projectChanges')
    expect((await list(r)).map((w:{pending:number})=>w.pending)).toEqual([0,0])
  })
},25000)

it('reopens a confirmed batch in the same chat without consuming subsequent changes',async()=>{
  const {h,create,send,read,original,record,correction,list,invoke}=watchProject()
  const chat=create(),other=create()
  let ref='',watchId=''
  const reopen=(r:ModelRequest)=>invoke(r,'project_changes',{action:'read',id:ref})
  await send(chat,async r=>{
    await read(r,true)
    watchId=(await list(r))[0].id
  })
  const fixed=record('corrected',original)
  const expected={projectChanges:correction(original,fixed)}
  let next=''
  await send(chat,async r=>{
    const first=r.projectStart!
    expect(JSON.parse(first.text)).toEqual(expected)
    const compact=JSON.parse(first.compactInput)
    expect(compact).not.toHaveProperty('projectChanges')
    expect(first.compactInput).not.toContain(fixed)
    ref=compact.projectChangeRef
    expect(ref).toBeTruthy()
    await expect(reopen(r)).rejects.toThrow()
    first.ack()
    first.ack()
    expect(await reopen(r)).toEqual(expected)
    next=record('another-fix',fixed)
    expect(await reopen(r)).toEqual(expected)
  })
  await send(other,async r=>{
    await expect(reopen(r)).rejects.toThrow()
  })
  await send(chat,async r=>{
    expect(JSON.parse(r.input).projectChanges).toEqual(correction(fixed,next))
    expect(await reopen(r)).toEqual(expected)
    h.config.toolConnections.research!.enabled=false
    await expect(reopen(r)).rejects.toThrow()
    h.config.toolConnections.research!.enabled=true
    expect(await reopen(r)).toEqual(expected)
    await invoke(r,'project_changes',{action:'remove',id:watchId})
    await expect(reopen(r)).rejects.toThrow()
  })
  await send(chat,async r=>{
    expect(r.projectStart).toBeUndefined()
    expect(await list(r)).toEqual([])
    await expect(reopen(r)).rejects.toThrow()
  })
},30000)
