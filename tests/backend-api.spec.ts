import {maxSubagents} from '../src/execution-limits.ts'
import {delegateTool} from '../src/direct-assistant-tools.ts'
import {withDirectToolSurface} from '../src/direct-tool-surface.ts'
import {channel} from 'node:diagnostics_channel'
import {createServer,type Server,type ServerResponse} from 'node:http'
import type {Socket} from 'node:net'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,it,expect} from 'vitest'
import {apiResponseError,imageInputRejected} from '../src/backends/api-errors.ts'
import {ApiModel,type ThreadStore} from '../src/backends/api.ts'
import {BackendRegistry} from '../src/backends/registry.ts'
import {backendDefinition,type ApiDefinition} from '../src/backend-config.ts'
import {stableDigest} from '../src/sources.ts'
import {configSchema} from '../src/config.ts'
import {Runtime} from '../src/runtime.ts'
import type {ModelRequest} from '../src/model.ts'
import {TransientModelError} from '../src/model.ts'
import {ContextBudgetExceeded,scopeBudget} from '../src/context-budget.ts'
import {routerReadSpec} from '../src/resources.ts'
const servers:Server[]=[],roots:string[]=[],hosts:Runtime[]=[]
afterEach(async()=>{for(const h of hosts.splice(0))await h.close();await Promise.all(servers.splice(0).map(s=>new Promise<void>(r=>{s.closeAllConnections();s.close(()=>r())})));for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});delete process.env.ROPPO_FIXTURE_KEY})
const kinds=['openai-chat','openai-responses','anthropic'] as const
type Kind=typeof kinds[number]
function memory():ThreadStore{const records=new Map<string,any>();return {get:(k,id)=>structuredClone(records.get(k+':'+id)),put:(k,id,v)=>{records.set(k+':'+id,structuredClone(v))}}}
async function server(fn:(body:any,url:string,headers:any)=>any){
 const requests:any[]=[],s=createServer(async(req,res)=>{try{let text='';for await(const chunk of req)text+=chunk;const body=JSON.parse(text);requests.push({path:req.url,body,headers:req.headers});const value=await fn(body,req.url!,req.headers);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value))}catch{res.writeHead(400,{'content-type':'application/json'});res.end('{"error":"fixture validation failed"}')}});servers.push(s)
 await new Promise<void>(r=>s.listen(0,'127.0.0.1',r));return {url:'http://127.0.0.1:'+(s.address() as any).port,requests}
}
function output(kind:Kind,text:string,calls:{id:string;name:string;args:any}[]=[]):any{
 if(kind==='openai-chat')return {choices:[{finish_reason:calls.length?'tool_calls':'stop',message:{role:'assistant',content:text||null,reasoning_content:'fixture reasoning',...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:JSON.stringify(c.args)}}))}:{})}}]}
 if(kind==='anthropic')return {stop_reason:calls.length?'tool_use':'end_turn',content:[...(text?[{type:'text',text}]:[]),...calls.map(c=>({type:'tool_use',id:c.id,name:c.name,input:c.args}))]}
 return {status:'completed',output:[{type:'reasoning',id:'rs-fixture-'+Math.random(),summary:[],encrypted_content:'opaque-fixture'},...(text?[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]:[]),...calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:JSON.stringify(c.args)}))]}
}
const definition=(kind:Kind,url:string,extra:any={}):ApiDefinition=>backendDefinition.parse({kind,baseUrl:url+'/v1',model:'fixture-model',requestTimeoutMs:3000,...extra}) as ApiDefinition
const schema={type:'object',additionalProperties:false,properties:{answer:{type:'string'}},required:['answer']}
const request=(extra:Partial<ModelRequest>={}):ModelRequest=>({cwd:tmpdir(),instructions:'Synthetic test',input:'read marker',schema,managed:true,tools:[{type:'function',name:'read_marker',description:'Read a synthetic marker',inputSchema:{type:'object',additionalProperties:false,properties:{path:{type:'string'}},required:['path']}}],...extra})
it.each(kinds)('%s restores evidence in a replacement with one reporting step and sends no tools',async kind=>{
 const fixture=await server(()=>output(kind,'Report from the retained evidence'))
 const model=new ApiModel('test',definition(kind,fixture.url),memory(),5000)
 let admissions=0
 const response=await model.run(request({directTurn:true,role:'subagent',schema:{},
   objective:{admit(){admissions++;return 'report'},closingEvidence:async()=>'Previous finding from paragraph 42'},
   onTool:async()=>{throw Error('A closing report cannot dispatch tools')},
 }))
 expect(admissions).toBe(1)
 expect(response.text).toBe('Report from the retained evidence')
 expect(fixture.requests).toHaveLength(1)
 expect(fixture.requests[0].body.tools ?? []).toEqual([])
 expect(JSON.stringify(fixture.requests[0].body)).toContain('Previous finding from paragraph 42')
})

it('retries a disconnected Direct inference using the same completed tool receipt',async()=>{
 const requests:string[]=[]
 const fixture=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk.toString()
  requests.push(body)
  if(requests.length===2){req.socket.destroy();return}
  const value=requests.length===1
   ?output('openai-responses','',[{id:'read-once',name:'read_marker',args:{path:'a'}}])
   :output('openai-responses','Restored from the same tool receipt')
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value))
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const {port}=fixture.address() as {port:number}
 const model=new ApiModel('test',definition('openai-responses','http://127.0.0.1:'+port),memory(),5000)
 let dispatched=0
 const result=await model.run(request({
  directTurn:true,role:'subagent',schema:{},
  onTool:async()=>{dispatched++;return {success:true,contentItems:[{type:'inputText',text:'Saved source'}]}},
 }))
 expect(result.text).toBe('Restored from the same tool receipt')
 expect(requests).toHaveLength(3)
 expect(requests[1]).toBe(requests[2])
 expect(dispatched).toBe(1)
})

async function rejectedAfterReceipt(status:number, options:{persistent?:boolean;retryAfter?:string;abort?:AbortController}={}) {
 const bodies:string[]=[]
 const fixture=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk.toString()
  bodies.push(body)
  if(bodies.length===2 || (bodies.length>2 && options.persistent)){
   if(options.retryAfter)res.setHeader('Retry-After',options.retryAfter)
   res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify({error:{code:'fixture_error'}}))
   return
  }
  const reply=bodies.length===1
    ?output('openai-responses','',[{id:'assignment',name:'direct_delegate',args:{}}])
    :output('openai-responses','Delivered from the existing assignment')
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(reply))
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const {port}=fixture.address() as {port:number}
 const audits:any[]=[]
 const store:ThreadStore={...memory(),audit:entry=>{audits.push(entry);options.abort?.abort(Error('Stopped on retry'))}}
 const model=new ApiModel('test',definition('openai-responses','http://127.0.0.1:'+port),store,12_000)
 const calls:string[]=[]
 const run=model.run(request({
  directTurn:true,role:'subagent',schema:{},signal:options.abort?.signal,
  tools:[{type:'function',name:'direct_delegate',description:'Assign once',inputSchema:{type:'object',properties:{},additionalProperties:false}}],
  onTool:async name=>{calls.push(name);return {success:true,contentItems:[{type:'inputText',text:'Completed job xyz'}]}},
 }))
 return {bodies,calls,audits,run}
}

it('resends only the rejected inference after HTTP 504 and never repeats the delegation',async()=>{
 const {bodies,calls,audits,run}=await rejectedAfterReceipt(504,{retryAfter:'1'})
 expect((await run).text).toContain('Delivered')
 expect(calls).toEqual(['direct_delegate'])
 expect(bodies).toHaveLength(3)
 expect(bodies[1]).toContain('Completed job xyz')
 expect(bodies[2]).toBe(bodies[1])
 expect(audits).toMatchObject([{type:'model.retry',scope:'inference',error:'HTTP 504'}])
 expect(audits[0].delayMs).toBeGreaterThanOrEqual(1000)
})

it.each([400,401,403,429,501])('does not retry an ineligible HTTP %i response after receipts',async status=>{
 const {bodies,calls,audits,run}=await rejectedAfterReceipt(status)
 await expect(run).rejects.toMatchObject({status})
 expect(bodies).toHaveLength(2)
 expect(calls).toHaveLength(1)
 expect(audits).toEqual([])
})

it('respects long Retry-After and preserves HTTP diagnostics without a turn restart',async()=>{
 const {bodies,calls,run}=await rejectedAfterReceipt(503,{retryAfter:'60'})
 await expect(run).rejects.toMatchObject({status:503,code:'fixture_error',retryScope:'inference',retryAfterMs:60_000})
 expect(bodies).toHaveLength(2)
 expect(calls).toHaveLength(1)
})

it('cancels a pending HTTP retry before issuing another request',async()=>{
 const {bodies,calls,run}=await rejectedAfterReceipt(502,{abort:new AbortController()})
 await expect(run).rejects.toThrow(/Stopped on retry/)
 expect(bodies).toHaveLength(2)
 expect(calls).toHaveLength(1)
})

it('bounds repeated 504 responses and prevents a second retry at the turn level',async()=>{
 const {bodies,calls,audits,run}=await rejectedAfterReceipt(504,{persistent:true})
 await expect(run).rejects.toMatchObject({status:504,code:'fixture_error',retryScope:'inference'})
 expect(bodies).toHaveLength(5)
 expect(new Set(bodies.slice(1)).size).toBe(1)
 expect(audits.filter(a=>a.type==='model.retry')).toHaveLength(3)
 expect(audits.at(-1)).toMatchObject({type:'model.inference_failed',decision:'exhausted'})
 expect(calls).toHaveLength(1)
},15_000)

it('bounds a long Direct Responses assignment while retaining older tool results for recall',async()=>{
 let step=0
 const first='FULL EARLIER EVIDENCE '+ 'readable passage '.repeat(1200)
 const store=memory()
 const fixture=await server(body=>{
  expect(body.input.some((item:any)=>item.role==='user' && item.content==='read marker')).toBe(true)
  const callIds=body.input.filter((item:any)=>item.type==='function_call').map((item:any)=>item.call_id)
  const resultIds=body.input.filter((item:any)=>item.type==='function_call_output').map((item:any)=>item.call_id)
  expect(resultIds).toEqual(callIds)
  if(step===13){
   expect(callIds).not.toContain('read-0')
   expect(body.input.some((item:any)=>item.role==='developer' && item.content.includes('Earlier steps'))).toBe(true)
   step++
   return output('openai-responses','',[{id:'recall-first',name:'backend_recall',args:{callId:'read-0',limit:120}}])
  }
  if(step===14){
   expect(JSON.stringify(body.input)).toContain('FULL EARLIER EVIDENCE')
   return output('openai-responses','Preserved sources')
  }
  return output('openai-responses','',[{id:'read-'+step++,name:'read_marker',args:{path:'a'}}])
 })
 const model=new ApiModel('test',definition('openai-responses',fixture.url,{maxSteps:20}),store,12000)
 let reads=0
 const result=await model.run(request({
  directTurn:true,role:'subagent',schema:{},
  onTool:async()=>({success:true,contentItems:[{type:'inputText',text:reads++===0 ? first : 'later evidence '.repeat(1360)}]}),
 }))
 expect(result.text).toBe('Preserved sources')
 expect(reads).toBe(13)
 expect(Buffer.byteLength(JSON.stringify(fixture.requests[13].body.input))).toBeLessThan(192*1024)
 const original=store.get<any>('backend-thread',result.threadId)
 expect(original.effects['read-0'].result.contentItems[0].text).toBe(first)
})

it.each(kinds)('%s publishes an accepted unphased tool preamble once before dispatch',async kind=>{
 let count=0
 const f=await server(()=>++count===1?output(kind,'I will read the marker.',[{id:'read',name:'read_marker',args:{path:'marker.txt'}}]):output(kind,'Report with marker.'))
 const events:string[]=[]
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 const result=await model.run(request({directTurn:true,schema:{},
   onOutput:event=>{if(event.phase==='commentary'&&event.type==='end')events.push(event.text!)},
   onTool:async()=>{events.push('read_marker');return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(events).toEqual(['I will read the marker.','read_marker'])
 expect(result.text).toBe('Report with marker.')
})
it('commits an explicit Responses final before dispatching another call in the same model run',async()=>{
 let turn=0
 const report='| A | B |\n|---|---|\n| 1 | 2 |'
 const f=await server(()=>{
   if(++turn>1)return output('openai-responses','Verification finished.')
   const value=output('openai-responses',report,[{id:'read',name:'read_marker',args:{path:'marker.txt'}}])
   value.output.find((item:any)=>item.type==='message').phase='final_answer'
   return value
 })
 const events:string[]=[]
 const result=await new ApiModel('test',definition('openai-responses',f.url),memory(),10000)
   .run(request({directTurn:true,schema:{},onOutput:event=>{if(event.type==='commit')events.push(event.text!)},
     onTool:async()=>{events.push('dispatch');return {success:true,contentItems:[]}}}))
 expect(events).toEqual([report,'dispatch'])
 expect(result.text).toBe('Verification finished.')
})
it.each(kinds)('%s integrates streaming text with the managed tool loop without replaying tools',async kind=>{
 const frame=(v:any)=>'data: '+(typeof v==='string'?v:JSON.stringify(v))+'\n\n',requests:any[]=[],deltas:string[]=[],commentary:string[]=[];let tools=0,finalSent=false,sawLive=false
 const fixture=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const b=JSON.parse(raw);requests.push(b)
  const tool=requests.length===1,text=JSON.stringify({answer:'Streamed marker'}),call={id:'stream-tool',name:'read_marker',args:{path:'marker.txt'}}
  let data:any[]=[],terminal:any
  if(kind==='openai-responses'){
   data=tool?[]:[{type:'response.output_text.delta',item_id:'answer',content_index:0,delta:text.slice(0,12)},{type:'response.output_text.delta',item_id:'answer',content_index:0,delta:text.slice(12)}]
   terminal={type:'response.completed',response:output(kind,tool?'':text,tool?[call]:[])}
   const id=tool?'progress-before-tool':'progress-before-reply',note=tool?'Reading the marker.':'I found the marker.'
   const item={id,type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:note}]}
   data.unshift({type:'response.output_item.added',item:{...item,content:[]}},{type:'response.output_text.delta',item_id:id,content_index:0,delta:note},{type:'response.output_item.done',item})
   const {phase:_,...completedItem}=item
   terminal.response.output.unshift(completedItem)
  }else if(kind==='openai-chat'){
   data=tool?[{choices:[{index:0,delta:{tool_calls:[{index:0,id:call.id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}]},finish_reason:'tool_calls'}]}]:[{choices:[{index:0,delta:{content:text.slice(0,12)}}]},{choices:[{index:0,delta:{content:text.slice(12)},finish_reason:'stop'}]}]
   terminal='[DONE]'
  }else{
   data=[{type:'message_start',message:{id:'m',model:'fixture-model'}},{type:'content_block_start',index:0,content_block:tool?{type:'tool_use',id:call.id,name:call.name,input:{}}:{type:'text',text:''}},...(tool?[{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(call.args)}}]:[{type:'content_block_delta',index:0,delta:{type:'text_delta',text:text.slice(0,12)}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:text.slice(12)}}]),{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn'}}]
   terminal={type:'message_stop'}
  }
  res.writeHead(200,{'content-type':'text/event-stream'});for(const d of data)res.write(frame(d))
  setTimeout(()=>{if(!tool)finalSent=true;res.end(frame(terminal))},30)
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const model=new ApiModel('stream',definition(kind,'http://127.0.0.1:'+(fixture.address() as any).port),memory(),5000)
 const result=await model.run(request({onOutput:e=>{if(e.phase==='commentary'){if(e.type==='end')commentary.push(e.text!);return}if(e.type==='delta'){deltas.push(e.text??'');if(!finalSent)sawLive=true}},onTool:async(name,args)=>{tools++;expect(name).toBe('read_marker');expect(args).toEqual({path:'marker.txt'});return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(requests.every(b=>b.stream===true)).toBe(true);expect(tools).toBe(1);expect(sawLive).toBe(true)
 expect(JSON.parse(deltas.join(''))).toEqual({answer:'Streamed marker'});expect(JSON.parse(result.text)).toEqual({answer:'Streamed marker'})
 if(kind==='openai-responses'){
  expect(commentary).toEqual(['Reading the marker.','I found the marker.'])
  expect(requests[1].input).toContainEqual({type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'Reading the marker.',annotations:[]}]})
 }
})
it('returns a completed API turn before EOF and reuses the connection after Harness cleanup',async()=>{
 const sockets=new Set<Socket>()
 const replies:ServerResponse[]=[]
 const fixture=createServer((req,res)=>{
  req.once('end',()=>{
   sockets.add(req.socket)
   replies.push(res)
   res.writeHead(200,{'content-type':'text/event-stream'})
   const response=output('openai-responses','Completed reply.')
   res.write('data: '+JSON.stringify({type:'response.completed',response})+'\n\n')
  })
  req.resume()
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const url='http://127.0.0.1:'+(fixture.address() as {port:number}).port
 const model=new ApiModel('test',definition('openai-responses',url),memory(),5000)
 const trailers=channel('undici:request:trailers')
 let drained=0
 const observe=(event:unknown)=>{
  const {request}=event as {request?:{origin?:string;path?:string}}
  if(request?.origin===url&&request.path==='/v1/responses')drained++
 }
 trailers.subscribe(observe)
 try{
  for(const index of [0,1]){
   const result=await model.run(request({directTurn:true,schema:{},tools:[],onOutput:()=>{}}))
   expect(result.text).toBe('Completed reply.')
   expect(replies[index]?.writableEnded).toBe(false)
   replies[index]!.end('data: [DONE]\n\n')
   await expect.poll(()=>drained,{timeout:2000}).toBe(index+1)
  }
  expect(sockets.size).toBe(1)
 }finally{
  trailers.unsubscribe(observe)
  for(const reply of replies)if(!reply.writableEnded)reply.end()
 }
})

it('closes an unfinished Responses body when the active request is aborted',async()=>{
 let opened!:()=>void
 const openedResponse=new Promise<void>(resolve=>{opened=resolve})
 let closed=false
 const fixture=createServer((req,res)=>{
  req.once('end',()=>{
   res.once('close',()=>{closed=true})
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('data: {"type":"response.created"}\n\n')
   opened()
  })
  req.resume()
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const url='http://127.0.0.1:'+(fixture.address() as {port:number}).port
 const model=new ApiModel('test',definition('openai-responses',url),memory(),5000)
 const controller=new AbortController()
 const stopped=expect(model.run(request({signal:controller.signal,onOutput:()=>{}}))).rejects.toThrow('Operator stopped')
 await openedResponse
 controller.abort(Error('Operator stopped'))
 await stopped
 await expect.poll(()=>closed,{timeout:1500}).toBe(true)
})

function results(kind:Kind,b:any){return kind==='openai-chat'?b.messages.filter((m:any)=>m.role==='tool'):kind==='anthropic'?b.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content.filter((c:any)=>c.type==='tool_result'):[]):b.input.filter((i:any)=>i.type==='function_call_output')}
it.each(kinds)('forks an in-flight %s thread without executing the parent tool twice',async kind=>{
 let effects=0,parent='',child=''
 const wire=await server(body=>{
   const history=JSON.stringify(body.messages ?? body.input)
   if(history.includes('child query'))return output(kind,JSON.stringify({answer:'child saw parent marker'}))
   if(results(kind,body).length)return output(kind,JSON.stringify({answer:'parent complete'}))
   return output(kind,'',[{id:'only-once',name:'read_marker',args:{path:'marker.txt'}}])
 })
 const model=new ApiModel('test',definition(kind,wire.url),memory(),10000)
 const result=await model.run(request({input:'parent marker',onThread:id=>{parent=id},onTool:async()=>{
   effects++
   const answer=await model.run(request({forkFromThreadId:parent,input:'child query',onTool:async()=>{throw Error('Replayed parent action')}}))
   child=answer.threadId
   return {success:true,contentItems:[{type:'inputText',text:'real parent result'}]}
 }}))
 expect(effects).toBe(1)
 expect(child).not.toBe(parent)
 expect(result.threadId).toBe(parent)
 expect(wire.requests).toHaveLength(3)
 const fork=wire.requests[1]!.body
 expect(JSON.stringify(fork)).toContain('parent marker')
 expect(JSON.stringify(results(kind,fork))).toContain('Pending in the parent')
 expect(JSON.stringify(wire.requests[2]!.body)).toContain('real parent result')
 expect(JSON.stringify(wire.requests[2]!.body)).not.toContain('child query')
})

it('writes automatic Chat memory through an API backend',async()=>{
 const kind='openai-responses',text='The project release branch is integration.'
 const wire=await server(()=>output(kind,JSON.stringify({memories:[{
  action:'add',target:null,kind:'fact',topic:'release branch',content:text,importance:4,
  source:0,quote:text,expiresAt:null,inferred:false,scope:'entry',condition:'',
 }],topics:[]})))
 const root=mkdtempSync(join(tmpdir(),'roppo-api-chat-memory-'));roots.push(root)
 let now=Date.now()
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
  backends:{api:definition(kind,wire.url,{outputFormat:'prompt'})},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }),{clock:()=>now});hosts.push(host)
 host.scopes.command({action:'scope.put',operationId:'seed-api-memory-scope',expectedRevision:0,scope:{
  id:'test',tenantId:'test',name:'Memory test',managers:[JSON.stringify(['local','operator'])],
  sourceIds:['local'],workerIds:[],backendIds:['api'],
 }})
 const chat=host.chat.create('owner')
 host.chat.send(chat.id,'owner',{clientMessageId:'automatic-memory',text,openingLocale:'en'})
 expect(host.agentMemory.observations()).toMatchObject([{state:'pending'}])
 now+=91_000
 host.agentMemory.tick()
 await host.agentMemory.drain()

 expect(wire.requests).toHaveLength(1)
 expect(host.agentMemory.observations()).toMatchObject([{state:'done'}])
 const context=host.agentMemory.context(host.agentMemory.observations()[0]!)
 expect(host.agentMemory.applicable(context)).toMatchObject([{state:'active',origin:'extracted',content:text,learning:{quote:text}}])
})

it('loads Router and Worker built-in definitions on demand through ordinary Chat work',async()=>{
 const kind='openai-responses',inspected:string[]=[]
 const wire=await server(body=>{
  if(body.instructions?.includes('Review the Worker report'))return output(kind,'{"reply":"Finished.","decision":"answer","nextStep":""}')
  const router=body.tools?.some((tool:any)=>tool.name==='worker_manage'),name=router?'worker_manage':'connector_tool_search'
  const schema=body.tools?.find((tool:any)=>tool.name===name)?.parameters
  expect(schema).toEqual({type:'object',properties:{},additionalProperties:true})
  const replies=results(kind,body)
  const call=(id:string,tool:string,args:object)=>({id,name:tool,args})
  if(!replies.length)return output(kind,'',[
   ...(router?[call('opening','chat_opening',{text:'I will ask the Worker to inspect its connections.'})]:[]),
   call(router?'router-lookup':'worker-lookup','tool_describe',{name}),
  ])
  if(replies.some((value:any)=>value.call_id===(router?'assign':'list-connections'))){
   return output(kind,router?'{"reply":"Assigned."}':JSON.stringify({state:'ready',summary:'Inspected available connections.',reply:'',question:null,askedBy:null,decision:null,handbacks:[],files:[]}))
  }
  const result=replies.find((value:any)=>value.call_id===(router?'router-lookup':'worker-lookup'))
  const details=JSON.parse(result.output[0].text)
  expect(details).toMatchObject({name,inputSchema:{properties:router?{action:{}}:{connection:{},tool:{}}}})
  inspected.push(name)
  return output(kind,'',router?[call('assign',name,{action:'assign',revision:0,requestId:'inspect-connections',id:'reader',text:'Inspect available connections'})]:
   [call('list-connections',name,{})])
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-progressive-chat-'));roots.push(root)
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},backends:{api:definition(kind,wire.url)},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[{id:'reader',backend:'api'}]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner')
 const {runId}=host.chat.send(chat.id,'owner',{clientMessageId:'progressive-chat',text:'Have a Worker inspect its available tool connections.',openingLocale:'en'})
 for(let i=0;i<500&&!host.activity.list().some(call=>call.name==='connector_tool_search'&&call.state==='completed');i++){
  await host.tick();await new Promise(resolve=>setTimeout(resolve,5))
 }
 expect(inspected).toEqual(['worker_manage','connector_tool_search'])
 expect(host.chat.opening(runId)).toBeTruthy()
 expect(host.activity.list().filter(call=>call.name==='worker_manage'&&call.state==='completed')).toHaveLength(1)
 expect(host.activity.list().filter(call=>call.name==='connector_tool_search'&&call.state==='completed')).toHaveLength(1)
 expect(host.activity.list().some(call=>call.name==='tool_describe')).toBe(false)
})

it('discards unaccepted Responses stream timings and runs only the final accepted call', async () => {
 const saved=memory()
 const call={type:'function_call',call_id:'same-id',name:'read_marker',arguments:'{"path":"accepted"}'}
 let n=0
 const s=createServer(async(req,res)=>{
   for await (const _ of req) { /* drain */ }
   n++
   res.writeHead(200,{'content-type':'text/event-stream'})
   if(n===1){
     const event={type:'response.output_item.done',item:{...call,arguments:'{"path":"abandoned"}'}}
     res.end('data: '+JSON.stringify(event)+'\n\n')
     return
   }
   const response=n===2 ? {status:'completed',output:[call]} : output('openai-responses','done')
   res.end('data: '+JSON.stringify({type:'response.completed',response})+'\n\n')
 })
 servers.push(s)
 await new Promise<void>(ok=>s.listen(0,'127.0.0.1',ok))
 const url='http://127.0.0.1:'+(s.address() as {port:number}).port
 const model=new ApiModel('test',definition('openai-responses',url),saved,10000)
 const invoked:unknown[]=[]
 const result=await model.run(request({directTurn:true, schema:{}, onOutput:()=>{},
   onTool:async (_name,args)=>{invoked.push(args);return {success:true,contentItems:[]}}}))
 expect(n).toBe(3)
 expect(invoked).toEqual([{path:'accepted'}])
 const audit=saved.get<any>('backend-thread',result.threadId).turns[0].harnessAudit
 expect(audit.toolTimings).toEqual([expect.objectContaining({callId:'same-id',nextInferenceAtMs:expect.any(Number)})])
 expect(audit.toolTimings[0].arrivedAtMs).toBeUndefined()
 expect(JSON.stringify(audit.toolTimings)).not.toMatch(/abandoned|accepted/)
})

it('admits up to 32 independent reads and preserves write order and provider result pairing',async()=>{
 const calls=[...Array.from({length:33},(_,i)=>({id:'read-'+i,name:'router_read',args:{path:'read-'+i}})),
  {id:'write',name:'write_marker',args:{path:'write'}},{id:'last',name:'router_read',args:{path:'last'}}]
 const f=await server(body=>results('openai-responses',body).length?output('openai-responses','{"answer":"done"}'):output('openai-responses','',calls))
 const model=new ApiModel('test',definition('openai-responses',f.url),memory(),5000)
 const inputSchema=request().tools![0]!.inputSchema
 const started:string[]=[],completed:string[]=[]
 let release!:()=>void,full!:()=>void
 const barrier=new Promise<void>(resolve=>{release=resolve}),atLimit=new Promise<void>(resolve=>{full=resolve})
 const run=model.run(request({tools:['router_read','write_marker'].map(name=>({type:'function',name,description:name,inputSchema})),
  onTool:async(name,_args,id)=>{
   started.push(id)
   if(started.length===32)full()
   if(id==='read-0')await barrier
   else if(id.startsWith('read-')){await barrier;await new Promise(ok=>setTimeout(ok,5))}
   if(name==='write_marker')expect(completed).toHaveLength(33)
   if(id==='last')expect(completed.at(-1)).toBe('write')
   completed.push(id)
   return {success:true,contentItems:[{type:'inputText',text:id}]}
  }}))
 try{
  await Promise.race([run,atLimit])
  expect(started).toEqual(calls.slice(0,32).map(c=>c.id))
 }finally{release();await run}
 expect(completed.at(-1)).toBe('last')
 expect(results('openai-responses',f.requests[1].body).map((r:any)=>[r.call_id,r.output[0].text])).toEqual(calls.map(c=>[c.id,c.id]))
})

it.each([
 {name:'the connection default',connectionLimit:2},
 {name:'the connection policy ceiling',connectionLimit:8,policyLimit:2},
])('counts Worker Code Mode child calls against $name',async({connectionLimit,policyLimit})=>{
 const kind='openai-responses'
 let observed:boolean[]|undefined
 const wire=await server(body=>{
  const toolResults=results(kind,body)
  if(body.instructions?.includes('Review the Worker report'))
   return output(kind,JSON.stringify({reply:'The catalog was read.',decision:'answer',nextStep:''}))
  if(body.tools?.some((tool:{name:string})=>tool.name==='worker_manage')){
   expect(body.tools.some((tool:{name:string})=>tool.name==='code_mode')).toBe(false)
   return toolResults.length?output(kind,'{"reply":"Assigned."}'):output(kind,'',[{id:'assign',name:'worker_manage',args:{
    action:'assign',revision:0,requestId:'read-catalog',id:'reader',text:'Read the task resource catalog',
   }}])
  }
  if(toolResults.length){
   observed=JSON.parse(toolResults[0].output[0].text)
   return output(kind,JSON.stringify({state:'ready',summary:'Finished reading.',reply:'',question:null,askedBy:null,decision:null,handbacks:[],files:[]}))
  }
  return output(kind,'',[{id:'script',name:'code_mode',args:{
   source:'const all=await Promise.all([1,2,3].map(()=>tools.resource_read({resource:"catalog"}))); return all.map(r=>r.success)',
  }}])
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-code-mode-limit-'));roots.push(root)
 const host=new Runtime(configSchema.parse({
  stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
  backends:{api:definition(kind,wire.url,{maxToolCalls:connectionLimit,...(policyLimit?{limits:{maxToolCalls:policyLimit}}:{})})},
  execution:{backend:'api',router:{mode:'host',backend:'api'},management:{enabled:true},workers:[{id:'reader',backend:'api'}]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner')
 host.chat.send(chat.id,'owner',{clientMessageId:'code-mode-limit',text:'Have a Worker read its resource catalog.'})
 for(let i=0;i<500&&host.chat.view(chat.id,'owner').run?.state!=='completed';i++){await host.tick();await new Promise(r=>setTimeout(r,3))}
 expect(host.chat.view(chat.id,'owner').run?.state).toBe('completed')
 expect(observed).toEqual([true,false,false])
 expect(host.activity.list().filter(call=>call.name==='resource_read'&&call.workerId==='reader'&&call.state==='completed')).toHaveLength(1)
})

it.each(kinds)('%s budgets full instructions, tools and provider parameters before HTTP',async kind=>{
 const f=await server(()=>output(kind,'{"answer":"never"}')),store=memory()
 const model=new ApiModel('test',definition(kind,f.url,{parameters:{metadata:{padding:'x'.repeat(9000)}}}),store,10000)
 const receipts:any[]=[]
 await expect(model.run(request({contextBudget:scopeBudget(8000),input:'tiny',instructions:'system'.repeat(500),onBudget:r=>receipts.push(r)}))).rejects.toBeInstanceOf(ContextBudgetExceeded)
 expect(f.requests).toHaveLength(0);expect(receipts.at(-1).bytes).toBeGreaterThan(8000)
})
it('projects ordinary chat at the measured 90% boundary and keeps the current tool receipt',async()=>{
 const compaction:string[]=[]
 const previous='Previous context '.repeat(1000), current='Current question', evidence='Current result'
 const inputs:number[]=[]
 let calls=0
 const f=await server((body,path)=>{
  const contents=body.messages.map((message:any)=>message.content)
  if(path.endsWith('/input_tokens'))
   return {input_tokens:contents.includes(current)&&contents.includes(previous)
    ? contents.includes(evidence)?270000:269999
    : 500}
  if(!contents.includes(current))return output('openai-chat','Saved the previous turn')
  if(!contents.includes(evidence)){
   expect(contents).toContain(previous)
   return output('openai-chat','',[{id:'current-result',name:'read_marker',args:{path:'marker'}}])
  }
  expect(contents).not.toContain(previous)
  expect(contents).toContain(current)
  expect(results('openai-chat',body)).toEqual([{role:'tool',tool_call_id:'current-result',content:evidence}])
  expect(body.tools.some((tool:any)=>tool.function.name==='backend_recall')).toBe(true)
  return output('openai-chat','Finished with the current result')
 })
 const store=memory()
 const model=new ApiModel('test',definition('openai-chat',f.url,{
  maxOutputTokens:768,compaction:{models:{'fixture-model':{context:300000,output:768,triggerRatio:0.9}}},
 }),store,10000)
 const first=await model.run(request({directTurn:true,schema:{},input:previous}))
 const second=await model.run(request({
  directTurn:true,schema:{},threadId:first.threadId,input:current,
  onContextCompaction:state=>compaction.push(state),
  onUsage:usage=>{if(usage.requestInputTokens!==undefined)inputs.push(usage.requestInputTokens)},
  onTool:async()=>{calls++;return {success:true,contentItems:[{type:'inputText',text:evidence}]}},
 }))
 expect(second.text).toBe('Finished with the current result')
 expect(second.threadId).toBe(first.threadId)
 expect(calls).toBe(1)
 expect(inputs).toEqual([269999,500])
 expect(compaction).toEqual(['running','completed'])
 const saved=store.get<any>('backend-thread',second.threadId)
 expect(saved.messages[0].content).toBe(previous)
 expect(saved.effects['current-result'].result.contentItems[0].text).toBe(evidence)
 expect(f.requests.map(r=>r.path.endsWith('/input_tokens'))).toEqual([true,false,true,false,true,true,false])
})
it.each([280000,299233])('handles %i irreducible input tokens within the configured context window',async tokens=>{
 const f=await server((_,path)=>path.endsWith('/input_tokens')?{input_tokens:tokens}:output('openai-chat','Received'))
 const model=new ApiModel('test',definition('openai-chat',f.url,{
  maxOutputTokens:768,compaction:{models:{'fixture-model':{context:300000,output:768,triggerRatio:0.9}}},
 }),memory(),10000)
 const compaction:string[]=[]
 const result=model.run(request({directTurn:true,schema:{},onContextCompaction:state=>compaction.push(state)}))
 if(tokens===280000)expect((await result).text).toBe('Received')
 else await expect(result).rejects.toThrow('room for 299232')
 expect(f.requests.filter(r=>!r.path.endsWith('/input_tokens'))).toHaveLength(tokens===280000?1:0)
 expect(compaction).toEqual(['running',tokens===280000?'unchanged':'failed'])
})
it('reports synchronous Responses archiving only when the admitted request excludes older turns',async()=>{
 const f=await server(()=>output('openai-responses','Ok'))
 const model=new ApiModel('test',definition('openai-responses',f.url,{maxContextBytes:12000}),memory(),10000)
 const states:string[]=[]
 const base=request({directTurn:true,schema:{},onContextCompaction:state=>states.push(state)})
 const first=await model.run({...base,input:'older '.repeat(1100)})
 expect(states).toEqual([])
 await model.run({...base,threadId:first.threadId,input:'next question'})
 expect(f.requests.at(-1)?.body.instructions).toContain('Earlier conversation blocks are archived')
 expect(states).toEqual(['completed'])
})
it.each(kinds)('%s retains a full oversized tool result and sends a complete receipt reference',async kind=>{
 let effects=0
 const f=await server(b=>results(kind,b).length?output(kind,'{"answer":"done"}'):output(kind,'',[{id:'effect-once',name:'read_marker',args:{path:'marker'}}]))
 const store=memory(),saved:any[]=[],model=new ApiModel('test',definition(kind,f.url),store,10000)
 const r=await model.run(request({contextBudget:scopeBudget(12000),retainToolResult:(id,result)=>{saved.push({id,result});return id},onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'完整结果'.repeat(5000)}]}}}))
 expect(effects).toBe(1);expect(saved[0].result.contentItems[0].text.length).toBe(20000)
 expect(JSON.stringify(f.requests[1].body)).toContain('receiptId');expect(JSON.stringify(f.requests[1].body)).not.toContain('完整结果')
 expect(store.get<any>('backend-thread',r.threadId).effects['effect-once'].result).toEqual(saved[0].result)
})
it.each(kinds)('%s directs oversized Router results to its available reader',async kind=>{
 const f=await server(b=>results(kind,b).length?output(kind,'{"answer":"done"}'):output(kind,'',[{id:'large-list',name:'read_marker',args:{path:'workers'}}]))
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000),base=request()
 await model.run({...base,role:'router',tools:[...base.tools!,routerReadSpec],contextBudget:scopeBudget(12000),retainToolResult:()=> 'activity:large-list',onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'catalog '.repeat(1000)}]})})
 expect(JSON.stringify(results(kind,f.requests[1].body))).toContain('with router_read and follow nextOffset')
 expect(JSON.stringify(results(kind,f.requests[1].body))).not.toContain('with resource_read')
})

it.each(['inline','paged'])('uses a real %s Worker catalog, configures its shared Worker and creates Worker eleven',async mode=>{
 let step=0,resource='',catalog='',revision=0
 const wire=await server(body=>{
  const call=(name:string,args:any)=>output('openai-chat','',[{id:'call-'+step++,name,args}])
  if(step===0)return call('worker_manage',{action:'list'})
  const last=JSON.parse(body.messages.filter((m:any)=>m.role==='tool').at(-1).content)
  if(last.status==='retained'){
   expect(last.notice).toContain('router_read');resource=last.resource
   return call('router_read',{resource,offset:0,limit:20000})
  }
  if(typeof last.text==='string'||Array.isArray(last.workers)){
   if(last.text)catalog+=last.text
   if(last.nextOffset!=null)return call('router_read',{resource,offset:last.nextOffset,limit:20000})
   const list=Array.isArray(last.workers)?last:JSON.parse(JSON.parse(catalog).contentItems[0].text);revision=list.revision
   expect(list.policy).toMatchObject({maxWorkers:12,backends:['codex','connected-api']})
   expect(list.workers[0]).toMatchObject({shared:true,canConfigure:true})
   return call('worker_manage',{action:'configure',id:'worker-1',revision,requestId:'configure',patch:{backend:list.connections.find((c:any)=>c.label==='DeepSeek').id,effort:'minimal'}})
  }
  if(last.worker?.id==='worker-1')return call('worker_manage',{action:'create',revision:last.revision,requestId:'create',profile:{id:'worker-11',backend:'connected-api'}})
  expect(last.worker.id).toBe('worker-11');return output('openai-chat','{"reply":"Configured the existing Worker and added a spare."}')
 })
 const root=mkdtempSync(join(tmpdir(),'router-catalog-'));roots.push(root)
 const h=new Runtime(configSchema.parse({stateDir:join(root,'state'),backends:{'connected-api':{...definition('openai-chat',wire.url),label:'DeepSeek'}},execution:{router:{mode:'host',backend:'connected-api'},management:{enabled:true,maxWorkers:12,backends:['codex']},workers:Array.from({length:10},(_,i)=>({id:'worker-'+(i+1),backend:'codex',prompt:'Keep the task independent. '.repeat(140)}))},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}));hosts.push(h)
 h.scopes.command({action:'scope.put',operationId:'external',expectedRevision:0,scope:{id:'external',tenantId:'external',name:'External',managers:[JSON.stringify(['local','operator'])],workerIds:['worker-1'],backendIds:['codex'],sourceIds:['local']}})
 if(mode==='paged'){
  const id='@chat:'+stableDigest('owner')
  h.scopes.command({action:'scope.put',operationId:'narrower-context',expectedRevision:0,scope:{id,tenantId:id,name:'Chat',managers:[JSON.stringify(['local','operator'])],sourceIds:['local'],workerIds:h.config.execution.workers!.map(w=>w.id),backendIds:['codex','connected-api'],contextBytes:256000}})
 }
 const c=h.chat.create('owner');h.chat.send(c.id,'owner',{clientMessageId:'catalog-check',text:'Configure the existing Worker and add a spare'})
 for(let i=0;i<500&&h.chat.view(c.id,'owner').run?.state!=='completed';i++){await h.tick();await new Promise(r=>setTimeout(r,3))}
 expect(h.chat.view(c.id,'owner').run?.state).toBe('completed')
 expect(Boolean(resource)).toBe(mode==='paged')
 expect(h.config.execution.workers).toHaveLength(11)
 expect(h.config.execution.workers![0]).toMatchObject({backend:'connected-api',effort:'minimal'})
 expect(h.activity.list().filter(c=>c.name==='worker_manage'&&c.action==='list')).toHaveLength(1)
 expect(h.activity.list().filter(c=>c.state==='failed')).toEqual([])
})
it.each(kinds)('%s closes all tool pairs without effects if generated calls exhaust the context',async kind=>{
 const calls=Array.from({length:5},(_,i)=>({id:'c'+i,name:'read_marker',args:{path:'x'.repeat(3000)}}))
 const f=await server(()=>output(kind,'',calls)),store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 let effects=0,id=''
 await expect(model.run(request({contextBudget:scopeBudget(8000),onThread:x=>{id=x},onTool:async()=>{effects++;return {success:true,contentItems:[]}}}))).rejects.toBeInstanceOf(ContextBudgetExceeded)
 const t=store.get<any>('backend-thread',id);expect(effects).toBe(0);expect(t.pending).toBeUndefined();expect(Object.keys(t.effects)).toHaveLength(5)
 expect(t.turns[0].items.filter((i:any)=>i.type==='functionCallOutput')).toHaveLength(5)
 expect(f.requests).toHaveLength(1)
})
it.each(kinds)('%s recovers a reset connection in the same session without repeating a completed tool',async kind=>{
 const bodies:any[]=[]
 const root=mkdtempSync(join(tmpdir(),'api-recovery-'));roots.push(root);writeFileSync(join(root,'marker.txt'),'retained-tool-result')
 const fixture=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk
  const b=JSON.parse(raw);bodies.push(b)
  if(bodies.length===3){clock+=30000;req.socket.destroy();return}
  const answer=bodies.length===1?output(kind,JSON.stringify({action:'accept',title:'Read marker',scope:'Read marker.txt',reason:'Requested',rules:[],ruleAssessments:[],targetTicketId:null})):
   bodies.length===2?output(kind,'',[{id:'read-once',name:'resource_read',args:{resource:'files/marker.txt'}}]):output(kind,JSON.stringify({state:'ready',summary:'Read',reply:'retained-tool-result',question:null,askedBy:null,handbacks:[],decision:null}))
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(answer))
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const url='http://127.0.0.1:'+(fixture.address() as any).port
 const config=configSchema.parse({stateDir:join(root,'state'),port:0,work:{sandboxDriver:'disabled'},execution:{backend:'test'},backends:{test:definition(kind,url)},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['alice']}]})
 let clock=Date.parse('2026-12-31T23:59:45Z')
 const host=new Runtime(config,{clock:()=>clock});hosts.push(host)
 host.receive('local','alice',{id:'request',thread:'recovery',text:'Read marker.txt',addressed:true})
 for(let n=0;n<600;n++){await host.tick();await new Promise(r=>setTimeout(r,5));if(host.store.deliveries().some(d=>d.text==='retained-tool-result'&&d.status==='sent'))break}
 expect(host.store.deliveries().some(d=>d.text==='retained-tool-result'&&d.status==='sent')).toBe(true)
 expect(bodies).toHaveLength(4);expect(JSON.stringify(bodies[3])).toContain('retained-tool-result')
 const envelope=(body:any)=>JSON.parse((body.messages??body.input).findLast((m:any)=>m.role==='user'&&typeof m.content==='string').content)
 const initial=envelope(bodies[1]),retry=envelope(bodies[3])
 expect(initial.runtimeContext).toMatchObject({role:'worker',channel:'local',timeZoneSource:'host'})
 expect(Date.parse(retry.runtimeContext.localTime)-Date.parse(initial.runtimeContext.localTime)).toBe(30000)
 expect(retry.runtimeContext.eventAt).toBe(initial.runtimeContext.eventAt)
 expect(JSON.parse(retry.previousInput)).not.toHaveProperty('runtimeContext')
 const ticket=host.status().tickets[0]!,thread=host.store.get<any>('backend-thread',ticket.run!.threadId!)
 expect(Object.keys(thread.effects)).toEqual(['read-once'])
 expect(thread.turns.map((t:any)=>t.status)).toEqual(['failed','completed'])
 expect(host.store.list<any>('execution-call').filter(c=>c.name==='resource_read')).toHaveLength(1)
})

it.each(['request timeout','response reset'])('classifies %s as transient but not a user/turn cancellation',async mode=>{
 const fixture=createServer((_req,res)=>{
  if(mode==='response reset'){res.writeHead(200,{'content-type':'application/json','content-length':'1000'});res.write('{');setTimeout(()=>res.destroy(),10)}
 });servers.push(fixture);await new Promise<void>(r=>fixture.listen(0,'127.0.0.1',r))
 const url='http://127.0.0.1:'+(fixture.address() as any).port
 const d=definition('openai-chat',url,{requestTimeoutMs:100})
 await expect(new ApiModel('test',d,memory(),3000).run(request())).rejects.toBeInstanceOf(TransientModelError)
 const abort=new AbortController();abort.abort(Error('Operator stopped'))
 await expect(new ApiModel('test',d,memory(),3000).run(request({signal:abort.signal}))).rejects.toThrow('Operator stopped')
 if(mode==='request timeout'){
  const model=new ApiModel('test',definition('openai-chat',url,{requestTimeoutMs:3000}),memory(),100)
  try{await model.run(request());throw Error('Expected turn deadline')}catch(error){expect(error).not.toBeInstanceOf(TransientModelError);expect(String(error)).toContain('deadline')}
 }
})

it('completes a Direct chat turn beyond the host deadline when its deadline is disabled',async()=>{
 const reply='Completed after the old deadline'
 const wire=await server(async()=>{
  await new Promise(resolve=>setTimeout(resolve,1250))
  return output('openai-chat',reply)
 })
 const root=mkdtempSync(join(tmpdir(),'roppo-direct-no-deadline-'));roots.push(root)
 const cwd=join(root,'project');mkdirSync(cwd)
 const host=new Runtime(configSchema.parse({
  stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},turnTimeoutMs:1000,directTurnTimeoutMs:0,
  backends:{api:definition('openai-chat',wire.url,{requestTimeoutMs:0})},execution:{backend:'api'},
  sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}],
 }));hosts.push(host)
 const chat=host.chat.create('owner',undefined,'direct',{backendId:'api'})
 host.chat.send(chat.id,'owner',{clientMessageId:'without-deadline',text:'Reply after waiting'})
 await expect.poll(async()=>{
  await host.tick()
  const state=host.chat.view(chat.id,'owner').run?.state
  return state==='completed'||state==='failed'
 },{timeout:4000}).toBe(true)
 const view=host.chat.view(chat.id,'owner')
 expect(view.messages.at(-1)?.text).toBe(reply)
 expect(view.run?.state).toBe('completed')
})

it.each(kinds)('%s acknowledges source steering only when it enters the next persisted model step',async kind=>{
 let control:any,consumed=0,release!:()=>void,calls=0,threadId=''
 const gate=new Promise<void>(r=>{release=r})
 const f=await server(async b=>{calls++;if(calls===1){await gate;return output(kind,'{"answer":"old"}')}expect(JSON.stringify(b)).toContain('new source input');return output(kind,'{"answer":"new"}')})
 const store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 const running=model.run(request({onActive:c=>{control=c},onThread:id=>{threadId=id}}))
 while(calls===0)await new Promise(r=>setTimeout(r,2))
 await control.steer('new source input',()=>{consumed++;expect(JSON.stringify(store.get('backend-thread',threadId))).toContain('new source input')})
 // The callback is not an enqueue receipt. The in-flight old response cannot finish this turn.
 expect(consumed).toBe(0);release()
 expect(JSON.parse((await running).text).answer).toBe('new');expect(consumed).toBe(1);expect(calls).toBe(2)
})
it.each([...kinds,'gemini'] as const)('%s preserves operator prompts and dispatch order with Direct receipts',async kind=>{
 const run=async (observe:boolean)=>{
  const history=memory(), events:string[]=[], dispatched:string[]=[]
  let control!:Parameters<NonNullable<ModelRequest['onActive']>>[0],step=0,thread=''
  const wire=await server(async()=>{
   if(++step===1){
    for(const id of ['first','second']){
     if(observe)await control.steerOperator!('same words',()=>{
      const messages=history.get<any>('backend-thread',thread).messages
      events.push(id+':'+messages.filter((m:any)=>m.content==='Operator steering within the existing mandate: same words').length)
     })
     else await control.steer('same words')
    }
    await control.steer('other source',()=>events.push('source'))
    events.push('queued')
   }
   // The earlier proposal is obsolete while input waits. Only the next
   // proposal should run, once, with the same identity and arguments.
   const id=step===1?'stale':'allowed',call={id,name:'read_marker',args:{path:id}}
   if(kind==='gemini')return {candidates:[{finishReason:'STOP',content:{role:'model',
    parts:[step<3?{functionCall:call}:{text:'done'}]}}]}
   const reply=output(kind,step<3?'':'done',step<3?[call]:[])
   if(kind==='openai-responses')reply.output[0].id='rs-'+step
   return reply
  })
  const def=backendDefinition.parse({kind,baseUrl:wire.url+'/v1',model:'fixture-model'}) as ApiDefinition
  const result=await new ApiModel('test',def,history,10000).run(request({directTurn:true,schema:{},
   onActive:c=>{control=c},onThread:id=>{thread=id},
   onTool:async(name,args,id)=>{dispatched.push(JSON.stringify([name,args,id]));return {success:true,contentItems:[]}},
  }))
  expect(events).toEqual(observe?['queued','first:2','second:2','source']:['queued','source'])
  expect(dispatched).toEqual([JSON.stringify(['read_marker',{path:'allowed'},'allowed'])])
  expect(result.text).toBe('done')
  expect(wire.requests).toHaveLength(3)
  expect(JSON.stringify(wire.requests[1].body)).toContain('Source input within the existing mandate: other source')
  await expect(control.steerOperator!('too late',()=>events.push('stale'))).rejects.toThrow(/no longer accepts/)
  expect(events).not.toContain('stale')
  return wire.requests.map(({body,path})=>({body,path}))
 }
 const baseline=await run(false)
 expect(await run(true)).toEqual(baseline)
})

it.each(['over budget','provider refused'])('keeps operator receipts tied to input history when %s',async failure=>{
 const blocked=failure==='over budget'
 let control!:Parameters<NonNullable<ModelRequest['onActive']>>[0],entered=0,step=0
 const wire=await server(async()=>{
  if(++step>1)throw Error('provider refused')
  await control.steerOperator!('correction'.repeat(blocked?2000:1),()=>{entered++})
  return output('openai-chat','obsolete')
 })
 const model=new ApiModel('test',definition('openai-chat',wire.url),memory(),10000)
 const run=model.run(request({directTurn:true,schema:{},contextBudget:scopeBudget(8000),onActive:c=>{control=c}}))
 if(blocked)await expect(run).rejects.toBeInstanceOf(ContextBudgetExceeded)
 else await expect(run).rejects.toMatchObject({status:400})
 expect(wire.requests).toHaveLength(blocked?1:2)
 expect(entered).toBe(blocked?0:1)
})

it('rejects steering received after output acceptance, even before the host run promise resolves',async()=>{
 const f=await server(()=>output('openai-chat','{"answer":"done"}'))
 const backing=memory()
 let control:Parameters<NonNullable<ModelRequest['onActive']>>[0]
 let delivered=false,late:Promise<string>|undefined
 const store:ThreadStore={get:backing.get,put(kind,id,value){
  backing.put(kind,id,value)
  if(!late&&kind==='backend-thread'&&(value as any)?.turns.at(-1)?.harnessAudit?.events.at(-1)?.type==='task.completed'){
   late=control.steer('late input',()=>{delivered=true}).then(()=>'accepted',error=>(error as Error).message)
  }
 }}
 const model=new ApiModel('test',definition('openai-chat',f.url),store,10000)
 const result=await model.run(request({onActive:c=>{control=c}}))
 expect(JSON.parse(result.text).answer).toBe('done')
 expect(await late).toMatch(/no longer accepts input/i)
 expect(delivered).toBe(false)
})

it.each(kinds)('%s executes a real HTTP tool loop and resumes persisted history without Codex',async kind=>{
 let calls=0
 const fixture=await server((b,path,h)=>{
  expect(path).toBe('/v1/'+(kind==='openai-chat'?'chat/completions':kind==='anthropic'?'messages':'responses'))
  if(kind==='anthropic'){expect(h['anthropic-version']).toBe('2023-06-01');expect(h['x-api-key']).toBe('synthetic-fixture-key')}
  else expect(h.authorization).toBe('Bearer synthetic-fixture-key')
  if(++calls===1){expect(b.tools[0][kind==='openai-chat'?'function':'name']).toBeDefined();return output(kind,'',[{id:'first-call',name:'read_marker',args:{path:'marker.txt'}}])}
  expect(JSON.stringify(b)).toContain('marker-value');expect(results(kind,b)).toHaveLength(1)
  if(kind==='openai-responses'){expect(b.store).toBe(false);expect(b.input.some((i:any)=>i.type==='reasoning'&&i.encrypted_content==='opaque-fixture')).toBe(true)}
  if(kind==='openai-chat')expect(b.messages.some((m:any)=>m.reasoning_content==='fixture reasoning')).toBe(true)
  return output(kind,'{"answer":"marker-value"}')
 })
 process.env.ROPPO_FIXTURE_KEY='synthetic-fixture-key';const store=memory(),d=definition(kind,fixture.url,{apiKeyEnv:'ROPPO_FIXTURE_KEY'}),model=new ApiModel('test',d,store,10000);let effects=0
 const first=await model.run(request({onTool:async(name,args)=>{effects++;expect(name).toBe('read_marker');expect(args).toEqual({path:'marker.txt'});return {success:true,contentItems:[{type:'inputText',text:'marker-value'}]}}}))
 expect(JSON.parse(first.text).answer).toBe('marker-value');expect(effects).toBe(1)
 const resumed=await new ApiModel('test',d,store,10000).run(request({threadId:first.threadId,input:'continue',onTool:async()=>{throw Error('Unexpected replay')}}))
 expect(resumed.threadId).toBe(first.threadId);expect(resumed.turnId).not.toBe(first.turnId)
 const history=await model.history(first.threadId,tmpdir());expect(history.turns.map((t:any)=>t.status)).toEqual(['completed','completed'])
 expect(JSON.stringify(store.get('backend-thread',first.threadId))).not.toContain('synthetic-fixture-key')
})
it.each(kinds)('%s returns scoped tool errors for unknown tools or invalid arguments without invoking them',async kind=>{
 let n=0,executed=0
 const f=await server(b=>++n===1?output(kind,'',[{id:'unknown',name:'native_shell',args:{path:'x'}},{id:'invalid',name:'read_marker',args:{path:42}}]):(expect(results(kind,b)).toHaveLength(2),output(kind,'{"answer":"blocked"}')))
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 await expect(model.run(request({onTool:async()=>{executed++;throw Error('Must not execute')}}))).resolves.toMatchObject({text:'{"answer":"blocked"}'})
 expect(executed).toBe(0)
})
it.each(kinds)('%s explains malformed JSON and schema errors without replaying completed tools',async kind=>{
 let step=0,effects=0
 const f=await server(b=>{
  step++
  if(step===1)return output(kind,'',[{id:'read-once',name:'read_marker',args:{path:'marker.txt'}}])
  if(step===2)return output(kind,'{"answer":"line one\nline two"}')
  const messages=kind==='openai-responses'?b.input:b.messages,feedback=messages.at(-1).content
  expect(feedback).toContain('do not repeat completed tools')
  if(step===3){expect(feedback).toMatch(/control character/);expect(feedback).toContain('escape line breaks as \\n');return output(kind,'{"answer":42}')}
  expect(feedback).toContain('data/answer must be string')
  return output(kind,JSON.stringify({answer:'line one\nline two'}))
 })
 const model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 const result=await model.run(request({onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'marker'}]}}}))
 expect(JSON.parse(result.text)).toEqual({answer:'line one\nline two'});expect(effects).toBe(1);expect(f.requests).toHaveLength(4)
})
it.each(kinds)('%s bounds malformed final-output repair instead of accepting an invalid report',async kind=>{
 const f=await server(()=>output(kind,'{"wrong":true}')),model=new ApiModel('test',definition(kind,f.url),memory(),10000)
 await expect(model.run(request())).rejects.toThrow('JSON schema');expect(f.requests).toHaveLength(3)
})
it.each(kinds)('%s refuses duplicate call IDs before repeating side effects',async kind=>{
 let effects=0;const f=await server(()=>output(kind,'',[{id:'repeat',name:'read_marker',args:{path:'x'}}]))
 await expect(new ApiModel('test',definition(kind,f.url),memory(),10000).run(request({onTool:async()=>{effects++;return {success:true,contentItems:[{type:'inputText',text:'x'}]}}}))).rejects.toThrow('repeated tool call ID')
 expect(effects).toBe(1)
})
it.each(kinds)('%s recovers a lost tool receipt without replaying the side effect',async kind=>{
 let n=0,effects=0,snapshot:any
 const f=await server(b=>++n===1?output(kind,'',[{id:'effect',name:'read_marker',args:{path:'x'}}]):(expect(JSON.stringify(results(kind,b))).toContain('not replayed'),output(kind,'{"answer":"inspected"}')))
 const store=memory(),d=definition(kind,f.url),model=new ApiModel('test',d,store,10000),abort=new AbortController();let id=''
 await expect(model.run(request({signal:abort.signal,onThread:x=>id=x,onTool:async()=>{snapshot=store.get('backend-thread',id);effects++;abort.abort();throw Error('receipt lost')}}))).rejects.toThrow()
 store.put('backend-thread',id,snapshot)
 await new ApiModel('test',d,store,10000).run(request({threadId:id,input:'inspect interrupted work',onTool:async()=>{effects++;throw Error('must not replay')}}))
 expect(effects).toBe(1)
})
it('pins existing conversations to their backend while new roles select different backends',async()=>{
 const a=await server(()=>output('openai-chat','{"answer":"A"}')),b=await server(()=>output('anthropic','{"answer":"B"}')),config=configSchema.parse({execution:{backend:'a',roles:{worker:'b'}},backends:{a:definition('openai-chat',a.url),b:definition('anthropic',b.url)},sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}]})
 const store=memory(),registry=new BackendRegistry(config,store),first=await registry.run(request({role:'worker'}));expect(JSON.parse(first.text).answer).toBe('B')
 config.execution.roles.worker='a'
 expect(JSON.parse((await registry.run(request({role:'worker'}))).text).answer).toBe('A')
 expect(JSON.parse((await registry.run(request({threadId:first.threadId}))).text).answer).toBe('B')
 ;(config.backends.b as ApiDefinition).baseUrl=a.url+'/v1'
 await expect(new BackendRegistry(config,store).run(request({threadId:first.threadId}))).rejects.toThrow('explicit migration')
})
it('reserves the codex backend ID so legacy native conversations cannot be reinterpreted as API sessions',()=>{
 const config=configSchema.parse({backends:{codex:definition('anthropic','https://example.com')},sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}]})
 expect(()=>new BackendRegistry(config,memory())).toThrow('reserved')
})
it('only falls back for explicit image rejection and never retains a provider error body',async()=>{
 for(const [status,detail,expected] of [
  [400,{code:'unsupported_image_input'},true],
  [422,{type:'image_not_supported'},true],
  [400,{message:'Image input is not supported by this model.'},true],
  [400,{code:'invalid_request_error',message:'Invalid tool schema.'},false],
  [429,{message:'Image input is not supported.'},false],
  [403,{message:'Unsupported image'},false],
 ] as const){
  const error=await apiResponseError(Response.json({error:{...detail,extra:'private text'}},{status}),[])
  expect(imageInputRejected(error)).toBe(expected)
  expect(JSON.stringify(error)).not.toContain('private text')
 }
})

it('checks the selected model only when a tool returns images and shares the catalog across models',async()=>{
 let lookups=0
 const bodies:any[]=[]
 const fixture=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json')
  if(req.method==='GET'){
   lookups++
   res.end(JSON.stringify({data:[{id:'words',input_modalities:['text']},{id:'vision',input_modalities:['text','image']},{id:'unlisted'}]}))
   return
  }
  let wire=''
  for await(const chunk of req)wire+=chunk
  const body=JSON.parse(wire)
  bodies.push(body)
  const done=body.input.some((item:any)=>item.type==='function_call_output')||body.model==='plain'
  res.end(JSON.stringify(done?output('openai-responses','{"answer":"OK"}'):
   output('openai-responses','',[{id:'read',name:'read_marker',args:{path:'picture'}}])))
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const port=(fixture.address() as {port:number}).port
 const config=configSchema.parse({execution:{backend:'api'},sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}],
  backends:{api:{kind:'openai-responses',baseUrl:'http://127.0.0.1:'+port+'/v1',model:'words',images:false}}})
 const registry=new BackendRegistry(config,memory())
 await registry.run(request({model:'plain'}))
 expect(lookups).toBe(0)
 for(const model of ['words','vision','unlisted']){
  await registry.run(request({model,directTurn:true,onTool:async()=>({success:true,contentItems:[
   {type:'inputImage',imageUrl:'data:image/png;base64,dGVzdA=='},{type:'inputText',text:'caption'},
  ]})}))
  const text=JSON.stringify(bodies.at(-1))
  expect(text).toContain('caption')
  expect(text.includes('dGVzdA==')).toBe(model!=='words')
  expect(text.includes('could not read this image')).toBe(model==='words')
 }
 expect(lookups).toBe(1)
})

it.each([...kinds,'gemini'] as const)('%s ignores the retired images switch for new and saved connections',kind=>{
 for(const images of [false,true,undefined]){
  const parsed=backendDefinition.parse({kind,model:'custom',baseUrl:'http://localhost:9898/v1',images}) as ApiDefinition
  expect(parsed).not.toHaveProperty('images')
  expect(new ApiModel('test',parsed,memory(),5000).describe().images).toBe(true)
 }
})

it.each(kinds)('%s continues once without an unsupported image and keeps tool evidence on resume',async kind=>{
 const bodies:any[]=[],store=memory()
 const fixture=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  bodies.push(JSON.parse(body))
  res.setHeader('content-type','application/json')
  if(bodies.length===2){
   res.writeHead(400).end(JSON.stringify({error:{code:'invalid_request_error',message:'This endpoint does not support image inputs.'}}))
   return
  }
  res.end(JSON.stringify(bodies.length===1
   ?output(kind,'',[{id:'photo',name:'read_marker',args:{path:'image'}}])
   :output(kind,'{"answer":"continued"}')))
 })
 servers.push(fixture)
 await new Promise<void>(resolve=>fixture.listen(0,'127.0.0.1',resolve))
 const port=(fixture.address() as {port:number}).port
 const model=new ApiModel('test',definition(kind,'http://127.0.0.1:'+port,{images:false}),store,5000)
 let invoked=0
 const input=request({directTurn:true,role:'subagent',onTool:async()=>{
  invoked++
  return {success:true,contentItems:[{type:'inputText',text:'kept caption'},{type:'inputImage',imageUrl:'data:image/png;base64,dGVzdA=='}]}
 }})
 const result=await model.run(input)
 await model.run({...input,threadId:result.threadId,input:'Continue with text'})
 expect(invoked).toBe(1)
 expect(bodies).toHaveLength(4)
 expect(JSON.stringify(bodies[1])).toContain('dGVzdA==')
 for(const wire of bodies.slice(2)){
  expect(JSON.stringify(wire)).not.toContain('dGVzdA==')
  expect(JSON.stringify(wire)).toContain('could not read this image')
  expect(JSON.stringify(wire)).toContain('kept caption')
 }
 expect(JSON.stringify(store.get<any>('backend-thread',result.threadId).effects.photo.result)).toContain('dGVzdA==')
})

it.each(kinds)('%s preserves tool/image ordering and applies prompt refresh and steering at the next step',async kind=>{
 let n=0,control:any
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR5cAAAAASUVORK5CYII='
 const f=await server(b=>{
  if(++n===1)return output(kind,'',[{id:'image',name:'read_marker',args:{path:'image'}},{id:'text',name:'read_marker',args:{path:'text'}}])
  expect(JSON.stringify(b)).toContain('updated-instructions');expect(JSON.stringify(b)).toContain('steering-marker');expect(results(kind,b)).toHaveLength(2)
  if(kind==='openai-chat'){const m=b.messages,first=m.findIndex((x:any)=>x.role==='tool');expect(m[first+1].role).toBe('tool');expect(m[first+2].content[1].type).toBe('image_url')}
  if(kind==='anthropic')expect(results(kind,b)[0].content[0].source.media_type).toBe('image/png')
  if(kind==='openai-responses')expect(results(kind,b)[0].output[0]).toMatchObject({type:'input_image',image_url:png})
  return output(kind,'{"answer":"image-handled"}')
 })
 await new ApiModel('test',definition(kind,f.url),memory(),10000).run(request({onActive:c=>control=c,onTool:async(_name,args)=>{await control.refresh('updated-instructions');await control.steer('steering-marker');return {success:true,contentItems:(args as any).path==='image'?[{type:'inputImage',imageUrl:png}]:[{type:'inputText',text:'text-marker'}]}}}))
})
it.each([{turn:5000,request:3000},{turn:0,request:0}])('cancels an in-flight API request with deadlines $turn/$request and retains an interrupted turn',async deadlines=>{
 let received!:()=>void
 const started=new Promise<void>(resolve=>{received=resolve})
 const f=await server(()=>{received();return new Promise(()=>{})}),store=memory()
 const model=new ApiModel('test',definition('openai-chat',f.url,{requestTimeoutMs:deadlines.request}),store,deadlines.turn)
 let thread=''
 await expect(model.run(request({onThread:id=>thread=id,onActive:c=>{void started.then(()=>c.interrupt())}}))).rejects.toThrow()
 expect((await model.history(thread,tmpdir())).turns[0].status).toBe('interrupted')
})
it('rejects unsafe endpoints and protocol-owned parameter overrides before network access',()=>{
 for(const baseUrl of ['http://example.com/v1','https://key:secret@example.com','https://example.com/v1?api_key=x'])expect(()=>definition('openai-chat',baseUrl)).toThrow()
 for(const parameters of [{messages:[]},{tools:[]},{model:'override'},{store:true},{n:5},{max_completion_tokens:1000000}])expect(()=>definition('openai-chat','https://example.com',{parameters})).toThrow('cannot replace')
 for(const parameters of [{output_config:{format:{}}},{text:{format:{}}}])expect(()=>definition('openai-chat','https://example.com',{parameters})).toThrow('managed by Roppo')
})
it.each(['anthropic','openai-responses'] as const)('%s preserves provider output options alongside the managed response schema',async kind=>{
 const parameters=kind==='anthropic'?{thinking:{type:'disabled'},output_config:{effort:'high'}}:{text:{verbosity:'low'}}
 const f=await server(body=>{if(kind==='anthropic'){expect(body.thinking).toEqual({type:'disabled'});expect(body.output_config).toMatchObject({effort:'high',format:{schema}})}else expect(body.text).toMatchObject({verbosity:'low',format:{schema}});return output(kind,'{"answer":"valid"}')})
 await new ApiModel('test',definition(kind,f.url,{parameters,outputFormat:'json-schema'}),memory(),10000).run(request())
})
it.each(kinds)('%s maps structured output to the protocol-specific server schema field',async kind=>{
 const f=await server(b=>{
  if(kind==='openai-chat')expect(b.response_format.json_schema.schema).toEqual(schema)
  else if(kind==='openai-responses')expect(b.text.format.schema).toEqual(schema)
  else expect(b.output_config.format.schema).toEqual(schema)
  return output(kind,'{"answer":"valid"}')
 })
 await new ApiModel('test',definition(kind,f.url,{outputFormat:'json-schema'}),memory(),10000).run(request())
})
it('enforces the tool-call budget before a large batch can execute any tool',async()=>{
 let calls=0;const f=await server(()=>output('openai-chat','',[{id:'one',name:'read_marker',args:{path:'x'}},{id:'two',name:'read_marker',args:{path:'x'}}]))
 await expect(new ApiModel('test',definition('openai-chat',f.url,{maxToolCalls:1}),memory(),10000).run(request({onTool:async()=>{calls++;return {success:true,contentItems:[]}}}))).rejects.toThrow('budget')
 expect(calls).toBe(0)
})
it.each(kinds.flatMap(kind=>[{kind,separate:false},{kind,separate:true}]))('$kind executes managed subagents without Codex (separate connection=$separate)',async({kind,separate})=>{
 const root=mkdtempSync(join(tmpdir(),'api-delegation-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'delegated-file-marker')
 let childRequests=0
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Delegate',scope:'Delegate reading input.txt',rules:[],ruleAssessments:[],reason:'Synthetic request',targetTicketId:null}))
  const values=results(kind,b).map((r:any)=>{const text=kind==='openai-chat'?r.content:JSON.stringify(kind==='anthropic'?r.content:r.output);try{return JSON.parse(kind==='openai-chat'?text:(kind==='anthropic'?r.content[0].text:r.output[0].text))}catch{return {raw:text}}})
  const ready={state:'ready',summary:'Delegation complete',reply:'delegated-file-marker',question:null,askedBy:null,handbacks:[],decision:null}
  if(instructions.includes('You are a managed subagent')){childRequests++;expect(b.model).toBe(separate?'child-model':'parent-model');expect(b.parent_option).toBe(separate?undefined:true);return JSON.stringify(values).includes('delegated-file-marker')?output(kind,JSON.stringify(ready)):output(kind,'',[{id:'child-read',name:'resource_read',args:{resource:'files/input.txt'}}])}
  const job=values.find((v:any)=>v.id&&v.kind==='agent')
  if(!job)return output(kind,'',[{id:'spawn',name:'agent_spawn',args:{prompt:'Read input.txt using resources, report its contents.',requestId:'child-one'}}])
  const latest=values.filter((v:any)=>v.id===job.id).at(-1)
  if(latest.state==='completed')return output(kind,JSON.stringify(ready))
  return output(kind,'',[{id:'wait-'+values.length,name:'job_control',args:{id:job.id,action:'wait',yieldMs:1000}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api',roles:separate?{subagent:'child'}:{},workers:[{id:'one',backend:'api',model:'parent-model',parameters:{parent_option:true}}]},backends:{api:definition(kind,f.url),child:definition(kind,f.url,{model:'child-model'})},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}]})
 const host=new Runtime(config);hosts.push(host);host.receive('local','operator',{id:'one',thread:'delegation',addressed:true,text:'Delegate reading input.txt to a managed child'})
 for(let i=0;i<200&&!host.store.deliveries().some(d=>d.kind==='reply'&&d.status==='sent');i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 expect(childRequests).toBeGreaterThanOrEqual(2);expect(host.work.list().some(w=>w.kind==='agent'&&w.state==='completed')).toBe(true)
 expect(host.store.deliveries().some(d=>d.kind==='reply'&&d.text==='delegated-file-marker'&&d.status==='sent')).toBe(true)
})
it.each(kinds)('%s runs the actual Runtime routing/file/result/follow-up path with a missing Codex binary',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-runtime-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'api-backend-file-marker')
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Read',scope:'Read input.txt',rules:[],ruleAssessments:[],reason:'Synthetic human request',targetTicketId:null}))
  if(JSON.stringify(results(kind,b)).includes('api-backend-file-marker'))return output(kind,JSON.stringify({state:'ready',summary:'Read actual file',reply:'api-backend-file-marker',question:null,askedBy:null,handbacks:[],decision:null}))
  return output(kind,'',[{id:'read-'+Math.random(),name:'resource_read',args:{resource:'files/input.txt'}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:definition(kind,f.url)},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}]})
 let host=new Runtime(config);hosts.push(host);expect((await host.setup.check()).status).toBe('ok')
 host.receive('local','operator',{id:'one',thread:'topic',addressed:true,text:'Read input.txt'})
 for(let i=0;i<150&&!host.store.deliveries().some(d=>d.kind==='reply'&&d.status==='sent');i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 const ticket=host.store.tickets.list()[0]!,run=host.store.get<any>('run',ticket.id);expect(run.result).toBe('api-backend-file-marker');expect(run.backendId).toBe('api')
 await host.close();hosts.splice(hosts.indexOf(host),1);host=new Runtime(config);hosts.push(host)
 host.receive('local','operator',{id:'two',thread:'topic',addressed:true,text:'Read it again'})
 for(let i=0;i<150&&host.store.tickets.get(ticket.id)!.assignments.length<2;i++){await host.tick();await new Promise(r=>setTimeout(r,5))}
 for(let i=0;i<150&&host.store.tickets.get(ticket.id)!.assignments.at(-1)!.state!=='ended';i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 expect(host.store.get<any>('run',ticket.id).threadId).toBe(run.threadId)
 expect(host.store.tickets.get(ticket.id)!.assignments.at(-1)!.state).toBe('ended')
 await expect(host.takeover(ticket.id)).rejects.toThrow('no native desktop takeover');expect(host.store.get<any>('run',ticket.id).phase).not.toBe('human')
})
it.skipIf(!['darwin','linux'].includes(process.platform)).each(kinds)('%s direct image-capable connection executes a real managed shell through the platform sandbox with no Codex binary',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-shell-'));roots.push(root);const cwd=join(root,'files');mkdirSync(cwd);writeFileSync(join(cwd,'input.txt'),'shell-api-marker')
 let shellCalls=0
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Command',scope:'Write and read result.txt with a sandboxed command',rules:[],ruleAssessments:[],reason:'Synthetic request',targetTicketId:null}))
  const latest=results(kind,b).at(-1)
  if(latest){
    const job=JSON.parse(kind==='openai-chat'?latest.content:(kind==='anthropic'?latest.content:latest.output)[0].text)
    if(job.state==='starting'||job.state==='running'){
      // Completion can supersede a pending wait tool call. Let the worker wake
      // on the completion input, then read the original job's receipt.
      const input=JSON.stringify((kind==='openai-responses'?b.input:b.messages).at(-1))
      if(input.includes('work_completed')&&input.includes(job.id))
        return output(kind,'',[{id:'read',name:'job_control',args:{action:'read',id:job.id}}])
      return output(kind,JSON.stringify({state:'waiting',summary:'Waiting for shell completion',reply:'',question:null,askedBy:null,handbacks:[],decision:null}))
    }
    if(job.state!=='completed'||job.exitCode!==0||!job.output.includes('shell-api-marker'))throw Error('Shell did not return the expected output')
    return output(kind,JSON.stringify({state:'ready',summary:'Command verified',reply:'shell-api-marker',question:null,askedBy:null,handbacks:[],decision:null}))
  }
  shellCalls++
  return output(kind,'',[{id:'shell',name:'workspace_shell',args:{command:'printf shell-api-marker > result.txt; cat result.txt',requestId:'one',yieldMs:0}}])
 })
 const config=configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:{...definition(kind,f.url),images:true}},work:{sandboxDriver:process.platform==='linux'?'bubblewrap':'seatbelt',network:false},sources:[{id:'local',kind:'local',cwd,sandbox:'workspace-write',allowedActors:['operator']}]})
 const host=new Runtime(config);hosts.push(host);host.receive('local','operator',{id:'one',thread:'shell',addressed:true,text:'Write and read result.txt with a sandboxed command'})
 await expect.poll(async()=>{
  await host.tick()
  await host.flush()
  return host.store.deliveries().filter(d=>d.kind==='reply')
 },{timeout:10000,interval:25}).toContainEqual(expect.objectContaining({text:'shell-api-marker',status:'sent'}))
 expect(shellCalls).toBe(1)
 expect(host.work.list()).toEqual([expect.objectContaining({kind:'shell',state:'completed',exitCode:0})])
 expect(host.work.list()[0]!.cwd.startsWith(join(config.stateDir,'work'))).toBe(true)
},15000)

it.each(kinds)('%s assesses proactive messages, delegates and receives results in one persistent Router conversation',async kind=>{
 let step=0
 const decision={action:'accept',title:'Correct label',scope:'Correct the agreed typo',reason:'Agreed correction',rules:['typo'],targetTicketId:null,ruleAssessments:[{id:'typo',matched:true,reason:'Existing copy standard'}],direction:{implementation_requested:true,target_basis:'existing-standard',requires_design_decision:false,evidence:'Match the agreed existing label'},intent_evidence:'Correct the typo on the settings page to the agreed existing label'}
 const wire=await server(body=>{
  const instructions=body.instructions??body.system??body.messages?.[0]?.content??''
  if(!instructions.startsWith('You are the persistent Router'))return output(kind,JSON.stringify({state:'ready',summary:'Fixture checked',reply:'Worker fixture evidence',question:null,askedBy:null,handbacks:[],decision:null}))
  const turns=body.input??body.messages,latest=turns.findLast((m:any)=>m.role==='user'&&typeof m.content==='string')
  if(latest?.content.includes('"kind":"worker_result"'))return output(kind,JSON.stringify({reply:'Router verified fixture evidence'}))
  const actions=[{id:'context',name:'orchestrator_eval',args:{}},{id:'decision',name:'orchestrator_eval_decide',args:decision},{id:'assign',name:'worker_manage',args:{action:'assign',id:'one',revision:0,requestId:'once',text:decision.scope}}]
  const call=actions[step++];return output(kind,JSON.stringify({reply:''}),call?[call]:[])
 })
 const root=mkdtempSync(join(tmpdir(),'router-api-parity-'));roots.push(root)
 const config=configSchema.parse({stateDir:join(root,'state'),port:0,acceptMode:'auto',rules:[{id:'typo',instruction:'Fix agreed copy errors'}],backends:{fixture:{kind,baseUrl:wire.url,model:'fixture'}},execution:{router:{mode:'host',backend:'fixture'},management:{enabled:true},workers:[{id:'one',backend:'fixture'}]},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['alice']}]})
 const host=new Runtime(config);hosts.push(host)
 host.receive('local','alice',{id:'one',thread:'topic',text:'Correct the typo to match the existing label',addressed:false})
 for(let i=0;i<400&&!host.store.deliveries().some(d=>d.text==='Router verified fixture evidence');i++){await host.tick();await new Promise(r=>setTimeout(r,5))}
 expect(host.routerIngress.get('local:one')?.state).toBe('accepted');expect(host.store.tickets.list()).toHaveLength(1)
 expect(host.store.deliveries().filter(d=>!d.channel.address.routerInbox).map(d=>d.text)).toEqual(['Router verified fixture evidence'])
 const router=host.store.list<any>('router-session')[0],thread=host.store.get<any>('backend-thread',router.threadId)
 expect(thread.turns).toHaveLength(2);expect(thread.turns[0].items.filter((i:any)=>i.type==='functionCall').map((i:any)=>i.name)).toEqual(['orchestrator_eval','orchestrator_eval_decide','worker_manage'])
 expect(host.store.list('backend-thread')).toHaveLength(2)
})
it.each(kinds)('%s keeps ephemeral memory runs tool-free and does not retain their payload',async kind=>{
 const f=await server(()=>output(kind,'{"answer":"done"}')),store=memory(),model=new ApiModel('test',definition(kind,f.url),store,10000)
 const result=await model.run(request({role:'router',ephemeral:true,tools:[],input:'synthetic sensitive memory input'}))
 expect(store.get('backend-thread',result.threadId)).toBeUndefined()
 expect(JSON.stringify(f.requests[0].body.tools??[])).not.toContain('backend_recall')
 await expect(model.run(request({ephemeral:true,threadId:result.threadId}))).rejects.toThrow('cannot resume')
})
it.each(kinds)('%s preserves structured business terms through the actual Runtime report path',async kind=>{
 const root=mkdtempSync(join(tmpdir(),'api-decision-'));roots.push(root)
 const decision={target:{label:'Local report proposal',version:'v2'},amount:{value:'12.50',currency:'USD'},recipient:{id:'local-reviewer',label:'Local reviewer'},validForSeconds:7200}
 const f=await server(b=>{
  const instructions=kind==='anthropic'?b.system:kind==='openai-responses'?b.instructions:b.messages[0].content
  if(instructions.includes('"targetTicketId"'))return output(kind,JSON.stringify({action:'accept',title:'Review report',scope:'Ask a local question only',rules:[],ruleAssessments:[],reason:'Synthetic human request',targetTicketId:null}))
  return output(kind,JSON.stringify({state:'blocked',summary:'Choose a local proposal.',reply:'Choose a local proposal.',question:'Use this report?',askedBy:null,handbacks:[],decision}))
 })
 const host=new Runtime(configSchema.parse({stateDir:join(root,'state'),codex:'/missing/codex',execution:{backend:'api'},backends:{api:definition(kind,f.url)},work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]}));hosts.push(host)
 host.receive('local','operator',{id:'one',thread:'topic',addressed:true,text:'Ask me which local proposal to use.'})
 for(let i=0;i<200&&!host.store.list('business-decision').length;i++){await host.tick();await host.flush();await new Promise(r=>setTimeout(r,5))}
 const records=host.store.list<any>('business-decision');expect(records).toHaveLength(1)
 expect(records[0]).toMatchObject({status:'pending',actor:{source:'local',id:'operator'},target:{...decision.target,amount:decision.amount,recipient:decision.recipient}})
 expect(records[0].expiresAt-records[0].createdAt).toBe(7200000);expect(host.store.list('approval')).toEqual([])
})

it('requires an isolated activation and keeps a plain evidence reader tool-free',async()=>{
 const endpoint=await server(()=>output('openai-responses','2,4'))
 const model=new ApiModel('local',definition('openai-responses',endpoint.url),memory(),5000)
 const base=request({role:'worker',tools:[],suppliedText:true,allowNativeTools:false,sandbox:'read-only'})
 for(const override of [{threadId:'old'},{role:'router' as const},{onTool:async()=>({success:true,contentItems:[]})},{allowNativeTools:true}]){
  await expect(model.run({...base,...override})).rejects.toThrow('fresh, tool-free')
 }
 expect(endpoint.requests).toHaveLength(0)
 expect((await model.run(base)).text).toBe('2,4')
 expect(endpoint.requests[0]!.body.instructions).toBe(base.instructions)
 expect(endpoint.requests[0]!.body.tools??[]).toEqual([])
})

async function answerQuestion(runId:string) {
 const {liveHarnessTurnStore}=await import('../src/backends/harness-turn-store.ts')
 await expect.poll(()=>liveHarnessTurnStore(runId)?.pendingCards().length,{timeout:2500,interval:10}).toBe(1)
 const store=liveHarnessTurnStore(runId)!
 const card=store.pendingCards()[0]!
 expect(card.request.question).toBe('Color?')
 store.decideQuestion(store.principal!,runId,{id:card.id,answer:'blue'})
}

it('offers SDK questions in Direct API calls and distinguishes answers from rejected calls',async()=>{
 const kind='openai-chat',runId=crypto.randomUUID()
 const wire=await server(body=>{
  const n=results(kind,body).length
  if(n>1)return output(kind,'finished')
  return output(kind,'',[{id:'q'+n,name:'ask_user',args:n?{}:{question:'Color?'}}])
 })
 const model=new ApiModel('test',definition(kind,wire.url),memory(),5000)
 const hostCalls:string[]=[]
 let changes=0
 const run=model.run(request({directTurn:true,schema:{},onHarnessCardsChanged(){changes++},harnessTask:{runId,sessionId:'chat',taskId:'task'},
  onTool:async name=>{hostCalls.push(name);throw Error('Not a host question')},
 }))
 const [result]=await Promise.all([run,answerQuestion(runId)])
 expect(result.text).toBe('finished')
 expect(wire.requests[0].body.tools.map((t:any)=>t.function.name)).toEqual(['read_marker','backend_recall','ask_user'])
 const [answer,rejection]=results(kind,wire.requests.at(-1).body)
 expect(JSON.parse(answer.content)).toEqual({answered:true,answer:'blue'})
 expect(rejection.content).toMatch(/^Tool error:/)
 expect(hostCalls).toEqual([])
 expect(changes).toBe(2)
})

it('offers native Codex the same SDK question and forwards its success and rejection receipts',async()=>{
 const {runCodexDirect}=await import('../src/backends/codex-direct.ts')
 const runId=crypto.randomUUID()
 const run=runCodexDirect({async run(r){
  expect(r.tools?.map(t=>t.name)).toEqual(['read_marker','ask_user'])
  const answer=await r.onTool!('ask_user',{question:'Color?'},'native-ask')
  expect(answer.success).toBe(true)
  expect(JSON.parse(answer.contentItems[0]!.text!)).toEqual({answered:true,answer:'blue'})
  expect((await r.onTool!('ask_user',{},'bad')).success).toBe(false)
  return {text:'finished',threadId:'thread',turnId:'turn'}
 }},request({directTurn:true,schema:{},harnessTask:{runId,sessionId:'chat',taskId:'task'},signal:AbortSignal.timeout(5000)}),'native')
 await Promise.all([run,answerQuestion(runId)])
})

it('does not expose SDK questions outside eligible Direct conversations or in report-only steps',async()=>{
 const kind='openai-chat'
 const wire=await server(()=>output(kind,'done'))
 const model=new ApiModel('test',definition(kind,wire.url),memory(),5000)
 const harnessTask={runId:'run',sessionId:'chat',taskId:'task'}
 for(const extra of [{},{harnessTask,harnessQuestions:false},{harnessTask,options:{tools:[]}},
  {harnessTask,objective:{admit:()=> 'report' as const}}]){
  await model.run(request({directTurn:true,schema:{},...extra}))
  expect(JSON.stringify(wire.requests.at(-1).body)).not.toContain('ask_user')
 }
})

it.each(kinds)('retains completed %s results in a fork without inheriting the in-flight action',async kind=>{
 let parent='',child='',hostCalls=0
 const records=memory()
 const wire=await server(body=>{
  const n=results(kind,body).length
  if(!n)return output(kind,'',[{id:'read',name:'read_marker',args:{path:'read'}}])
  if(n===1)return output(kind,'',[{id:'delegate',name:'read_marker',args:{path:'delegate'}}])
  if(n===2&&JSON.stringify(body).includes('child query'))
   return output(kind,'',[{id:'page',name:'backend_recall',args:{callId:'read'}}])
  return output(kind,'done')
 })
 const model=new ApiModel('test',definition(kind,wire.url,{maxContextBytes:12000}),records,5000)
 const base=request({directTurn:true,schema:{}})
 await model.run({...base,onThread:id=>{parent=id},onTool:async(_name,_args,id)=>{
  hostCalls++
  if(id==='delegate'){
   const fork=await model.run({...base,forkFromThreadId:parent,input:'child query'})
   child=fork.threadId
  }
  return {success:true,contentItems:[{type:'inputText',text:JSON.stringify({marker:id+'x'.repeat(3400)})}]}
 }})
 expect(hostCalls).toBe(2)
 const effects=records.get<any>('backend-thread',child).effects
 expect(effects.read.state).toBe('inherited')
 expect(effects.delegate).toBeUndefined()
 expect(effects.page.result.success).toBe(true)
 expect(effects.page.result.contentItems[0].text).toContain('readxxx')
 expect(JSON.parse(effects.page.result.contentItems[0].text).nextOffset).toBeGreaterThan(0)
 expect(records.get<any>('backend-thread',parent).effects.read.state).toBe('completed')
 expect(records.get<any>('backend-thread',parent).effects.page).toBeUndefined()
 expect(JSON.stringify(results(kind,wire.requests[2].body))).toContain('callId=read.')
 expect(JSON.stringify(results(kind,wire.requests[3].body))).toContain('readxxx')
})

it.each(['read1',undefined])('recalls clipped Gemini results with provided or generated id %s',async id=>{
 const records=memory()
 let n=0,retained=''
 const wire=await server(body=>{
  const reply=(part:unknown)=>({candidates:[{finishReason:'STOP',content:{role:'model',parts:[part]}}]})
  if(++n===1)return reply({functionCall:{id,name:'read_marker',args:{path:'marker'}}})
  if(n===2){
   retained=body.contents.at(-1).parts[0].functionResponse.response.output.callId
   return reply({functionCall:{id:'page',name:'backend_recall',args:{callId:retained,limit:180}}})
  }
  return reply({text:'done'})
 })
 const def=backendDefinition.parse({kind:'gemini',baseUrl:wire.url+'/v1',model:'fixture-model',maxContextBytes:12000}) as ApiDefinition
 const model=new ApiModel('test',def,records,5000)
 const result=await model.run(request({directTurn:true,schema:{},onTool:async()=>({
  success:true,contentItems:[{type:'inputText',text:JSON.stringify({marker:'x'.repeat(3400)})}],
 })}))
 expect(retained).toBeTruthy()
 expect(retained).not.toBe('undefined')
 if(id)expect(retained).toBe(id)
 expect(records.get<any>('backend-thread',result.threadId).effects[retained].state).toBe('completed')
 expect(wire.requests[2].body.contents.at(-1).parts[0].functionResponse.response.output.text).toContain('marker')
})

it('indexes Gemini web history by its original call ID',async()=>{
 const {webHistory}=await import('../src/backends/web-history.ts')
 const text=JSON.stringify({candidates:[{url:'https://example.invalid/',snippet:'x'.repeat(3000)}]})
 const indexes=webHistory({messages:[{role:'tool',callId:'gemini',content:text}],turns:[{wireStart:1}],
  effects:{gemini:{webEvidence:'search',result:{success:true,contentItems:[{type:'inputText',text}]}}}},'focused')
 expect(JSON.parse(indexes.get('gemini')!)).toMatchObject({status:'evidence_index',callId:'gemini'})
})

it('keeps the typed delegation envelope and repairs double-encoded values before SDK validation',async()=>{
 const roles=['research-ideation','research-planning','research-review','paper-figures','paper-writing'].map(id=>({id}))
 const tool=delegateTool(roles,true,undefined,false,true,true,true,true)
 const tasks=[{template:roles[0]!.id,task:'Investigate',files:[],commands:false}]
 const args={tasks:JSON.stringify(tasks),background:'true',wakeOnCompletion:'true'}
 const seen:unknown[]=[]
 const prepared=withDirectToolSurface(request({directTurn:true,schema:{},tools:[tool],
   onTool:async(_name,input)=>{seen.push(input);return {success:true,contentItems:[{type:'inputText',text:'accepted'}]}}
 }))
 const props=(prepared.tools!.find(t=>t.name==='direct_delegate')!.inputSchema as any).properties
 // With no per-run grant the schema exposes the host capacity, independent of the default team size.
 expect(props.tasks).toMatchObject({type:'array',maxItems:maxSubagents,items:{type:'object',required:expect.arrayContaining(['task'])}})
 expect(props.readers).toMatchObject({minimum:2,maximum:maxSubagents})
 expect(props.wait.anyOf).toEqual([{type:'integer',minimum:1,maximum:300},{type:'string',enum:['background','wake']}])
 for(const key of ['background','yieldMs','wakeOnCompletion'])expect(props).not.toHaveProperty(key)
 const fixture=await server(body=>body.input.some((i:any)=>i.type==='function_call_output')
   ?output('openai-responses','Done'):output('openai-responses','',[{id:'assignment',name:'direct_delegate',args}]))
 const model=new ApiModel('test',definition('openai-responses',fixture.url),memory(),5000)
 expect((await model.run(prepared)).text).toBe('Done')
 expect(seen).toEqual([{tasks,background:true,wakeOnCompletion:true}])
 const wire=fixture.requests[0].body.tools.find((tool:any)=>tool.name==='direct_delegate')
 expect(wire.parameters.properties).toEqual(props)
 const sent=fixture.requests[1].body.input.find((i:any)=>i.call_id==='assignment'&&i.type==='function_call')
 expect(JSON.parse(sent.arguments)).toEqual(args)
 for(const bad of [{tasks:'[]'},{tasks:'broken'},{tasks:JSON.stringify(Array(maxSubagents+1).fill(tasks[0]))},
   {tasks:JSON.stringify([{task:'x',commands:'true'}])},{tasks:JSON.stringify([{task:'x',template:'unknown'}])},
   {...args,background:'yes'},{...args,background:1},{...args,wakeOnCompletion:'false'}]){
   expect((await prepared.onTool!('direct_delegate',bad,'invalid')).success).toBe(false)
 }
 expect(seen).toHaveLength(1)
 const atLimit=Array.from({length:maxSubagents},(_,i)=>({...tasks[0],task:'Read '+i}))
 expect((await prepared.onTool!('direct_delegate',{tasks:JSON.stringify(atLimit)},'at-limit')).success).toBe(true)
 expect(seen).toHaveLength(2)
})

it.each([...kinds,'gemini'] as const)('%s sends a single wait choice and accepts old millisecond waits off-wire',async kind=>{
 const tool=delegateTool([],false)
 const tasks=[{task:'Read',inputs:[]}]
 const seen:unknown[]=[]
 const prepared=withDirectToolSurface(request({directTurn:true,schema:{},tools:[tool],onTool:async(_name,args)=>{
   seen.push(args)
   return {success:true,contentItems:[{type:'inputText',text:'accepted'}]}
 }}))
 const waits=[{wait:1},{wait:300},{wait:'background'},{wait:'wake'},{yieldMs:1,background:false}]
 let n=0
 const calls=waits.map((fields,i)=>({id:'assignment-'+i,name:'direct_delegate',args:{tasks,...fields}}))
 const fixture=await server(()=>{
   const done=n++>0
   if(kind==='gemini')return {candidates:[{finishReason:'STOP',content:{role:'model',
     parts:done ? [{text:'Done'}] : calls.map(functionCall=>({functionCall}))}}]}
   return done ? output(kind,'Done') : output(kind,'',calls)
 })
 const def=backendDefinition.parse({kind,baseUrl:fixture.url+'/v1',model:'fixture-model'}) as ApiDefinition
 const model=new ApiModel('test',def,memory(),5000)
 expect((await model.run(prepared)).text).toBe('Done')
 expect(seen).toEqual(waits.map(fields=>({tasks,...fields})))
 const items=fixture.requests[0].body.tools.flatMap((t:any)=>t.functionDeclarations??t.function??t)
 const spec=items.find((tool:any)=>tool.name==='direct_delegate')
 const schema=spec.parameters??spec.input_schema??spec.parametersJsonSchema
 expect(schema.additionalProperties).toBe(false)
 expect(Object.keys(schema.properties).sort()).toEqual(['tasks','wait'])
 expect(schema.properties.wait.anyOf[0]).toMatchObject({type:'integer',minimum:1,maximum:300})
 let offset=0,definitionText=''
 do{
   const page=await prepared.onTool!('tool_describe',{name:'direct_delegate',offset},'describe-'+offset)
   expect(page.success).toBe(true)
   const part=JSON.parse(page.contentItems[0]!.text!)
   definitionText+=part.text
   offset=part.nextOffset
 }while(offset!=null)
 expect(Object.keys(JSON.parse(definitionText).inputSchema.properties).sort()).toEqual(['tasks','wait'])
 for(const wait of [0,1.5,301,'30',true,null]){
   expect((await prepared.onTool!('direct_delegate',{tasks,wait},'invalid')).success).toBe(false)
 }
 expect(seen).toHaveLength(waits.length)
})

it.each(['nested','planning'] as const)('keeps %s delegation unable to request a background wake',async mode=>{
 const tool=delegateTool([],false,{nested:mode==='nested',project:true,commands:false,proposals:false,
   localFileAccess:false,writable:false,web:[]},mode==='planning')
 const seen:unknown[]=[]
 const prepared=withDirectToolSurface(request({directTurn:true,schema:{},tools:[tool],onTool:async(_name,args)=>{
   seen.push(args)
   return {success:true,contentItems:[{type:'inputText',text:'ok'}]}
 }}))
 const spec=prepared.tools!.find(t=>t.name==='direct_delegate')!
 expect(JSON.stringify(spec)).not.toContain('wake')
 const tasks=[{task:'Read',inputs:[]}]
 for(const extra of [{wait:'wake'},{background:true,wakeOnCompletion:true}]){
   expect((await prepared.onTool!('direct_delegate',{tasks,...extra},'no')).success).toBe(false)
 }
 for(const wait of [3,'background'])
   expect((await prepared.onTool!('direct_delegate',{tasks,wait},'ok')).success).toBe(true)
 expect(seen).toHaveLength(2)
})

it('returns scoped, terminal feedback through SDK receipts and describes only enabled controls',async()=>{
 const tool=delegateTool([],true,{
  nested:true,project:false,writable:true,commands:false,localFileAccess:false,proposals:true,web:['web_read'],
 },false,false,true)
 const prepared=withDirectToolSurface(request({directTurn:true,directCodeMode:true,schema:{},tools:[tool],
  onTool:async()=>{throw Error('no task should be dispatched')},
 }))
 const spec=prepared.tools!.find(t=>t.name==='direct_delegate')!
 const fields=(spec.inputSchema as any).properties.tasks.items.properties
 for(const key of ['workspaceTask','commands','startingPaths','localFileAccess'])expect(fields).not.toHaveProperty(key)
 expect(fields.requires.items.enum ?? [fields.requires.items.const]).toEqual(['web_read'])
 expect(spec.description).not.toMatch(/startingPaths|commands=true|workspaceTask/)
 const lookup=(name:string)=>prepared.onTool!('tool_describe',{name},name)
 const control=await lookup('code_mode')
 expect(control.success).toBe(true)
 expect(control.contentItems[0]?.text).toContain('source')
 const absent=await lookup('workspace_shell')
 expect(absent.success).toBe(false)
 expect(JSON.parse(absent.contentItems[0]!.text!)).toMatchObject({retryable:false,executed:false,status:'tool_unavailable'})
 const fixture=await server(body=>body.input.some((i:any)=>i.type==='function_call_output')
  ?output('openai-responses','Done'):output('openai-responses','',[
    {id:'legacy',name:'direct_delegate',args:{tasks:[{task:'plot',workspaceTask:'explore',commands:true}]}},
    {id:'restricted',name:'direct_delegate',args:{tasks:[{task:'plot',commands:true}]}},
  ]))
 const model=new ApiModel('test',definition('openai-responses',fixture.url),memory(),5000)
 await model.run(prepared)
 const receipts=fixture.requests[1].body.input.filter((i:any)=>i.type==='function_call_output')
 expect(receipts).toHaveLength(2)
 const results=JSON.stringify(receipts)
 expect(results).toContain('unsupported_workspace_mode')
 expect(results).toContain('delegation_grant_unavailable')
 expect(results).not.toContain('startingPaths')
})

it.each(kinds)('%s Gemini CLI loop recovery preserves tool pairing and sends the feedback once',async kind=>{
 let step=0, dispatched=0
 const wire=await server(()=>++step<=5 ? output(kind,'',[{id:'call'+step,name:'read_marker',args:{path:'same'}}]) : output(kind,'corrected'))
 const model=new ApiModel('fixture',definition(kind,wire.url,{maxSteps:9}),memory(),5000)
 const result=await model.run(request({directTurn:true,schema:{},loopDetection:'gemini',
   onTool:async()=>{dispatched++;return {success:true,contentItems:[{type:'inputText',text:'ok'}]}}
 }))
 expect(dispatched).toBe(4)
 expect(result.text).toBe('corrected')
 const last=JSON.stringify(wire.requests.at(-1)?.body)
 expect(last.match(/System: Potential loop detected/g)).toHaveLength(1)
 expect(last).toContain('executed')
 expect(last).toContain('call5')
})
it('rechecks live steering before accepting the previous answer',async()=>{
 let count=0,steer:NonNullable<Parameters<NonNullable<ModelRequest['onActive']>>[0]>
 const wire=await server(async()=>{
   if(++count===1){await steer.steer('use the new plan');return output('openai-chat','stale')}
   return output('openai-chat','current')
 })
 const model=new ApiModel('live',definition('openai-chat',wire.url),memory(),5000)
 const result=await model.run(request({directTurn:true,schema:{},onActive:control=>{steer=control}}))
 expect(result.text).toBe('current')
 expect(JSON.stringify(wire.requests.at(-1)?.body)).toContain('use the new plan')
 await expect(steer!.steer('late')).rejects.toThrow(/no longer accepts/)
})

it.each([undefined,0.89,0.95])('Gemini CLI model check respects opt-in and confirmation (%s)',async confidence=>{
 let main=0
 const inspected:string[]=[]
 const part=(value:object)=>({candidates:[{finishReason:'STOP',content:{role:'model',parts:[value]}}]})
 const wire=await server((body,path)=>{
   if(path.includes('gemini-3-')){
     const flash=path.includes('flash')
     inspected.push((flash?'flash':'pro')+':'+main)
     return part({text:JSON.stringify({unproductive_state_confidence:flash?0.95:confidence,unproductive_state_analysis:'same state'})})
   }
   return ++main<=29 ? part({functionCall:{name:'read_marker',id:'c'+main,args:{path:'file'+main}}}) : part({text:'done'})
 })
 const def=backendDefinition.parse({kind:'gemini',baseUrl:wire.url+'/v1',model:'fixture-model',maxSteps:40}) as ApiDefinition
 const result=await new ApiModel('test',def,memory(),15000).run(request({directTurn:true,schema:{},
   ...(confidence!==undefined && {loopDetection:'gemini'}),
   onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'last evidence'}]})
 }))
 expect(result.text).toBe('done')
 expect(inspected).toEqual(confidence===undefined?[]:['flash:29','pro:29'])
 for(const {body} of wire.requests.filter(r=>r.path.includes('gemini-3-'))){
   expect(body.tools?.length??0).toBe(0)
   expect(JSON.stringify(body)).toContain('original_user_request')
   expect(JSON.stringify(body)).toContain('last evidence')
   expect(JSON.stringify(body)).toContain('file29')
   expect(JSON.stringify(body)).not.toContain('"file1"')
 }
 expect(JSON.stringify(wire.requests.at(-1)?.body).includes('System: Potential loop detected')).toBe(confidence===0.95)
})

it('Gemini CLI second match closes pending call IDs without replay on the next turn',async()=>{
 let step=0, dispatched=0, threadId=''
 const store=memory()
 const wire=await server(()=>++step<=6 ? output('openai-chat','',[{id:'call'+step,name:'read_marker',args:{path:'same'}}]) : output('openai-chat','new answer'))
 const model=new ApiModel('fixture',definition('openai-chat',wire.url,{maxSteps:9}),store,5000)
 await expect(model.run(request({directTurn:true,schema:{},loopDetection:'gemini',onThread:id=>{threadId=id},
   onTool:async()=>{dispatched++;return {success:true,contentItems:[{type:'inputText',text:'ok'}]}}
 }))).rejects.toThrow(/Loop detected again/)
 expect(dispatched).toBe(4)
 const thread=store.get<any>('backend-thread',threadId)
 expect(thread.pending).toBeUndefined()
 expect(thread.turns.at(-1).harnessAudit.events.filter((e:any)=>e.type==='task.loop_detected').map((e:any)=>e.data.stopped)).toEqual([false,true])
 const next=await model.run(request({directTurn:true,schema:{},threadId,input:'continue'}))
 expect(next.text).toBe('new answer')
 const receipt=wire.requests.at(-1)?.body.messages.find((m:any)=>m.tool_call_id==='call6')
 expect(receipt.content).toContain('"executed":false')
})

it.each([undefined,'off','gemini'] as const)('Direct config enables Gemini CLI detection only by explicit opt-in (%s)',async mode=>{
 let step=0, dispatched=0
 const wire=await server(()=>++step<=5 ? output('openai-chat','',[{id:'c'+step,name:'read_marker',args:{path:'same'}}]) : output('openai-chat','done'))
 const config=configSchema.parse({execution:{backend:'api',direct:{loopDetection:mode}},
   sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}],
   backends:{api:{kind:'openai-chat',baseUrl:wire.url+'/v1',model:'fixture-model',maxSteps:9}}})
 const registry=new BackendRegistry(config,memory())
 const result=await registry.run(request({directTurn:true,schema:{},onTool:async()=>{
   dispatched++;return {success:true,contentItems:[{type:'inputText',text:'observed'}]}
 }}))
 expect(result.text).toBe('done')
 expect(dispatched).toBe(mode==='gemini'?4:5)
 expect(JSON.stringify(wire.requests).includes('Potential loop detected')).toBe(mode==='gemini')
})

it.each([
 {label:'no Direct settings',direct:undefined,cache:true,discovery:true},
 {label:'other settings only',direct:{historyCollapse:'off'},cache:true,discovery:true},
 {label:'cache off',direct:{promptCache:'off'},cache:false,discovery:true},
 {label:'discovery off',direct:{toolDiscovery:'off'},cache:true,discovery:false},
 {label:'both off',direct:{promptCache:'off',toolDiscovery:'off'},cache:false,discovery:false},
 {label:'per-request opt-out',direct:{promptCache:'codex',toolDiscovery:'codex'},override:'off',cache:false,discovery:false},
 {label:'per-request opt-in',direct:{promptCache:'off',toolDiscovery:'off'},override:'codex',cache:true,discovery:true},
] as const)('Direct Responses resolves cache identity and tool parameters independently ($label)',async test=>{
 const root=mkdtempSync(join(tmpdir(),'direct-defaults-'));roots.push(root)
 const wire=await server(body=>results('openai-responses',body).length
   ?output('openai-responses','done')
   :output('openai-responses','',[{id:'lookup',name:'tool_search',args:{query:'custom_marker'}}]))
 const config=configSchema.parse({stateDir:join(root,'state'),work:{sandboxDriver:'disabled'},
   execution:{backend:'api',direct:test.direct},backends:{api:definition('openai-responses',wire.url)},
   sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
 const host=new Runtime(config);hosts.push(host)
 const tool={...request().tools![0]!,name:'custom_marker'}
 const run=await host['runModel'](request({cwd:root,directTurn:true,schema:{},tools:[tool],
   ...('override' in test && {promptCache:test.override,toolDiscovery:test.override}),
   onTool:async()=>{throw Error('Searching for a tool must not invoke it')},
 }))
 expect(run.text).toBe('done')
 expect(wire.requests).toHaveLength(2)
 const key=test.cache?run.threadId.split(':').at(-1):undefined
 for(const {body,headers} of wire.requests){
   expect(body.prompt_cache_key).toBe(key)
   expect(headers['session-id']).toBe(key)
 }
 const matches=JSON.parse(results('openai-responses',wire.requests[1].body)[0].output[0].text)
 expect(matches[0].name).toBe('custom_marker')
 expect(matches[0].inputSchema).toEqual(test.discovery?tool.inputSchema:undefined)
})

it.each(kinds)('%s sends no implicit cache identifiers outside Direct Responses',async kind=>{
 const wire=await server(()=>output(kind,'{"answer":"done"}'))
 const config=configSchema.parse({execution:{backend:'api'},backends:{api:definition(kind,wire.url)},
   sources:[{id:'local',kind:'local',cwd:tmpdir(),allowedActors:['operator']}]})
 const registry=new BackendRegistry(config,memory())
 await registry.run(request({directTurn:kind!=='openai-responses'}))
 expect(wire.requests).toHaveLength(1)
 expect(wire.requests[0].body.prompt_cache_key).toBeUndefined()
 expect(wire.requests[0].headers['session-id']).toBeUndefined()
})

it('Codex Responses cache identity stays fixed on resume and changes in a fresh conversation', async () => {
 const wire=await server(()=>output('openai-responses','done'))
 const model=new ApiModel('test',definition('openai-responses',wire.url),memory(),15000)
 const run=(extra:Partial<ModelRequest>={})=>model.run(request({schema:{},directTurn:true,promptCache:'codex',...extra}))
 const first=await run()
 await run({threadId:first.threadId})
 await run()
 await run({promptCache:undefined})
 const keys=wire.requests.map(q=>q.body.prompt_cache_key)
 expect(keys[0]).toBe(first.threadId.split(':').at(-1))
 expect(keys[1]).toBe(keys[0])
 expect(keys[2]).not.toBe(keys[0])
 expect(keys[3]).toBeUndefined()
 expect(wire.requests.map(r=>r.headers['session-id'])).toEqual(keys)
 const custom=new ApiModel('test',definition('openai-responses',wire.url,{parameters:{prompt_cache_key:'custom'},headers:{'Session-Id':'fixed'}}),memory(),15000)
 await custom.run(request({schema:{},directTurn:true,promptCache:'codex'}))
 expect(wire.requests.at(-1)?.headers['session-id']).toBe('fixed')
 expect(wire.requests.at(-1)?.body.prompt_cache_key).toBe('custom')
})

it('Direct collapse keeps originals, accounts for cache and later reads, and can be disabled on resume', async () => {
 const original='X'.repeat(165000)+'ORIGINAL-END'
 let n=0
 const wire=await server(()=>{
   const i=n++
   const response= i<4?output('openai-responses','',[{id:'step'+i,name:'read_marker',args:{path:'file'+i}}]):
     i===4?output('openai-responses','',[{id:'recall',name:'backend_recall',args:{callId:'step0',offset:164950,limit:500}}]):
     output('openai-responses','done')
   response.usage={input_tokens:1000,output_tokens:4,...(i>0&&{input_tokens_details:{cached_tokens:600}})}
   return response
 })
 const store=memory()
 const model=new ApiModel('test',definition('openai-responses',wire.url,{maxSteps:10}),store,18000)
 const result=await model.run(request({directTurn:true,schema:{},historyCollapse:'gemini',
  onTool:async(_,args:any)=>({success:true,contentItems:[{type:'inputText',text:args.path==='file0'?original:'y'.repeat(42000)}]})}))
 const at=(i:number,id:string)=>wire.requests[i].body.input.find((x:any)=>x.type==='function_call_output'&&x.call_id===id).output[0].text
 expect(at(3,'step0')).toBe(original)
 expect(at(4,'step0')).toContain('Tool output collapsed')
 expect(at(5,'step0')).toBe(at(4,'step0'))
 expect(at(5,'recall')).toContain('ORIGINAL-END')
 expect(store.get<any>('backend-thread',result.threadId).collapsedCallIds).toEqual(['step0'])
 const records=(await model.history(result.threadId,tmpdir())).contextSteps!
 expect(records[0]!.nonCachedInputTokens).toBeUndefined()
 expect(records[4]).toMatchObject({nonCachedInputTokens:400,collapsedCalls:1})
 expect(records[5]).toMatchObject({historyReads:1,readsAfterCompaction:1,collapsedCalls:0})
 expect(JSON.stringify(records)).not.toContain('ORIGINAL-END')
 await model.run(request({directTurn:true,schema:{},threadId:result.threadId,historyCollapse:'off'}))
 expect(at(6,'step0')).toBe(original)
 await model.run(request({directTurn:true,schema:{},threadId:result.threadId,historyCollapse:'gemini',directHistory:'full'}))
 expect(at(7,'step0')).toBe(original)
})

it.each(kinds)('%s Pi replays only previously committed safe intent with a current grant',async kind=>{
 let snapshot:any, threadId='',n=0
 const wire=await server(()=>++n===1?output(kind,'',[{id:'old',name:'read_marker',args:{path:'x'}}]):output(kind,'ok'))
 const store=memory(), d=definition(kind,wire.url)
 const original={...request().tools![0]!,effect:'read' as const,replay:'safe' as const}
 const base=request({schema:{},directTurn:true,toolReplay:'pi',tools:[original]})
 const abort=new AbortController()
 await expect(new ApiModel('test',d,store,10000).run({...base,signal:abort.signal,onThread:id=>threadId=id,onTool:async()=>{
   snapshot=store.get('backend-thread',threadId);abort.abort();throw Error('process exited')
 }})).rejects.toThrow()
 expect(snapshot.effects.old.intent).toEqual({replay:'safe',arguments:{path:'x'},restarts:0})
 expect(JSON.stringify(wire.requests[0].body)).not.toContain('"replay"')
 for(const mode of ['safe','off','unsafe','old-policy','missing','revoked','schema','limit','completed','cancelled','fork']){
   const saved=structuredClone(snapshot)
   if(mode==='old-policy')saved.effects.old.intent.replay='unsafe'
   if(mode==='missing')delete saved.effects.old.intent
   if(mode==='limit')saved.effects.old.intent.restarts=4
   if(mode==='completed')Object.assign(saved.effects.old,{state:'completed',result:{success:true,contentItems:[{type:'inputText',text:'retained'}]}})
   if(mode==='cancelled')saved.turns[0].status='interrupted'
   store.put('backend-thread',threadId,saved)
   const calls:unknown[]=[]
   const tools=mode==='revoked'?[]:mode==='schema'?[{...original,inputSchema:{type:'object',required:['token']}}]:
     mode==='unsafe'?[{...original,replay:'unsafe' as const}]:[original]
   const model=new ApiModel('test',d,store,10000)
   await model.run({...base,...(mode==='fork'?{forkFromThreadId:threadId}:{threadId}),
     toolReplay:mode==='off'?'off':'pi',tools,onTool:async(name,args,id)=>{
       calls.push({name,args,id});return {success:true,contentItems:[{type:'inputText',text:'evidence'}]}
     }})
   expect(calls,mode).toEqual(mode==='safe'?[{name:'read_marker',args:{path:'x'},id:'old'}]:[])
   const view=JSON.stringify(results(kind,wire.requests.at(-1).body))
   if(mode==='safe'){
     expect(view).toContain('evidence')
     expect(store.get<any>('backend-thread',threadId).effects.old.state).toBe('completed')
   }
   if(mode==='limit')expect(view).toContain('interrupted 5 times')
   if(mode==='completed')expect(view).toContain('retained')
 }
})

it.each(kinds)('%s Direct Stop gives feedback once, resets across turns and routes SubagentStop separately',async kind=>{
 const events:any[]=[]
 const wire=await server(()=>output(kind,'candidate'))
 const model=new ApiModel('test',definition(kind,wire.url),memory(),10000)
 const stopHooks:NonNullable<ModelRequest['stopHooks']>={
  Stop(input){events.push(input)
    if(!input.stop_hook_active)return {decision:'block',reason:'Evidence outdated.'}
  },
  SubagentStop(input){events.push(input);if(!input.stop_hook_active)return {decision:'block',reason:'Child evidence outdated.'}},
 }
 const base=request({schema:{},directTurn:true,stopHooks})
 const first=await model.run(base)
 expect(events.map(e=>e.stop_hook_active)).toEqual([false,true])
 expect(events[0]).toMatchObject({hook_event_name:'Stop',session_id:first.threadId,turn_id:first.turnId,last_assistant_message:'candidate'})
 expect(JSON.stringify(wire.requests[1].body)).toContain('Evidence outdated.')
 await model.run({...base,threadId:first.threadId})
 await model.run({...base,role:'subagent',stopAgent:{id:'worker1',type:'reviewer'}})
 expect(events.map(e=>e.stop_hook_active)).toEqual([false,true,false,true,false,true])
 expect(events[4]).toMatchObject({hook_event_name:'SubagentStop',agent_id:'worker1',agent_type:'reviewer'})
 expect(wire.requests).toHaveLength(6)
 expect(JSON.stringify(wire.requests[5].body)).toContain('Child evidence outdated.')
})

it('Direct Stop ignores a blank block, handler failures and continue=false, and preserves cancellation',async()=>{
 const wire=await server(()=>output('openai-responses','candidate'))
 const model=new ApiModel('test',definition('openai-responses',wire.url),memory(),5000)
 const run=(hooks:ModelRequest['stopHooks'],signal?:AbortSignal)=>model.run(request({directTurn:true,schema:{},stopHooks:hooks,signal}))
 for(const Stop of [()=>({decision:'block' as const,reason:' '}),()=>{throw Error('failed')},
       ()=>({continue:false,decision:'block' as const,reason:'ignored'})]){
   const done=await run({Stop})
   expect(done.text).toBe('candidate')
   expect((await model.history(done.threadId,tmpdir())).turns[0].items.at(-1).status).toMatch(/failed|stopped/)
 }
 expect(wire.requests).toHaveLength(3)
 const cancel=new AbortController()
 await expect(run({Stop(){cancel.abort(Error('cancelled'));return new Promise<void>(()=>{})}},cancel.signal)).rejects.toThrow()
 expect(wire.requests).toHaveLength(4)
})

it('Direct Stop admits a user update during the callback and keeps it ahead of the stale verdict',async()=>{
 let control:Parameters<NonNullable<ModelRequest['onActive']>>[0],count=0
 const wire=await server(()=>output('openai-responses',++count===1?'draft':'updated'))
 const model=new ApiModel('test',definition('openai-responses',wire.url),memory(),5000)
 const result=await model.run(request({directTurn:true,schema:{},onActive:c=>{control=c},stopHooks:{
   async Stop(){if(count===1){await control.steer('new target');return {decision:'block',reason:'old target'}}},
 }}))
 expect(result.text).toBe('updated')
 const next=JSON.stringify(wire.requests[1].body)
 expect(next).toContain('new target')
 expect(next).not.toContain('old target')
})

it('Direct persists OpenCode subagent metadata at an archive boundary and never mutates the original transcript',async()=>{
 const wire=await server(()=>output('openai-responses','ok'))
 const store=memory()
 const d=definition('openai-responses',wire.url,{maxContextBytes:32000})
 const model=new ApiModel('test',d,store,10000)
 let calls=0
 const base=request({directTurn:true,schema:{},compactionSubagents:()=>{
   calls++
   return [{id:'job-1',status:'running',title:'verify'}]
 }})
 const first=await model.run({...base,input:'z'.repeat(18000)})
 expect(calls).toBe(0)
 await model.run({...base,threadId:first.threadId,input:'continue'})
 expect(JSON.stringify(wire.requests[1].body.input)).toContain('job-1 (running): verify')
 const saved=store.get<any>('backend-thread',first.threadId)
 expect(saved.subagentCheckpoint.subagents).toHaveLength(1)
 expect(JSON.stringify(saved.messages)).not.toContain('<subagents>')
 const resumed=new ApiModel('test',d,store,10000)
 await resumed.run({...base,threadId:first.threadId,input:'continue',compactionSubagents:()=>[]})
 expect(JSON.stringify(wire.requests[2].body.input)).toContain('job-1 (running): verify')
 await resumed.run({...base,threadId:first.threadId,input:'continue',compactionSubagents:undefined})
 expect(JSON.stringify(wire.requests[3].body.input)).not.toContain('<subagents>')
})

it('Claude Stop overrides the ninth consecutive block, resetting the count on a tool call',async()=>{
 let step=0,checks=0
 const wire=await server(()=>++step===2
   ?output('openai-responses','',[{id:'read-once',name:'read_marker',args:{path:'x'}}])
   :output('openai-responses','draft '+step))
 const store=memory()
 const model=new ApiModel('test',definition('openai-responses',wire.url,{maxSteps:16}),store,10000)
 const result=await model.run(request({directTurn:true,schema:{},
  stopHooks:{Stop(){checks++;return {decision:'block',reason:'check again'}}},
  onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'done'}]})}))
 expect(result.text).toBe('draft 11')
 expect(checks).toBe(10)
 expect((await model.history(result.threadId,tmpdir())).turns[0].items.at(-1)).toMatchObject({type:'stopHook',overridden:true})
})

it.each(kinds)('%s overlaps summary generation, isolates calls and keeps steering and raw receipts on resume',async kind=>{
 let release!:()=>void
 const gate=new Promise<void>(resolve=>{release=resolve})
 const store=memory(),usage=new Set<string>(),calls:string[]=[],states:string[]=[]
 let main=0,summaries=0,control:Parameters<NonNullable<ModelRequest['onActive']>>[0]
 const fixture=await server(async body=>{
  const summarizing=JSON.stringify(body).includes('<template>')
  const call=(id:string)=>[{id,name:'read_marker',args:{path:id}}]
  const tokens=(n:number)=>kind==='openai-chat'?{prompt_tokens:n,completion_tokens:30}:{input_tokens:n,output_tokens:30}
  if(summarizing){
   summaries++
   await gate
   return {...(summaries===1?output(kind,'',call('forbidden')):output(kind,'## Objective\n- SOURCE')),usage:tokens(6500)}
  }
  main++
  return {...(main<=2?output(kind,'',call('read-'+main)):output(kind,'done')),usage:tokens([5900,7900,990,1000][main-1]!)}
 })
 const model=new ApiModel('test',definition(kind,fixture.url),store,8000)
 const out=await model.run(request({directTurn:true,schema:{},backgroundCompaction:'opencode',compactionWindowTokens:12000,
  onActive:c=>control=c,onUsage:u=>usage.add(u.id),
  onContextCompaction:state=>{
   states.push(state)
   if(state==='running'){
    void control.steer!('latest direction')
    release()
   }
  },
  onTool:async(_,args)=>{
   calls.push(String((args as {path:string}).path))
   return {success:true,contentItems:[{type:'inputText',text:'z'.repeat(calls.length===1?11500:16000)+' END-EVIDENCE'}]}
  }}))
 expect(out.text).toBe('done')
 expect(calls).toEqual(['read-1','read-2'])
 expect(states).toEqual(['running','completed'])
 expect(summaries).toEqual(2)
 expect([...usage].filter(id=>id.startsWith('compaction:'))).toHaveLength(2)
 const last=JSON.stringify(fixture.requests.at(-1)!.body)
 expect(last).toContain('<conversation-checkpoint>')
 expect(last).toContain('SOURCE')
 expect(last).not.toContain('END-EVIDENCE')
 expect(last.indexOf('latest direction')).toBeGreaterThan(last.indexOf('</conversation-checkpoint>'))
 expect(last).not.toContain('forbidden')
 const raw=store.get<any>('backend-thread',out.threadId)
 expect(raw.contextSteps.at(-1).backgroundSummary.pending).toBe(true)
 expect(JSON.stringify(raw.messages)).toContain('END-EVIDENCE')
 expect(JSON.stringify(raw.messages)).not.toContain('SOURCE')
 await model.run(request({threadId:out.threadId,directTurn:true,schema:{},input:'resume'}))
 const resumed=JSON.stringify(fixture.requests.at(-1)!.body)
 expect(resumed).not.toContain('<conversation-checkpoint>')
 expect(resumed).toContain('END-EVIDENCE')
 await model.backgroundCompactions.close()
})

it.each(['resume','changed','full','off','oversized'])('uses only eligible idle summaries across Direct turns (%s)',async mode=>{
 const kind='openai-responses',store=memory()
 let main=0
 const fixture=await server(body=>{
  const summary=JSON.stringify(body).includes('<template>')
  const text=summary?'## Objective\n- idle'+(mode==='oversized'?'z'.repeat(40000):''):'answer'
  return {...output(kind,text),usage:{input_tokens:summary?9000:++main===1?10500:1000,output_tokens:30}}
 })
 const api=new ApiModel('test',definition(kind,fixture.url,{maxContextBytes:100000}),store,8000)
 const first=await api.run(request({input:'original task',directTurn:true,schema:{},backgroundCompaction:'opencode',compactionWindowTokens:12000}))
 await api.backgroundCompactions.waitForIdle()
 expect(fixture.requests).toHaveLength(2)
 const resumed=new ApiModel('test',api.definition,store,8000,undefined,undefined,api.backgroundCompactions)
 await resumed.run(request({input:'newest task',threadId:first.threadId,directTurn:true,schema:{},
   contextBudget:scopeBudget(28000),backgroundCompaction:mode==='off'?'off':'opencode',compactionWindowTokens:12000,
   ...(mode==='full' && {directHistory:'full'}),...(mode==='changed' && {instructions:'updated'}),
 }))
 const messages=fixture.requests.at(-1)!.body.input
 expect(messages.at(-1)).toEqual({role:'user',content:'newest task'})
 expect(JSON.stringify(messages).includes('<conversation-checkpoint>')).toBe(mode==='resume')
 expect(JSON.stringify(messages).includes('original task')).toBe(mode!=='resume')
 await api.backgroundCompactions.close()
})

it('confirms only exact wake input present in an admitted API request',async()=>{
 const wire=await server(()=>output('openai-responses','done'))
 const model=new ApiModel('test',definition('openai-responses',wire.url),memory(),15000)
 const events:[string,boolean][]=[]
 const input=JSON.stringify({completed:[{id:'receipt',result:{report:'witness'}}]})
 const run=(extra:Partial<ModelRequest>)=>model.run(request({schema:{},directTurn:true,input,
   onWakeInput:(id,ok)=>events.push([id,ok]),...extra}))
 await run({promptMessages:[{role:'user',content:'no receipt'}]})
 expect(events).toEqual([])
 const result=await run({})
 expect(events).toEqual([[result.turnId+':0',false],[result.turnId+':0',true]])
 expect(wire.requests[1].body.input.some((m:any)=>m.content===input)).toBe(true)
})

it.each(['auto','warm','full'] as const)('replays a child report without suppressing explicit reads or changing backend_recall (%s)',async mode=>{
  const text='unchanged line\n'.repeat(96)+'exception'
  const raw=JSON.stringify({id:'job',state:'completed',result:{text,offset:0,characters:text.length,nextOffset:null}})
  const calls:string[]=[]
  const fixture=await server(()=>{
    const round=calls.length
    calls.push('step')
    const value=output('openai-chat', '',round<2
      ? [{id:'page'+round,name:'job_control',args:{id:'job',action:'report'}}]
      : [{id:'retrieve',name:'backend_recall',args:{callId:'page0',limit:8000}}])
    if(round===1 && mode==='warm')
      value.usage={prompt_tokens:2000,completion_tokens:20,prompt_tokens_details:{cached_tokens:1500}}
    return round===3 ? output('openai-chat','done') : value
  })
  const model=new ApiModel('test',definition('openai-chat',fixture.url),memory(),10000)
  let reads=0
  const result=await model.run(request({
    directTurn:true,role:'worker',schema:{},directHistory:mode==='full'?'full':undefined,
    tools:[{name:'job_control',description:'reports',type:'function',inputSchema:{type:'object',properties:{
      id:{type:'string'},action:{type:'string'}},required:['id','action']}}],
    onTool:async()=>{reads++;return {success:true,contentItems:[{type:'inputText',text:raw}]}}
  }))
  expect(result.text).toBe('done')
  expect(reads).toBe(2)
  const at=(index:number,id:string)=>fixture.requests[index]!.body.messages.find((m:any)=>m.tool_call_id===id).content
  expect(at(1,'page0')).toBe(raw)
  expect(at(2,'page1')).toBe(raw)
  if(mode==='auto') expect(JSON.parse(at(2,'page0'))).toMatchObject({sameResultAs:'page1',historical:{callId:'page0'}})
  else expect(at(2,'page0')).toBe(raw)
  expect(JSON.parse(JSON.parse(at(3,'retrieve')).text).contentItems[0].text).toBe(raw)
})

it.each(['note','steer','both'] as const)('preserves tool dispatch for advisory messages only (%s)',async mode=>{
 let control!:Parameters<NonNullable<ModelRequest['onActive']>>[0],steps=0,calls=0
 const f=await server(async body=>{
  if(++steps===1){
   if(mode!=='steer')await control.note!('status-note')
   if(mode!=='note')await control.steer('urgent-correction')
   return output('openai-responses','',[{id:'edit',name:'read_marker',args:{path:'a'}}])
  }
  const wire=JSON.stringify(body)
  expect(wire.includes('not dispatched')).toBe(mode!=='note')
  expect(wire.includes('status-note')).toBe(mode!=='steer')
  expect(wire.includes('urgent-correction')).toBe(mode!=='note')
  return output('openai-responses','final')
 })
 const model=new ApiModel('test',definition('openai-responses',f.url),memory(),10000)
 const result=await model.run(request({role:'subagent',directTurn:true,schema:{},onActive:c=>{control=c},
  onTool:async()=>{calls++;return {success:true,contentItems:[{type:'inputText',text:'receipt'}]}}
 }))
 expect(result.text).toBe('final')
 expect(steps).toBe(2)
 expect(calls).toBe(mode==='note'?1:0)
 await expect(control.note!('late')).rejects.toThrow(/no longer accepts/)
})

it.each(['peer','peerAndSteer','revoked'] as const)('admits peer data after the tool batch and preserves corrections (%s)',async mode=>{
 let control!:Parameters<NonNullable<ModelRequest['onActive']>>[0],steps=0,acks=0,queued=false
 const calls:string[]=[]
 const f=await server(async body=>{
   if(++steps===1){
     queued=true
     if(mode==='peerAndSteer')await control.steer('correct-now')
     return output('openai-responses','',['a','b'].map(id=>({id,name:'read_marker',args:{path:id}})))
   }
   expect(JSON.stringify(body).includes('source-peer-marker')).toBe(mode!=='revoked')
   expect(JSON.stringify(body).includes('correct-now')).toBe(mode==='peerAndSteer')
   return output('openai-responses','done')
 })
 const model=new ApiModel('test',definition('openai-responses',f.url),memory(),10000)
 await model.run(request({role:'subagent',directTurn:true,schema:{},onActive:c=>{control=c},
   peerUpdates:async()=>queued && mode!=='revoked'?{text:'source-peer-marker',ack(){acks++;queued=false}}:undefined,
   onTool:async(_name,args)=>{calls.push((args as any).path);return {success:true,contentItems:[{type:'inputText',text:'ok'}]}}
 }))
 expect(calls.sort()).toEqual(mode==='peerAndSteer'?[]:['a','b'])
 expect([steps,acks]).toEqual([2,mode==='revoked'?0:1])
})

it('checks project updates between tool steps and acknowledges only after inference succeeds',async()=>{
 let steps=0,acks=0,checks=0
 const api=await server(body=>{
   const wire=JSON.stringify(body)
   expect(acks).toBe(0)
   if(++steps===1){
     expect(wire).not.toContain('project-change-marker')
     return output('openai-responses','',[{id:'a',name:'read_marker',args:{path:'x'}}])
   }
   expect(wire).toContain('Source input within the existing mandate: project-change-marker')
   expect(wire).toContain('useful-tool-receipt')
   return output('openai-responses','complete')
 })
 const model=new ApiModel('test',definition('openai-responses',api.url),memory(),10000)
 const result=await model.run(request({directTurn:true,schema:{},
  projectUpdates:async()=>{checks++;return {text:'project-change-marker',ack(){acks++}}},
  onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'useful-tool-receipt'}]})
 }))
 expect(result.text).toBe('complete')
 expect([steps,checks,acks]).toEqual([2,1,1])
})

it.each(kinds)('%s projects each project change once alongside live observations and retains compact references',async kind=>{
 const acks:string[]=[],seen:string[][]=[]
 const api=await server(()=>{
  const step=seen.push([...acks])
  return step<3 ? output(kind,'',[{id:'read-'+step,name:'read_marker',args:{path:String(step)}}]) : output(kind,'done')
 })
 const store=memory(),model=new ApiModel('test',definition(kind,api.url),store,10000)
 const first={projectChanges:[{id:'initial-full-event'}]}
 const next={projectChanges:[{id:'later-full-event'}]}
 const result=await model.run(request({schema:{},directTurn:true,
  input:JSON.stringify({message:'original-task',...first}),
  projectStart:{compactInput:JSON.stringify({message:'original-task',ref:'initial-short-ref'}),
   text:JSON.stringify(first),ack(){acks.push('first')}},
  projectUpdates:async()=>seen.length===1
    ? {text:JSON.stringify(next),compact:'later-short-ref',ack(){acks.push('second')}} : undefined,
  runUpdates:async()=>({text:'fresh-sample-'+seen.length,ack(){}}),
  onTool:async(_name,args)=>({success:true,contentItems:[{type:'inputText',text:'useful-receipt-'+(args as {path:string}).path}]})
 }))
 expect(result.text).toBe('done')
 expect(seen).toEqual([[],['first'],['first','second']])
 expect(acks).toEqual(['first','second'])
 // Reopen the persisted thread with an ordinary user message that resembles a host notification.
 const ordinary=JSON.stringify({projectChanges:[{id:'user-authored-event'}]})
 await model.run(request({schema:{},directTurn:true,threadId:result.threadId,input:ordinary}))
 const wire=api.requests.map(r=>JSON.stringify(r.body))
 expect(wire).toHaveLength(4)
 for(const [i,body] of wire.entries()){
  expect(body).toContain('original-task')
  expect(body.match(/initial-full-event/g)?.length??0).toBe(i===0?1:0)
  expect(body.match(/later-full-event/g)?.length??0).toBe(i===1?1:0)
  expect(body.match(/fresh-sample-\d/g)??[]).toEqual(i<3?['fresh-sample-'+i]:[])
  if(i>=1)expect(body).toContain('useful-receipt-1')
  if(i>=2){
   expect(body).toContain('useful-receipt-2')
   expect(body).toContain('initial-short-ref')
   expect(body).toContain('later-short-ref')
  }
 }
 expect(wire[3]).toContain('user-authored-event')
 const history=JSON.stringify(store.get('backend-thread',result.threadId))
 expect(history).toContain('user-authored-event')
 expect(history).not.toMatch(/initial-full-event|later-full-event|fresh-sample-/)
})

it('preserves image attachments and wake receipts alongside an initial project change',async()=>{
 const api=await server(()=>output('openai-responses','done'))
 const model=new ApiModel('test',{...definition('openai-responses',api.url),images:true},memory(),10000)
 const received:boolean[]=[],acks:string[]=[]
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yR5cAAAAASUVORK5CYII='
 const completed=[{id:'job',result:{report:'completed-report'}}]
 const compactInput=JSON.stringify({completed,ref:'event-ref'})
 await model.run(request({schema:{},directTurn:true,inputImageUrls:[png],
  input:JSON.stringify({completed,projectChanges:['full-event']}),
  projectStart:{compactInput,text:'full-event',ack(){acks.push('project')}},
  onWakeInput:(_step,accepted)=>received.push(accepted)
 }))
 expect(received).toEqual([false,true])
 expect(acks).toEqual(['project'])
 const wire=JSON.stringify(api.requests[0].body.input)
 expect(wire).toContain(png)
 expect(wire).toContain('completed-report')
 expect(wire.match(/full-event/g)).toHaveLength(1)
})

it.each(['first','mid'] as const)('does not acknowledge a rejected project change request (%s)',async failure=>{
 const acks:string[]=[]
 let step=0
 const api=await server(()=>{
  if(failure==='mid' && ++step===1)
   return output('openai-responses','',[{id:'call',name:'read_marker',args:{path:'x'}}])
  throw Error('Fixture rejects the inference')
 })
 const model=new ApiModel('test',definition('openai-responses',api.url),memory(),10000)
 await expect(model.run(request({schema:{},directTurn:true,input:JSON.stringify({projectChanges:['first-event']}),
  projectStart:{compactInput:'first-ref',text:'first-event',ack(){acks.push('first')}},
  projectUpdates:async()=>({compact:'mid-ref',text:'mid-event',ack(){acks.push('mid')}}),
  onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'receipt'}]})
 }))).rejects.toMatchObject({status:400})
 expect(acks).toEqual(failure==='mid'?['first']:[])
 expect(JSON.stringify(api.requests.at(-1)!.body)).toContain(failure+'-event')
})

it.each(kinds)('%s projects one current observation without replaying it or dropping tool receipts',async kind=>{
 let steps=0,acks=0
 const api=await server(()=>{
   steps++
   return steps<3 ? output(kind,'',[{id:'call'+steps,name:'read_marker',args:{path:'x'}}]) : output(kind,'complete')
 })
 const model=new ApiModel('test',definition(kind,api.url),memory(),10000)
 const result=await model.run(request({directTurn:true,schema:{},
  runUpdates:async()=>steps<2?{text:'sample-observation-'+steps,ack(){acks++}}:undefined,
  onTool:async()=>({success:true,contentItems:[{type:'inputText',text:'test-receipt'}]})
 }))
 expect(result.text).toBe('complete')
 expect([steps,acks]).toEqual([3,2])
 const wire=api.requests.map(row=>JSON.stringify(row.body))
 expect(wire[0]).toContain('sample-observation-0')
 expect(wire[1]).toContain('sample-observation-1')
 expect(wire[1]).not.toContain('sample-observation-0')
 expect(wire[2]).not.toContain('sample-observation-')
 expect(wire[2]).toContain('test-receipt')
})

it.each(kinds)('%s Direct injects transient runtime evidence once and preserves acceptance feedback',async kind=>{
 const wire=await server(()=>output(kind,'draft'))
 const model=new ApiModel('test',definition(kind,wire.url),memory(),10000)
 let reviews=0
 const result=await model.run(request({schema:{},directTurn:true,runtimeFeedback:{extensions:[{
  id:'host-observer',version:'1',
  beforeModel:()=>[{key:'check',revision:'1',summary:'OBSERVATION_A6'}],
  beforeAcceptance:()=>++reviews===1?{objective:'partial',verification:'failed',repair:'REPAIR_A6'}:{objective:'complete',verification:'verified'}
 }]}}))
 expect(result.outcome).toEqual({objective:'complete',verification:'verified',stop:'returned'})
 expect(wire.requests).toHaveLength(2)
 expect(JSON.stringify(wire.requests[0].body)).toContain('OBSERVATION_A6')
 expect(JSON.stringify(wire.requests[1].body)).not.toContain('OBSERVATION_A6')
 expect(JSON.stringify(wire.requests[1].body)).toContain('REPAIR_A6')
})
