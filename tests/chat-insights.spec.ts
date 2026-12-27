import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { markHostToolStart, ToolTimings, watchHostTiming } from '../src/backends/tool-timing.ts'
import { callQuery, type StoredCall } from '../src/chat-calls.ts'
import { patchMismatch } from '#roppo-harness'
import { fileIssueForError } from '../src/direct-files.ts'
import { ChatError } from '../src/chat-errors.ts'
import { matchesCall, verbKey } from '../src/chat-call-search.ts'
import { appReceipt } from '../src/connector-activity.ts'
import { runInsights } from '../src/chat-insights.ts'
import type { CallPage, CallRecord, CallTiming } from '../src/chat-insight-contract.ts'
import { contextReading } from '../src/chat-team-context.ts'
import { permissionActionId, type PermissionAction } from '../src/chat-permissions.ts'
import { key, kind, consentFor } from '../src/roppo-peers/journal.ts'
import { stableDigest } from '../src/sources.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import type { UsageRecord } from '../src/usage-ledger.ts'

const fixtures: {root: string; host: Runtime}[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const {root,host} of fixtures.splice(0)) {
    await host.close()
    rmSync(root, {recursive: true, force: true})
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'roppo-insights-'))
  const host = new Runtime(configSchema.parse({
    stateDir: join(root,'state'), work: {sandboxDriver: 'disabled'},
    sources: [{kind: 'local', id: 'local', allowedActors: ['operator'], cwd: root}],
    execution: {backend: 'api', workers: []},
    backends: {api:{kind:'openai-chat',baseUrl:'https://fixture.invalid/v1',model:'offline'}},
  }))
  fixtures.push({root, host})
  const create = () => host.chat.create('owner', undefined, 'direct', {backendId:'api',model:'offline'}).id
  const conversationId = create(), other = create(), runId = randomUUID()
  host.store.put('chat-run',runId,{id:runId,conversationId,triggerId:runId,createdAt:100,executionMode:'direct'})
  const add = (data: Partial<StoredCall> = {}) => {
    const call: StoredCall = {id:randomUUID(),conversationId,runId,kind:'tool',name:'direct_read',
      state:'completed',startedAt:100,endedAt:200,...data}
    host.store.put('chat-call',call.id,call)
    return call.id
  }
  const inspect = (id: string) => host.chat.inspectCalls(conversationId,'owner',{call:id}) as CallRecord
  return {host,conversationId,other,runId,add,inspect}
}

it('classifies only fixed host file failures without exposing excerpts, raw errors or hidden path status', async () => {
  const {host,conversationId,runId,inspect,add} = fixture()
  const text = 'private example text and /Users/private'
  const hidden = new ChatError('workbench_file_missing', text)
  expect(fileIssueForError(hidden)).toBe('unavailable')
  expect(fileIssueForError(new ChatError('unrelated', text))).toBeUndefined()
  expect(fileIssueForError(new Error('Binary file; choose a text file'))).toBe('binary')
  expect(fileIssueForError(new Error('Binary file; choose a text file ' + text))).toBeUndefined()
  expect(fileIssueForError(new Error('Offset is beyond the end of the file'))).toBe('offset')
  expect(fileIssueForError(patchMismatch(text,'absent',0,'v1'))).toBe('no_match')
  expect(fileIssueForError(patchMismatch(text,'private',0,'v1'))).toBe('several_matches')
  expect(fileIssueForError(patchMismatch(text,'private',0,'v1','revision-conflict'))).toBe('revision')
  expect(fileIssueForError(patchMismatch(text,'private',0,'v1','overlap'))).toBe('overlap')

  const parent = host.activity.begin('direct','direct',{triggerId:runId})
  let id = ''
  const response = await host.activity.tool('direct_read',{triggerId:runId},async () => {
    id = host.activity.currentToolId()!
    host.activity.currentObservation()!.fileIssue = fileIssueForError(hidden)
    return {success:false}
  },parent)
  host.activity.finish(parent,'completed')
  expect(response).toEqual({success:false})
  const detail = inspect(id)
  expect(detail.call).toMatchObject({id, state:'failed', fileIssue:'unavailable'})
  expect(JSON.stringify(detail)).not.toContain('private')
  expect(host.store.get('execution-call',id)).not.toHaveProperty('fileIssue')
  expect(host.chat.view(conversationId,'owner').calls.find(row => row.id===id)).not.toHaveProperty('fileIssue')
  expect(matchesCall({term:'目录不可用'})(detail.call)).toBe(true)
  expect(matchesCall({term:'private'})(detail.call)).toBe(false)
  expect(host.chat.workSearch('owner',{view:'issues',q:'workspace access'}).items).toMatchObject([{callId:id,fileIssue:'unavailable'}])
  for (const data of [
    {fileIssue:'unavailable' as const}, {state:'failed' as const, fileIssue:'unavailable' as const, name:'direct_delegate'},
    {state:'failed' as const, fileIssue:'unavailable' as const, permission:'denied' as const},
    {state:'failed' as const, fileIssue:text as 'unavailable'}, {state:'failed' as const, fileIssue:'constructor' as 'unavailable'},
  ]) expect(inspect(add(data)).call.fileIssue).toBeUndefined()
})

it('joins concurrent calls to the exact activation and host parent, including a duplicate provider id', async () => {
  const {host,runId,inspect} = fixture()
  const record = async (native: boolean) => {
    const clock = new ToolTimings()
    const parent = host.activity.begin('direct','direct',{triggerId:runId})
    clock.queue('reused')
    const pair = await clock.invoke('reused',async () => {
      markHostToolStart('reused',parent,'direct_read')
      const child = host.activity.begin('tool','direct_read',{triggerId:runId},randomUUID())
      await Promise.resolve()
      const tool = host.activity.begin('tool','direct_read',{triggerId:runId},parent)
      const later = host.activity.begin('tool','direct_read',{triggerId:runId},parent)
      for (const id of [child,tool,later]) host.activity.finish(id,'completed')
      return {parent,child,tool,later}
    })
    clock.handoff('reused',native)
    if (!native) clock.nextInference()
    host.activity.finish(parent,'completed')
    return pair
  }
  const both = await Promise.all([record(true),record(false)])
  for (const [index,{parent,child,tool,later}] of both.entries()) {
    expect(inspect(child).timing).toBeUndefined()
    expect(inspect(later).timing).toBeUndefined()
    const detail = inspect(tool)
    expect(detail.parent?.id).toBe(parent)
    expect(detail.timing).toMatchObject({hostStartAtMs:expect.any(Number),handoffAtMs:expect.any(Number)})
    expect(detail.timing?.nextInferenceAtMs !== undefined).toBe(index === 1)
    expect(JSON.stringify(detail)).not.toContain('reused')
  }
})

it('keeps late observations out of deleted history without surfacing observer failures', async () => {
  const {host,runId} = fixture()
  const clock = new ToolTimings()
  const parent = host.activity.begin('direct','direct',{triggerId:runId})
  clock.queue('p1')
  const id = await clock.invoke('p1',async () => {
    markHostToolStart('p1',parent,'direct_read')
    const tool = host.activity.begin('tool','direct_read',{triggerId:runId},parent)
    host.activity.finish(tool,'completed')
    return tool
  })
  expect(host.store.get('chat-call',id)).toBeDefined()
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-call' AND id=?").run(id)
  clock.handoff('p1')
  clock.nextInference()
  await Promise.resolve()
  expect(host.store.get('chat-call',id)).toBeUndefined()
  clock.queue('p2')
  const record = vi.fn(() => { throw Error('closed') })
  await clock.invoke('p2',async () => {
    markHostToolStart('child',parent,'direct_read')
    watchHostTiming(parent,'direct_read',record)
  })
  clock.handoff('p2',true)
  await Promise.resolve()
  expect(record).not.toHaveBeenCalled()
  clock.queue('p3')
  await clock.invoke('p3',async () => {
    markHostToolStart('p3',parent,'direct_read')
    watchHostTiming(parent,'direct_read',record)
  })
  clock.handoff('p3',true)
  await Promise.resolve()
  expect(record).toHaveBeenCalledOnce()
})

it('retains only public details and rejects guessed ids across conversations and cleanup boundaries', () => {
  const {host,conversationId,other,runId,add,inspect} = fixture()
  const parent = add({kind:'direct',name:'direct',backend:'api',model:'offline'})
  const timing = {queuedAtMs:0,hostStartAtMs:3.1,callId:'hidden-id',private:'hidden-input'}
  const id = add({parentId:parent,shellCallKey:'hidden-key',target:'hidden-arg',
    trace:{kind:'read',label:'demo.md',creationGroup:'hidden-group'},
    receipt:{kind:'bytes',count:44},toolTiming:timing})
  const detail = inspect(id)
  expect(detail).toMatchObject({call:{receipt:{kind:'bytes',count:44},trace:{label:'demo.md'}},
    parent:{id:parent,model:'offline'},timing:{queuedAtMs:0,hostStartAtMs:3.1}})
  expect(JSON.stringify(detail)).not.toContain('hidden-')
  expect(inspect(add({name:'opencode/read'})).call).toMatchObject({reported:true,endedAt:undefined})
  expect(inspect(add({state:'interrupted'})).call.endedAt).toBeUndefined()
  expect(inspect(add({toolTiming:{queuedAtMs:5,admittedAtMs:4}})).timing).toBeUndefined()
  for (const unavailable of [parent,add({name:'chat_status_update'}),add({conversationId:other})])
    expect(() => inspect(unavailable)).toThrow('unavailable')
  expect(() => host.chat.inspectCalls(other,'owner',{call:id})).toThrow('unavailable')
  expect(() => host.chat.inspectCalls(conversationId,'different',{call:id})).toThrow()
  expect(() => runInsights(host,other,'owner',runId)).toThrow('unavailable')
  expect(() => runInsights(host,conversationId,'different',runId)).toThrow()
  const blocked = vi.spyOn(host.memory.cleanup,'blocked')
  blocked.mockImplementation((kind,key) => kind === 'chat-call' && key === parent)
  expect(inspect(id).parent).toBeUndefined()
  expect(inspect(id).call.parentId).toBeUndefined()
  blocked.mockImplementation((kind,key) => kind === 'chat-run' && key === runId)
  expect(() => inspect(id)).toThrow('unavailable')
  expect(() => runInsights(host,conversationId,'owner',runId)).toThrow('unavailable')
})

it('uses only a matching built-in action and adapter result to describe platform acceptance', () => {
  const sent = {status:'accepted_for_delivery'}
  expect(appReceipt('outlook','message_send',sent)).toBe('accepted')
  expect(appReceipt('outlook','message_get',sent)).toBe('returned')
  expect(appReceipt('other','message_send',sent)).toBe('returned')
  expect(appReceipt('gmail','message_send',{status:'submitted',messageId:'fixture'})).toBe('submitted')
  expect(appReceipt('gmail','message_send',{status:'submitted'})).toBe('returned')
  expect(appReceipt('wechat','message_send',{status:'accepted'})).toBe('accepted')
  expect(appReceipt('feishu','reply',{status:'accepted'})).toBe('accepted')
  expect(appReceipt('slack','message_post',{channel:'fixture',ts:'fixture'})).toBe('accepted')
  expect(appReceipt('outlook','event_respond',{status:'accepted_for_processing',id:'fixture'})).toBe('processing')
  expect(appReceipt('outlook','event_update',{status:'created',id:'fixture'})).toBe('returned')
})

it('projects connector facts only from the visible call, dropping stale or unknown fields without live access', () => {
  const {host,conversationId,other,runId,add,inspect} = fixture()
  const open = vi.spyOn(host.connectedApps,'openAll')
  const invoke = vi.spyOn(host.toolConnections,'call')
  const base = {name:'connector_tool_call', trace:{kind:'resource' as const,label:'app:outlook · message_send'}}
  const privateData = 'host-private'
  const raw = {source:'app',access:'may_write',authorized:true,receipt:'accepted',
    result:privateData, fingerprint:privateData, args:{text:privateData}} as const
  const id = add({...base,connector:raw})
  const old = add(base)
  const unknown = add({...base,connector:{...raw,source:'app',receipt:privateData} as unknown as StoredCall['connector']})
  const pending = add({...base,state:'failed',permission:'pending',connector:raw})
  const interrupted = add({...base,state:'interrupted',connector:raw})
  const withheld = add({...base,state:'failed',connector:{source:'mcp',access:'read',receipt:'withheld'}})
  const uncertain = add({...base,state:'failed',permission:'uncertain',connector:{...raw,receipt:'uncertain'}})
  const wrong = add({...base,name:'connector_tool_search',connector:raw})
  const rows = [id,old,unknown,pending,interrupted,withheld,uncertain,wrong].map(inspect)
  expect(rows.map(item=>item.connector)).toEqual([
    {source:'app',access:'may_write',authorized:true,receipt:'accepted'},undefined,
    {source:'app',access:'may_write',authorized:true},{source:'app',access:'may_write'},undefined,
    {source:'mcp',access:'read',receipt:'withheld'},{source:'app',access:'may_write',authorized:true,receipt:'uncertain'},undefined,
  ])
  expect(JSON.stringify(rows)).not.toContain(privateData)
  const page = host.chat.inspectCalls(conversationId,'owner',{run:runId}) as CallPage
  expect(page.calls.every(call=>!('connector' in call))).toBe(true)
  expect(() => host.chat.inspectCalls(other,'owner',{call:id})).toThrow('unavailable')
  expect(() => host.chat.inspectCalls(conversationId,'different',{call:id})).toThrow()
  vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,key)=>kind==='chat-call'&&key===id)
  expect(() => inspect(id)).toThrow('unavailable')
  expect(open).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
})

it('pages tied timestamps without overlap, deduplicates ids and scopes exact groups to a single turn', () => {
  const {host,conversationId,runId,add} = fixture()
  const keys = host.store.atomic(() => Array.from({length:205},(_,i) => {
    if (i % 4 === 0) add({name:'chat_opening'})
    return add()
  }))
  const page = (query: object) => host.chat.inspectCalls(conversationId,'owner',callQuery.parse(query)) as CallPage
  const c = page({run:runId}), b = page({run:runId,before:c.before}), a = page({run:runId,before:b.before})
  expect(a.before).toBeUndefined()
  expect(c.calls).toHaveLength(100)
  expect([...a.calls,...b.calls,...c.calls].map(row=>row.id)).toEqual(keys)
  const grouped = page({run:runId, ids:[keys[2],keys[1],keys[2],randomUUID()].join(',')})
  expect(grouped.calls.map(row => row.id)).toEqual([keys[1],keys[2]])
  expect(() => page({run:randomUUID(),before:c.before})).toThrow()
  expect(() => page({run:runId,ids:keys.join(',')})).toThrow()
  expect(() => page({ids:keys[0]})).toThrow()
  expect(() => page({run:runId,call:keys[0]})).toThrow()
})

it('finds the first exception and the same visible tool and target across a long turn before paging', () => {
  const {host,conversationId,runId,add} = fixture()
  const trace = {kind:'read' as const,label:'audit.md'}
  const first = add({trace,state:'failed'})
  const later = add({trace})
  const unrelated = add({trace:{...trace,label:'archive/audit.md'}})
  host.store.atomic(() => {
    for (let i=0;i<201;i++) add()
  })
  const last = add({trace})
  const page = (query: object) => host.chat.inspectCalls(conversationId,'owner',callQuery.parse({run:runId,...query})) as CallPage
  const ids = (query: object) => page(query).calls.map(item=>item.id)
  expect(runInsights(host,conversationId,'owner',runId).tools).toMatchObject({count:205,failed:1})
  expect(ids({})).not.toContain(first)
  expect(ids({status:'attention'})).toEqual([first])
  expect(ids({status:'failed'})).toEqual([first])
  expect(ids({related:first})).toEqual([first,later,last])
  expect(ids({related:first,status:'completed'})).toEqual([later,last])
  expect(() => page({status:'failed',after:unrelated})).toThrow('unavailable')
  expect(() => page({related:first,after:unrelated})).toThrow('unavailable')
  const wrong = randomUUID()
  host.store.put('chat-run',wrong,{id:wrong,conversationId,triggerId:wrong})
  expect(() => page({run:wrong,related:first})).toThrow('unavailable')
  for (const query of [{status:'bad'},{status:'attention',before:first},{related:first,tool:'other'},{after:first},
    {run:undefined,related:first},{ids:first,status:'failed'}]) expect(()=>page(query)).toThrow()
  vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,id)=>kind==='chat-call'&&id===first)
  expect(ids({status:'attention'})).toEqual([])
  expect(()=>page({related:first})).toThrow('unavailable')
})

it('advances through tied visible issues, keeping outcome and cursor identity consistent', () => {
  const {host,conversationId,runId,add} = fixture()
  const issues = host.store.atomic(()=>Array.from({length:205},(_,i)=>{
    add({state:'completed'})
    if (i % 10 === 0) add({name:'chat_opening',state:'failed'})
    return add({state:'failed'})
  }))
  const denied=add({state:'failed',permission:'denied'})
  const pending=add({state:'failed',permission:'pending'})
  const partial=add({name:'opencode/webfetch_batch',webBatch:{callId:'local',items:[
    {target:'one',status:'completed',queuedAt:0,startedAt:1,endedAt:2},
    {target:'two',status:'failed',queuedAt:0,startedAt:1,endedAt:2},
  ]}})
  const page=(status:string,after?:string)=>host.chat.inspectCalls(conversationId,'owner',
    callQuery.parse({run:runId,status,after})) as CallPage
  const a=page('attention'), b=page('attention',a.after), c=page('attention',b.after)
  expect(a.before).toBeUndefined()
  expect(c.after).toBeUndefined()
  expect([a.calls.length,b.calls.length,c.calls.length]).toEqual([100,100,8])
  expect([...a.calls,...b.calls,...c.calls].map(row=>row.id)).toEqual([...issues,denied,pending,partial])
  expect(page('denied').calls.map(row=>row.id)).toEqual([denied])
  expect(page('partial').calls.map(row=>row.id)).toEqual([partial])
  expect(()=>page('failed',denied)).toThrow('unavailable')
  const cursor = a.after!
  vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,key)=>kind==='chat-call'&&key===cursor)
  expect(()=>page('attention',cursor)).toThrow('unavailable')
})

it('searches the visible projection across a whole turn, including early actors, dates and localized labels', () => {
  const {host,conversationId,runId,add,other} = fixture()
  const first = add({name:'direct_edit', workerId:'archive-editor', trace:{kind:'resource',label:'初稿.md'},
    target:'hidden/path', state:'failed'})
  const second = add({trace:{kind:'read',label:'public/初稿.md'}, agentId:'reader',workerId:'shared',startedAt:220})
  const website = add({trace:{kind:'website',sites:['project.example'],webActivity:{kind:'read',
    sources:[{host:'project.example',url:'https://project.example/private-route'}]}},startedAt:223})
  const internal = add({name:'chat_status_update',workerId:'internal'})
  const neighbor = add({conversationId:other,trace:{kind:'read',label:'初稿.md'},agentId:'unrelated'})
  const ids = host.store.atomic(()=>Array.from({length:205},(_,i)=>add({trace:{kind:'read',label:'item-'+i}, startedAt:300})))
  const page = (search:object,query:object={}) => host.chat.inspectCalls(conversationId,'owner',
    callQuery.parse({run:runId,search,...query})) as CallPage
  const result = (search:object,query?:object) => page(search,query).calls.map(row=>row.id)
  expect(result({term:'初稿.MD'})).toEqual([first,second])
  expect(result({term:'public/初稿.md'})).toEqual([second])
  expect(result({term:'editor'})).toEqual([first])
  expect(result({term:'project.example'})).toEqual([website])
  for(const term of ['private-route','hidden/path','chat_status_update','unrelated'])
    expect(result({term})).toEqual([])
  expect(result({actor:'worker:archive-editor'}, {status:'attention'})).toEqual([first])
  expect(result({actor:'worker:shared'})).toEqual([])
  expect(result({actor:'reader'})).toEqual([second])
  expect(result({windows:[[100,220],[223,224]]})).toEqual([first,website])
  const choices = page({choices:true})
  expect(choices.calls).toEqual([])
  expect(choices.choices?.actors).toEqual(['worker:archive-editor','reader','lead'])
  expect(choices.choices?.verbs.map(verb=>verb.name)).toEqual(['direct_edit','direct_read','direct_read'])
  expect(JSON.stringify(choices)).not.toMatch(/初稿|hidden|internal|private-route|project.example/)
  expect(result({term:'审稿',actors:['reader']})).toEqual([second])
  expect(result({term:'编辑',verbs:[verbKey(choices.choices!.verbs[0]!)]})).toEqual([first])
  expect(result({term:'初稿',windows:[[100,220]]}, {related:first})).toEqual([first])
  const search = {term:'item-',actor:'lead'}
  const a = page(search), b=page(search,{after:a.after}), c=page(search,{after:b.after})
  expect([...a.calls,...b.calls,...c.calls].map(row=>row.id)).toEqual(ids)
  expect(c.after).toBeUndefined()
  for(const after of [first,internal,neighbor]) expect(()=>page(search,{after})).toThrow('unavailable')
  expect(()=>host.chat.inspectCalls(conversationId,'stranger',callQuery.parse({run:runId,search}))).toThrow()
  for(const q of [{term:' '},{term:'a'.repeat(257)},{windows:[]},{windows:[[5,5]]},{windows:[[1.2,3]]},
    {actors:[first]}, {term:'hello',command:true}, {choices:true,term:'foo'}]) expect(()=>page(q)).toThrow()
  expect(()=>page(search,{before:ids[3]})).toThrow()
  expect(()=>page(search,{call:ids[3]})).toThrow()
  vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,key)=>kind==='chat-call' && key===first)
  expect(result({term:'初稿.md'})).toEqual([second])
  expect(page({choices:true}).choices?.actors).not.toContain('worker:archive-editor')
})

it('paginates filter options using only visible host keys without fetching per-call evidence', () => {
  const {host,conversationId,runId,add} = fixture()
  const ids=host.store.atomic(()=>Array.from({length:520},(_,i)=>add({agentId:'actor-'+i})))
  const page=(after?:string)=>host.chat.inspectCalls(conversationId,'owner',
    callQuery.parse({run:runId,search:{choices:true},after})) as CallPage
  const first=page(),last=page(first.after)
  expect(first.after).toBe(ids[511])
  expect(first.choices?.actors.length).toBe(512)
  expect(last.choices?.actors).toEqual(Array.from({length:8},(_,i)=>'actor-'+(i+512)))
  expect(last.after).toBeUndefined()
})

it('accounts for overlaps and every attempt without counting cache twice or mixing summary and active windows', () => {
  const {host,conversationId,runId,add} = fixture()
  const model = add({kind:'direct',name:'direct',startedAt:0,endedAt:12_000})
  host.usage.begin(model,'direct',{})
  host.usage.attempt(model,0,'failed')
  host.usage.record(model,0,{id:'step',inputTokens:500,cachedInputTokens:400,outputTokens:1})
  host.usage.attempt(model,1,'completed')
  host.usage.record(model,1,{id:'step',inputTokens:50,cachedInputTokens:20,outputTokens:2})
  host.usage.record(model,1,{id:'step',inputTokens:60,cachedInputTokens:30,outputTokens:3})
  host.usage.record(model,1,{id:'step2',inputTokens:70,cachedInputTokens:30,outputTokens:4})
  host.usage.record(model,1,{id:'compaction:summary',inputTokens:800,cachedInputTokens:100,outputTokens:2})
  host.usage.finish(model,'completed')
  expect(contextReading(host.store,host.store.get<UsageRecord>('model-usage',model))).toMatchObject({inputTokens:70,cachedInputTokens:30})
  const t: CallTiming = {arrivedAtMs:0,responseAtMs:1.1,queuedAtMs:3.2,admittedAtMs:7.9,hostStartAtMs:10,returnedAtMs:55}
  const first = add({startedAt:100,endedAt:5100,toolTiming:t})
  add({startedAt:100,endedAt:5100,state:'failed'})
  add({startedAt:2500,endedAt:4900})
  add({startedAt:9000,endedAt:11000,name:'file_patch',permission:'denied',state:'failed'})
  const result = runInsights(host,conversationId,'owner',runId)
  expect(result).toMatchObject({elapsedMs:12000,tools:{count:4,measured:4,completed:2,failed:1,denied:1,
    spanMs:10900,activeMs:7000,parallelMs:5000,partial:false},
    usage:{steps:4,inputTokens:1430,outputTokens:10,totalTokens:1440,cachedInputTokens:560}})
  expect(result.tools.groups).toContainEqual({name:'direct_read',count:3,failed:1,measured:3,activeMs:5000})
  expect(result.tools.phases).toContainEqual({phase:'response',count:1,longest:{ms:1.1,callId:first,name:'direct_read'}})
  expect(result.tools.phases).toContainEqual({phase:'enqueue',count:1,longest:{ms:2.1,callId:first,name:'direct_read'}})
  expect(result.tools.phases).toContainEqual({phase:'queue',count:1,longest:{ms:4.7,callId:first,name:'direct_read'}})
  expect(result.usage.models[0]).toMatchObject({compactions:1,retries:1,promptSteps:2,
    samples:[{step:1,input:60,cached:30},{step:2,input:70,cached:30}]})
  expect(JSON.stringify(result)).not.toContain('compaction:summary')
})

it('keeps missing, interrupted and in-progress values distinct from measured zeroes', () => {
  const {host,conversationId,add} = fixture()
  const model=add({kind:'router',name:'router',state:'running',endedAt:undefined})
  host.usage.begin(model,'router',{})
  host.usage.attempt(model,0,'running')
  host.usage.record(model,0,{id:'a',requestInputTokens:130})
  host.usage.record(model,0,{id:'b',inputTokens:0,outputTokens:0})
  add({state:'interrupted'})
  add({name:'opencode/list'})
  add({state:'running',endedAt:undefined})
  add({permission:'uncertain',state:'failed',endedAt:50})
  add({name:'chat_opening'})
  const initial = runInsights(host,conversationId,'owner')
  expect(initial).toMatchObject({elapsedMs:null,partial:true,
    tools:{count:4,measured:0,activeMs:null,parallelMs:null,running:1,unknown:2,partial:true},
    usage:{inputTokens:0,cachedInputTokens:null,cachePercent:null,partial:true}})
  expect(initial.usage.models[0]?.samples).toEqual([{step:1,input:130,preflight:true},{step:2,input:0,cached:undefined}])
  add({startedAt:100,endedAt:100})
  const measured = runInsights(host,conversationId,'owner').tools
  expect(measured).toMatchObject({measured:1,activeMs:0,parallelMs:0})
  expect(measured.groups.find(group=>group.name==='direct_read')).toMatchObject({count:4,measured:1,activeMs:0})
})

it('retains provider preflight readings separately from charged tokens and bounds the chart to the last attempt', () => {
  const {host,conversationId,add} = fixture()
  const model = add({kind:'direct',name:'direct'})
  host.usage.begin(model,'direct',{})
  host.usage.attempt(model,0,'failed')
  host.usage.attempt(model,1,'completed')
  for (let i = 0; i < 36; i++) {
    host.usage.record(model,1,{id:'h'+i,inputTokens:i,cachedInputTokens:0,outputTokens:1})
  }
  host.usage.record(model,1,{id:'measure',requestInputTokens:30})
  host.usage.finish(model,'completed')
  const reading=contextReading(host.store,host.store.get<UsageRecord>('model-usage',model))
  expect(reading).toMatchObject({inputTokens:30,preflight:true})
  const {usage} = runInsights(host,conversationId,'owner')
  expect(usage).toMatchObject({inputTokens:630,cachedInputTokens:null,outputTokens:36,totalTokens:666,partial:true})
  expect(usage.models[0]?.samples).toHaveLength(32)
  expect(usage.models[0]?.samples[0]).toMatchObject({step:6,input:5,cached:0})
  expect(usage.models[0]?.samples.at(-1)).toEqual({step:37,input:30,preflight:true})
})

it('excludes system conversations, deleted turns, hidden usage records and missing host activities from rollups', () => {
  const {host,conversationId,runId,add,inspect} = fixture()
  const model = add({kind:'direct',name:'direct'})
  const id = add()
  for (const key of [model,randomUUID()]) {
    host.usage.begin(key,'direct',{})
    host.usage.record(key,0,{id:'one',inputTokens:10,cachedInputTokens:10,outputTokens:3})
    host.usage.finish(key,'completed')
  }
  const read = () => runInsights(host,conversationId,'owner',runId)
  expect(read().usage).toMatchObject({totalTokens:13,cachePercent:100})
  const blocked = vi.spyOn(host.memory.cleanup,'blocked')
  blocked.mockImplementation((kind,key) => kind === 'model-usage' && key === model)
  expect(read().usage).toMatchObject({totalTokens:null,cachePercent:null,partial:true})
  blocked.mockRestore()
  const conversation = host.store.get<object>('chat-conversation',conversationId)
  for (const patch of [{roppoDelivery:true},{deletedAt:100}]) {
    host.store.put('chat-conversation',conversationId,{...conversation,...patch})
    expect(read).toThrow()
    expect(() => inspect(id)).toThrow()
  }
})

it('returns approved shell commands only by exact detail opt-in and only while the same job and actor are visible', () => {
  const {host,conversationId,runId,add,inspect} = fixture()
  const jobId = randomUUID()
  const job = {id:jobId,kind:'shell',ticketId:'direct:'+runId,assignmentId:runId,agentId:'lead',command:'echo authorized'}
  const shell = {name:'workspace_shell',agentId:'lead',receipt:{kind:'shell' as const,jobId}}
  const id = add(shell)
  const command = (call: string) =>
    (host.chat.inspectCalls(conversationId,'owner',{call,toolCommands:'1'}) as CallRecord).call.shellCommand
  host.store.put('work',jobId,job)
  expect(command(id)).toBe('echo authorized')
  expect(inspect(id).call.shellCommand).toBeUndefined()
  expect(JSON.stringify(host.chat.inspectCalls(conversationId,'owner',{run:runId}))).not.toContain('echo authorized')
  expect(command(add({...shell,agentId:'other'}))).toBeUndefined()
  expect(command(add({...shell,permission:'pending'}))).toBeUndefined()
  host.store.put('work',jobId,{...job,assignmentId:'other'})
  expect(command(id)).toBeUndefined()
  host.store.put('work',jobId,job)
  vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,key) => kind === 'work' && key === jobId)
  expect(command(id)).toBeUndefined()
})

it('defers parallel timing writes into a single transaction and skips deleted activities', async () => {
  const {host,runId,inspect} = fixture()
  const clock = new ToolTimings()
  const parent = host.activity.begin('direct','direct',{triggerId:runId})
  const ids = await Promise.all(['one','two','three'].map(async providerId => {
    clock.queue(providerId)
    const id = await clock.invoke(providerId, async () => {
      markHostToolStart(providerId,parent,'direct_read')
      const id = host.activity.begin('tool','direct_read',{triggerId:runId},parent)
      host.activity.finish(id,'completed')
      return id
    })
    clock.handoff(providerId)
    return id
  }))
  const atomic = vi.spyOn(host.store,'atomic')
  clock.nextInference()
  expect(atomic).not.toHaveBeenCalled()
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-call' AND id=?").run(ids[2]!)
  await Promise.resolve()
  expect(atomic).toHaveBeenCalledOnce()
  expect(inspect(ids[0]!).timing?.nextInferenceAtMs).toBeDefined()
  expect(inspect(ids[1]!).timing?.nextInferenceAtMs).toBeDefined()
  expect(host.store.get('chat-call',ids[2]!)).toBeUndefined()
})

it('shows measured in-flight cache only with a matching denominator for every reported step', () => {
  const {host,conversationId,runId,add} = fixture()
  const model = add({kind:'direct',name:'direct',state:'running',endedAt:undefined})
  const usage = () => runInsights(host,conversationId,'owner',runId).usage
  host.usage.begin(model,'direct',{})
  host.usage.attempt(model,0,'running')
  host.usage.record(model,0,{id:'one',inputTokens:80,cachedInputTokens:20,outputTokens:5})
  expect(usage()).toMatchObject({cachedInputTokens:20,cachePercent:25,partial:true})
  host.usage.record(model,0,{id:'two',inputTokens:120,outputTokens:10})
  expect(usage()).toMatchObject({cachedInputTokens:null,cachePercent:null,partial:true})
  host.usage.record(model,0,{id:'two',inputTokens:120,cachedInputTokens:0,outputTokens:10})
  expect(usage()).toMatchObject({cachedInputTokens:20,cachePercent:10,partial:true})
  add({kind:'subagent',name:'auxiliary'})
  expect(usage()).toMatchObject({cachedInputTokens:null,cachePercent:null,partial:true})
})

it('applies the legacy corrected-permission rule to list, detail, grouped selection and counts without changing the run', () => {
  const {host,runId,conversationId,add,inspect} = fixture()
  const saved = host.store.get<object>('chat-run',runId)
  const corrected = {...saved,decisionTicketId:'earlier-decision',directApprovalMode:'full'}
  host.store.put('chat-run',runId,corrected)
  const pending = add({state:'failed',permission:'pending'})
  const denied = add({state:'failed',permission:'denied'})
  const page = (ids?: string[]) => host.chat.inspectCalls(conversationId,'owner',
    ids ? {run:runId,ids} : {run:runId}) as CallPage
  expect(() => inspect(pending)).toThrow('unavailable')
  expect(page().calls.map(c=>c.id)).toEqual([denied])
  expect(page([pending,denied]).calls.map(c=>c.id)).toEqual([denied])
  expect(runInsights(host,conversationId,'owner',runId).tools).toMatchObject({count:1,pending:0,denied:1})
  expect(host.store.get('chat-run',runId)).toEqual(corrected)
  host.store.put('chat-run',runId,{...corrected,permissionEpoch:3})
  expect(inspect(pending).call.permission).toBe('pending')
  expect(runInsights(host,conversationId,'owner',runId).tools).toMatchObject({count:2,pending:1,denied:1})
})

it('exposes mixed native results as a single measured batch while keeping remote ids and targets out of every view', () => {
  const {host,runId,conversationId,add,inspect} = fixture()
  const items = (['completed','failed','skipped'] as const).map(status=>({
    target:'abcdeffedcba9876',status,queuedAt:100,startedAt:101,endedAt:200,
  }))
  const id = add({name:'opencode/webfetch_batch',webBatch:{callId:'provider-reference',items}})
  const detail = inspect(id)
  expect(detail.call).toMatchObject({endedAt:200,nativeBatch:{completed:1,failed:1,skipped:1}})
  expect(detail.call.reported).toBeUndefined()
  const page = host.chat.inspectCalls(conversationId,'owner',{run:runId}) as CallPage
  expect(page.calls).toEqual([detail.call])
  const metrics = runInsights(host,conversationId,'owner',runId)
  expect(metrics.tools).toMatchObject({count:1,measured:1,mixed:1,failed:0,completed:0,activeMs:100})
  expect(JSON.stringify([page,detail,metrics])).not.toMatch(/provider-reference|abcdeffedcba9876/)
})

it('links only the explicit peer request and claim, keeping the observed call separate from verified receipt state', () => {
  const {host, conversationId, other, runId, add, inspect} = fixture()
  const run = {id:runId,conversationId,triggerId:runId,createdAt:100,executionMode:'direct',localUi:true}
  host.store.put('chat-run',runId,run)
  const actor = {conversationId, runId, triggerId:runId, mode:'ask' as const, workerId:'router'}
  const tool = 'roppo_remote'
  const context = { name:tool, action:'send', triggerId:runId, workerId:'router' }
  const proposal = add({...context, permission:'pending'})
  const claim = add({...context, state:'failed', permission:'uncertain'})
  const unrelated = add({...context, state:'failed', permission:'uncertain'})
  const write = { action:'send' as const, operationId:randomUUID(), conversation:randomUUID(), text:'private proposal' }
  const peerId = randomUUID(), revision = 'original'
  const args = { ...write, peerId, revision }
  const facts = { action:'send', peer:'private peer', conversation:write.conversation, target:'private target', change:write.text }
  const id = permissionActionId(actor, tool, args, facts)
  const pending: PermissionAction = { id, actor, args, facts, tool, automatic:false, createdAt:120,
    phase:'pending', remoteRequestCallId:proposal }
  host.store.put('chat-permission',id,pending)
  expect(inspect(proposal).remoteApproval).toEqual({id, state:'pending'})
  expect(inspect(claim).remoteApproval).toBeUndefined()
  const approved: PermissionAction = { ...pending, approved:true, phase:'uncertain', decidedAt:130,
    remoteExecutionCallId:claim, remoteDispatch:'started' }
  host.store.put('chat-permission',id,approved)
  const receiptId = key('sent', 'owner', peerId, write.operationId)
  const digest = stableDigest([write, true])
  const receipt = {id:peerId, operationId:write.operationId, action:'send', agent:true, at:135,
    conversation:write.conversation, state:'accepted', runId:'incoming-run'}
  const row = {receipt, digest, owner:'owner', direction:'sent', dispatched:true, revision,
    consent:consentFor(approved,'owner',peerId,revision,write,digest)}
  host.store.put(kind,receiptId,row)
  const linked = {id, state:'approved', receipt:'accepted'}
  expect(inspect(proposal).remoteApproval).toEqual(linked)
  expect(inspect(claim)).toMatchObject({call:{permission:'uncertain'},remoteApproval:linked})
  expect(inspect(unrelated).remoteApproval).toBeUndefined()
  const response = JSON.stringify(inspect(claim))
  for (const value of [peerId, write.operationId, write.text, facts.target, facts.peer, receipt.runId])
    expect(response).not.toContain(value)
  expect(host.chat.workDetail(conversationId,'owner','decision',id)).toMatchObject({peerCallId:claim})
  expect(() => host.chat.workDetail(other,'owner','decision',id)).toThrow()
  expect(() => host.chat.inspectCalls(conversationId,'other',{call:claim})).toThrow()
  expect(JSON.stringify(host.chat.inspectCalls(conversationId,'owner',{run:runId}))).not.toContain(id)

  for (const invalid of [{consent:undefined},{consent:{...row.consent,fingerprint:'wrong'}},
    {dispatched:false},{revision:'another'},{owner:'another'},{digest:'wrong'},{receipt:{...receipt,runId:undefined}}]) {
    host.store.put(kind,receiptId,{...row,...invalid})
    expect(inspect(claim).remoteApproval).toEqual({id,state:'approved'})
    // The original model attempt can report success before its saved evidence is damaged.
    host.store.put('chat-permission',id,{...approved,phase:'complete',receipt:{success:true,contentItems:[]}})
    const detail = host.chat.workDetail(conversationId,'owner','decision',id)
    expect(detail).not.toHaveProperty('peer')
    expect(detail).toMatchObject({request:{executionState:'uncertain'}})
    expect(host.chat.workCenter('owner',{view:'approvals'}).items).toMatchObject([{id,execution:'uncertain'}])
    expect(host.chat.workCenter('owner',{view:'attention'}).items).toContainEqual(
      expect.objectContaining({id:runId,kind:'run',state:'uncertain'}))
    host.store.put('chat-permission',id,approved)
  }
  host.store.put(kind,receiptId,row)
  for (const invalid of [{remoteExecutionCallId:undefined},{args:undefined},{facts:undefined},{automatic:true},
    {id:'mismatch'},{actor:{...actor,workerId:'another'}},{args:{...args,text:'different'}}]) {
    host.store.put('chat-permission',id,{...approved,...invalid})
    expect(inspect(claim).remoteApproval).toBeUndefined()
  }
  host.store.put('chat-permission',id,approved)
  host.store.put('chat-permission','duplicate',{...approved,id:'duplicate'})
  expect(inspect(claim).remoteApproval).toBeUndefined()
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-permission' AND id='duplicate'").run()
  host.store.put('chat-run',runId,{...run,localUi:false})
  expect(inspect(claim).remoteApproval).toBeUndefined()
  host.store.put('chat-run',runId,run)
  const hidden = vi.spyOn(host.memory.cleanup,'blocked')
  hidden.mockImplementation((type,key)=>type==='chat-permission' && key===id)
  expect(inspect(claim).remoteApproval).toBeUndefined()
  hidden.mockImplementation((type,key)=>type==='chat-call' && key===claim)
  expect(host.chat.workDetail(conversationId,'owner','decision',id)).not.toHaveProperty('peerCallId')
})
