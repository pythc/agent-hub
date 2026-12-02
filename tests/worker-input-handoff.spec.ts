import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {Runtime} from '../src/runtime.ts'
import {configSchema} from '../src/config.ts'
import type {ChatRun} from '../src/chat.ts'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {it,expect,vi} from 'vitest'
import {ApiModel,type ThreadStore} from '../src/backends/api.ts'
import {apiBackendDefinition} from '../src/backend-config.ts'
import type {ModelRequest} from '../src/model.ts'

it('does not dispatch an obsolete provider call after the Worker input revision changes',async()=>{
 let acceptStaleResponse!:()=>void,receivedFirst!:()=>void
 const waitForStale=new Promise<void>(resolve=>{acceptStaleResponse=resolve})
 const firstReceived=new Promise<void>(resolve=>{receivedFirst=resolve})
 const prompts:string[]=[]
 const endpoint=createServer(async(req,res)=>{
  const chunks:Buffer[]=[]
  for await(const chunk of req)chunks.push(chunk)
  prompts.push(Buffer.concat(chunks).toString())
  const step=prompts.length
  if(step===1){receivedFirst();await waitForStale}
  const message=step<=2?{tool_calls:[{id:step===1?'obsolete':'current',type:'function',function:{name:'check_marker',arguments:'{}'}}]}:{content:'{"answer":"checked"}'}
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message,finish_reason:step<=2?'tool_calls':'stop'}]}))
 })
 await new Promise<void>(resolve=>endpoint.listen(0,'127.0.0.1',resolve))
 const url='http://127.0.0.1:'+(endpoint.address() as {port:number}).port+'/v1'
 const records=new Map<string,unknown>(),store:ThreadStore={get:<T>(k:string,id:string)=>structuredClone(records.get(k+':'+id)) as T|undefined,put:(k,id,value)=>{records.set(k+':'+id,structuredClone(value))}}
 const definition=apiBackendDefinition.parse({kind:'openai-chat',model:'fixture',baseUrl:url})
 let thread='',current=true,accepted=0
 const calls:string[]=[]
 const request:ModelRequest={role:'worker',managed:true,cwd:tmpdir(),input:'Check the first marker',instructions:'Use the named fixture tool.',schema:{type:'object'},
  workerInputState:()=>({current,attemptId:current?'current':'obsolete',dataRevision:current?2:1}),
  workerInputAccepted:()=>{accepted++},onThread:id=>{thread=id},
  tools:[{type:'function',name:'check_marker',description:'Check',inputSchema:{type:'object',additionalProperties:false}}],
  onTool:async(_name,_args,id)=>{calls.push(id);return {success:true,contentItems:[{type:'inputText',text:'checked'}]}},
 }
 try{
  const original=new ApiModel('fixture',definition,store,5000).run(request)
  const rejected=expect(original).rejects.toThrow(/input changed/)
  await firstReceived
  current=false;acceptStaleResponse()
  await rejected
  expect(calls).toEqual([])
  expect(accepted).toBe(0)
  current=true
  const resumed=await new ApiModel('fixture',definition,store,5000).run({...request,threadId:thread,input:'Check the corrected marker'})
  expect(resumed.threadId).toBe(thread)
  expect(calls).toEqual(['current'])
  expect(accepted).toBeGreaterThan(0)
  expect(prompts[1]).toContain('Check the corrected marker')
 }finally{acceptStaleResponse();endpoint.closeAllConnections();await new Promise<void>(resolve=>endpoint.close(()=>resolve()))}
})

it('keeps status nudges out of the API Worker and records a claimed clarification before any stale effect',async()=>{
 const root=mkdtempSync(join(tmpdir(),'api-live-input-'))
 let allowResponse!:()=>void,fixtureError:unknown,adopted:string|undefined
 const responseGate=new Promise<void>(resolve=>{allowResponse=resolve})
 const initial='Check the application window',change='Use the second window instead'
 const prompts:string[]=[]
 const server=createServer(async(req,res)=>{
  try{
   const chunks:Buffer[]=[]
   for await(const chunk of req)chunks.push(chunk)
   const wire=Buffer.concat(chunks).toString(),input=JSON.parse(wire)
   const task=input.tools?.some((t:{function:{name:string}})=>t.function.name==='superagent_desktop')
   if(!task)throw Error('Unexpected inference outside the real Worker')
   prompts.push(wire)
   const tool=(id:string,name:string,args:unknown)=>({tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}]})
   let message:object
   if(prompts.length===1){
    await responseGate
    message=tool('obsolete-window','superagent_desktop',{action:'get_window_state',arguments:{pid:123,window_id:123,include_screenshot:false},requestId:'window'})
   }else if(prompts.length===2){
    const text=String(input.messages.find((m:{content?:string})=>typeof m.content==='string'&&m.content.includes('chat_task_clarification'))?.content)
    const notice=JSON.parse(text.slice(text.indexOf('{')))
    expect(notice.resource).toMatch(/^chat-clarification\//)
    message=tool('claim-input','superagent_read',{resource:notice.resource})
   }else{
    const receipt=input.messages.find((m:{role:string;tool_call_id?:string})=>m.role==='tool'&&m.tool_call_id==='claim-input')
    const content=String(receipt?.content)
    expect(content).toContain(change)
    adopted=content.match(/"inputId"\s*:\s*"([^"]+)"/)?.[1]??JSON.parse(content).contentItems?.map((r:any)=>JSON.parse(r.text).inputId).find(Boolean)
    expect(adopted).toBeTruthy()
    message={content:JSON.stringify({state:'ready',summary:'Window checked',reply:'Window checked',question:null,askedBy:null,handbacks:[],decision:null,files:[],appliedChatInputs:[adopted]})}
   }
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message,finish_reason:'tool_calls'in message?'tool_calls':'stop'}]}))
  }catch(error){fixtureError=error;res.writeHead(400).end()}
 })
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
 let host:Runtime|undefined
 try{
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1'
  const h=host=new Runtime(configSchema.parse({stateDir:join(root,'state'),turnTimeoutMs:30000,watchdog:{enabled:false},
   work:{network:false,sandboxDriver:'disabled'},backends:{api:{kind:'openai-chat',model:'sample',baseUrl}},
   execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[{id:'builder',backend:'api'}]},
   sources:[{id:'local',kind:'local',cwd:root,workspace:{mode:'directory'},allowedActors:['operator']}]}))
  h.scopes.command({action:'scope.put',operationId:'scope',expectedRevision:0,scope:{id:'team',tenantId:'org',name:'Team',
   managers:[JSON.stringify(['local','operator'])],workerIds:['builder'],sourceIds:['local'],backendIds:['api']}})
  const chat=h.chat.create('owner'),send=(text:string,id=randomUUID())=>h.chat.send(chat.id,'owner',{text,clientMessageId:id,locale:'en'})
  const desktop=vi.spyOn(h.desktop,'call')
  const rerouted:string[]=[],threads:string[]=[]
  const native=h.model.run.bind(h.model)
  vi.spyOn(h.model,'run').mockImplementation(async r=>{
   if(r.role==='worker')return native({...r,onThread:id=>{threads.push(id);r.onThread?.(id)}})
   const threadId=r.threadId??randomUUID(),turnId=randomUUID()
   r.onThread?.(threadId);r.onTurn?.(turnId)
   const input=JSON.parse(r.input),text=input.trigger?.text
   if(input.kind==='user_message'){
    rerouted.push(text)
    const command=text===initial?{action:'assign',id:'builder',revision:0,requestId:'initial-assignment',text:initial}:
     {action:'send',ticketId:h.store.tickets.list()[0]!.id,requestId:'follow-'+input.trigger.id,revision:h.settings.current().revision,text}
    const receipt=await r.onTool!('worker_manage',command,randomUUID())
    if(!receipt.success)throw Error(JSON.stringify(receipt.contentItems))
   }
   return {threadId,turnId,text:JSON.stringify({reply:'Received.'})}
  })
  const until=(check:()=>void)=>vi.waitFor(async()=>{await h.tick();if(fixtureError)throw fixtureError;check()},{timeout:15000,interval:30})
  send(initial)
  await until(()=>expect(prompts).toHaveLength(1))
  const original=h.store.tickets.list()[0]!,assignment=original.assignments.at(-1)!.id
  for(const nudge of ['继续','please continue','接着做']){
   const msg=send(nudge)
   await until(()=>expect(h.store.get('router-result','router:'+msg.runId)).toBeDefined())
  }
  expect(rerouted).toEqual([initial])
  const key=randomUUID(),sent=send(change,key)
  expect(send(change,key).runId).toBe(sent.runId)
  const receipt=()=>h.store.get<ChatRun>('chat-run',sent.runId)?.workerReceipt
  await until(()=>expect(receipt()?.submittedAt).toBeDefined())
  expect(receipt()).toMatchObject({state:'offered',ticketId:original.id,assignmentId:assignment})
  allowResponse()
  await until(()=>expect(receipt()).toMatchObject({state:'read',readAt:expect.any(Number),appliedEventId:expect.any(String)}))
  expect(adopted).toBe(sent.runId)
  expect(prompts).toHaveLength(3)
  expect(threads).toEqual([expect.stringMatching(/^api:/)])
  expect(desktop).not.toHaveBeenCalled()
  const received=h.store.tickets.get(original.id)!.inputs.filter(i=>i.kind==='trigger'&&h.store.triggers.get(i.triggerId)?.text===change)
  expect(received).toEqual([expect.objectContaining({readAt:expect.anything(),deliveredTo:assignment})])
 }finally{allowResponse();await host?.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));rmSync(root,{recursive:true,force:true})}
},45000)
