import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatConversation, ChatMessage, ChatRun } from '../src/chat.ts'
import { callQuery } from '../src/chat-calls.ts'
import type { DeliveryRow } from '../src/chat-delivery-links.ts'
import { permissionActionId } from '../src/chat-permissions.ts'
import { workSearchPage, workSearchQuery } from '../src/chat-work-search.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { workSearchIssues } from '../web/shared/work-search.ts'

const owner = 'sample-operator'
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn() })

function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'work-search-')))
  const config = configSchema.parse({
    stateDir:join(cwd,'state'), port:0, work:{sandboxDriver:'disabled',network:false,autoRecover:false},
    execution:{router:{mode:'host'},management:{enabled:true},workers:[{id:'build',backend:'codex'}]},
    sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}],
  })
  const run = vi.fn(async () => { throw Error('Unexpected model call') })
  const h = new Runtime(config,{model:{run}})
  cleanup.push(async () => {
    await h.close()
    rmSync(cwd,{recursive:true,force:true})
    expect(run).not.toHaveBeenCalled()
  })
  const visible: ChatConversation[] = []
  const create = (as=owner,mode:'direct'|'team'='direct',project=false) => {
    const {id} = h.chat.create(as,project ? {cwd,sourceId:'local'} : undefined,mode)
    const c = h.store.get<ChatConversation>('chat-conversation',id)!
    if (as === owner) visible.push(c)
    return c
  }
  const send = (c:ChatConversation,attachments?:string[]) =>
    h.chat.send(c.id,c.owner,{text:'body-only-keyword',attachments,clientMessageId:randomUUID()}).runId
  const call = (conversationId:string, runId:string, extra:Record<string,unknown>={}) => {
    const id = randomUUID()
    h.store.put('chat-call',id,{id,conversationId,runId,triggerId:runId,kind:'tool',
      name:'direct_read',trace:{kind:'read',label:'sample.md'},state:'completed',startedAt:100,endedAt:120,...extra})
    return id
  }
  const search = (args:unknown={},scope=visible) => workSearchPage(h,scope,workSearchQuery.parse(args))
  const clear = (...records:string[][]) => h.store.put('history-plan','clearing',{id:'clearing',records})
  const changes = () => h.store.db.prepare('SELECT total_changes() AS count').get()!.count
  return {h,create,send,call,search,clear,changes}
}

it('validates the narrow input, allows recent browsing and treats metacharacters literally', () => {
  expect(workSearchQuery.parse({})).toEqual({view:'all'})
  expect(workSearchQuery.parse({view:'issues',q:'   '})).toEqual({view:'issues',q:''})
  for (const invalid of [{q:0},{q:'a'.repeat(121)},{owner},{conversation:'someone'},{view:'runs'},
    {before:''},{before:'a'.repeat(4097)},{after:'10'},{limit:1000},{raw:true}])
    expect(workSearchQuery.safeParse(invalid).success).toBe(false)
  const {create,send,call,search} = fixture()
  expect(search()).toEqual({items:[]})
  const a=create()
  const id=call(a.id,send(a))
  expect(search().items).toMatchObject([{kind:'call',callId:id}])
  for (const q of ['%','_?','.*',"' OR 1=1"]) expect(search({q})).toEqual({items:[]})
  expect(()=>search({before:'garbage'})).toThrowError(expect.objectContaining({status:400,code:'work_search_cursor'}))
})

it('finds distant records across same-time boundaries without leaking internal or inaccessible calls', () => {
  const {h,create,send,call,search,clear,changes} = fixture()
  const a=create(), b=create(owner,'team'), foreign=create('someone-else')
  const runA=send(a), runB=send(b), runForeign=send(foreign)
  const ids = Array.from({length:63},(_,i)=>call(i%2 ? a.id : b.id,i%2 ? runA : runB)).sort().reverse()
  const first = call(a.id,runA,{startedAt:1,trace:{kind:'read',label:'DÉTAIL.md'}})
  const hidden = {trace:{kind:'read',label:'hidden.md'}}
  const blocked = call(a.id,runA,hidden)
  call(a.id,runA,{...hidden,name:'todo_write'})
  call(b.id,runA,hidden)
  call(foreign.id,runForeign,hidden)
  const concealed = create(), feedback=send(concealed)
  h.store.put('chat-run',feedback,{...h.store.get<ChatRun>('chat-run',feedback),feedback:true})
  call(concealed.id,feedback,hidden)
  for (const props of [{archived:true},{deletedAt:123},{roppoDelivery:{}}]) {
    const c=create()
    call(c.id,send(c),hidden)
    h.store.put('chat-conversation',c.id,{...c,...props})
    expect(()=>search({conversation:c.id})).toThrowError(expect.objectContaining({status:404}))
  }
  clear(['chat-call',blocked])
  const count=changes()
  expect(search({q:'hidden'},[a,b,foreign])).toEqual({items:[]})
  expect(search({q:'hidden'})).toEqual({items:[]})
  expect(search({q:'de\u0301tail'}).items).toMatchObject([{callId:first,conversationId:a.id}])
  expect(()=>search({conversation:foreign.id})).toThrowError(expect.objectContaining({status:404}))
  const one=search({q:' SAMPLE '})
  expect(one.items).toHaveLength(20)
  for (const invalid of [{q:'another'}, {q:'sample',view:'files'}, {q:'sample',conversation:a.id}])
    expect(()=>search({...invalid,before:one.next})).toThrowError(expect.objectContaining({status:409}))
  expect(()=>search({q:'sample',before:one.next},[foreign])).toThrowError(expect.objectContaining({status:409}))
  expect(changes()).toBe(count)
  const seen=[...one.items]
  call(b.id,runB,{startedAt:500})
  let before=one.next
  while (before) {
    const page=search({q:'sample',before})
    expect(page.items.length).toBeGreaterThan(0)
    seen.push(...page.items)
    before=page.next
  }
  expect(seen.map(row=>'callId' in row && row.callId)).toEqual(ids)
  expect(search({conversation:b.id}).items.every(row=>row.conversationId===b.id)).toBe(true)
  expect(h.chat.inspectCalls(a.id,owner,callQuery.parse({call:first}))).toMatchObject({call:{id:first}})
  h.store.put('chat-conversation',b.id,{...b,owner:foreign.owner})
  expect(()=>search({conversation:b.id})).toThrowError(expect.objectContaining({status:404}))
  expect(search({q:'sample',before:one.next}).items.every(row=>row.conversationId===a.id)).toBe(true)
  clear(['chat-run',runA])
  expect(search()).toEqual({items:[]})
})

it('matches bilingual issue classes, action, safe subject and mixed outcomes without indexing tool input or output', () => {
  const {create,send,call,search,changes} = fixture()
  const c=create(), run=send(c)
  const secret='opaque-payload-marker'
  const issue={code:'rate_limited',willRetry:false,httpStatus:429}
  const model=call(c.id,run,{kind:'direct',name:'lead',state:'failed',model:'sample-model',backendIssue:issue,error:secret})
  call(c.id,run,{kind:'worker',name:'build',state:'interrupted',backendIssue:{...issue,info:secret}})
  call(c.id,run,{kind:'direct',name:'lead',state:'completed',backendIssue:issue})
  const shell=call(c.id,run,{name:'workspace_terminal',action:'run',trace:{kind:'command',label:'npm test',sites:[secret]},
    target:secret,args:{command:secret},command:secret,receipt:{kind:'shell',jobId:secret},error:secret,state:'failed'})
  const denied=call(c.id,run,{name:'worker_manage',action:'pause',trace:undefined,target:'builder',permission:'denied'})
  const partial=call(c.id,run,{name:'web_search',trace:{kind:'website',webActivity:{sources:[secret]}},
    webBatch:{items:[{status:'completed',query:secret},{status:'failed',error:secret}]}})
  const pending=call(c.id,run,{permission:'pending'})
  const count=changes()
  const issues=search({view:'issues'})
  expect(issues.items).toHaveLength(5)
  expect(issues.items).toContainEqual(expect.objectContaining({kind:'model',outcome:'interrupted'}))
  expect(issues.items).not.toContainEqual(expect.objectContaining({callId:pending}))
  for(const q of ['限流','429','Rate_limited',workSearchIssues.rate_limited.zh,'rate limit','模型 失败 请求频率'])
    expect(search({q}).items).toMatchObject([{kind:'model',callId:model,name:'sample-model',issue}])
  expect(search({view:'issues',q:'运行终端 run npm'}).items).toMatchObject([{kind:'call',callId:shell,subject:'npm test'}])
  expect(search({q:'拒绝 pause builder'}).items).toMatchObject([{callId:denied,outcome:'denied'}])
  expect(search({q:'部分完成'}).items).toMatchObject([{callId:partial,outcome:'partial'}])
  expect(search({q:'待批准'}).items).toMatchObject([{callId:pending}])
  expect(search({view:'calls'}).items.every(row=>row.kind==='call')).toBe(true)
  expect(search({q:secret})).toEqual({items:[]})
  expect(search({q:'body-only-keyword'})).toEqual({items:[]})
  expect(JSON.stringify(search())).not.toContain(secret)
  expect(changes()).toBe(count)
})

it('keeps visible run failures when there is no corresponding issue, without replaying cancelled or recovering work', () => {
  const {h,create,send,call,search,clear,changes} = fixture()
  const turn = (state:'failed'|'uncertain'|'done',attrs:Partial<ChatRun>={}) => {
    const c=create(), id=send(c)
    h.store.jobState('direct:'+id,state)
    const run=h.store.get<ChatRun>('chat-run',id)!
    h.store.put('chat-run',id,{...run,...attrs})
    return {c,id}
  }
  const failed=turn('failed'), unknown=turn('uncertain'), duplicate=turn('failed')
  const issue=call(duplicate.c.id,duplicate.id,{state:'failed'})
  call(failed.c.id,failed.id,{name:'todo_write',state:'failed'})
  turn('failed',{cancelled:true})
  turn('failed',{cancelRequested:true})
  turn('failed',{recovery:{state:'held'} as ChatRun['recovery']})
  turn('done')
  const count=changes()
  const result=search({view:'issues'})
  expect(result.items).toHaveLength(3)
  expect(result.items).toContainEqual(expect.objectContaining({kind:'call',callId:issue}))
  expect(result.items).toContainEqual(expect.objectContaining({kind:'run',outcome:'failed',runId:failed.id}))
  expect(search({q:'结果未知'}).items).toMatchObject([{kind:'run',outcome:'uncertain',runId:unknown.id}])
  expect(search({q:'任务 失败'}).items).toMatchObject([{runId:failed.id}])
  expect(changes()).toBe(count)
  expect(h.chat.workDetail(failed.c.id,owner,'run',failed.id)).toMatchObject({runId:failed.id})
  clear(['chat-run',duplicate.id],['chat-message','user:'+failed.id])
  expect(search().items).toMatchObject([{kind:'run',runId:unknown.id}])
  h.store.jobState('direct:'+unknown.id,'done')
  expect(search()).toEqual({items:[]})
})

it('continues inside a single diff, preserving previous names, multiple revisions and positions after cleanup', () => {
  const {h,create,send,search,clear,changes}=fixture()
  const c=create(), runId=send(c)
  const diff=(path:string)=>'diff --git a/'+path+' b/'+path+'\n--- a/'+path+'\n+++ b/'+path+'\n@@ -1 +1 @@\n-private-old\n+private-new\n'
  const record=(receipt:string,raw:string)=>h.chat.recordWorkerPatch('direct:'+runId,receipt,raw)
  record('one',Array.from({length:45},(_,i)=>diff('docs/item-'+i+'.md')).join(''))
  const input={view:'files',q:'补丁 docs/'}
  const count=changes()
  const first=search(input)
  expect(first.items).toHaveLength(20)
  const patches=first.items.filter(row=>row.kind==='patch')
  expect(patches.map(row=>row.path)).toEqual(Array.from({length:20},(_,i)=>'docs/item-'+i+'.md'))
  const selected=patches.at(-1)!
  expect(selected).toMatchObject({added:1,removed:1})
  expect(h.chat.workerPatch(c.id,owner,selected.patchId)).toMatchObject({messageId:selected.messageId,path:selected.path})
  expect(h.chat.patchHistory(c.id,owner,{patchId:selected.patchId}).items).toContainEqual(expect.objectContaining({id:selected.patchId}))
  expect(search({q:'private-new'})).toEqual({items:[]})
  expect(JSON.stringify(first)).not.toContain('private-old')
  expect(changes()).toBe(count)
  // Publication can replay an earlier reference in the same batch. It must
  // not come back as a second version just beyond the cursor.
  const receipt=h.store.get<ChatMessage>('chat-message',selected.messageId)!
  const files=receipt.fileChanges!
  h.store.put('chat-message',receipt.id,{...receipt,fileChanges:[...files.slice(0,20),files[5],...files.slice(20)]})
  clear(['chat-worker-patch',selected.patchId])
  const second=search({...input,before:first.next})
  expect(second.items).toHaveLength(20)
  const third=search({...input,before:second.next})
  expect(third.next).toBeUndefined()
  const tail=[...second.items,...third.items]
  expect(tail.map(row=>'path' in row && row.path)).toEqual(Array.from({length:25},(_,i)=>'docs/item-'+(20+i)+'.md'))
  expect(search({q:selected.path})).toEqual({items:[]})
  record('two',diff('docs/item-0.md'))
  record('three','diff --git a/old-file.txt b/new-file.txt\nsimilarity index 100%\nrename from old-file.txt\nrename to new-file.txt\n')
  const repeated=search({q:'docs/item-0.md'}).items
  expect(repeated).toHaveLength(2)
  expect(new Set(repeated.map(row=>'patchId' in row && row.patchId)).size).toBe(2)
  expect(search({q:'old-file.txt'}).items).toMatchObject([{path:'new-file.txt',previousPath:'old-file.txt'}])
  clear(['chat-message',selected.messageId])
  expect(search({q:'docs/'}).items).toMatchObject([{path:'docs/item-0.md'}])
})

it('searches sent uploads and published versions only, checking exact turn, attachment and message identities', async () => {
  const {h,create,send,search,clear,changes}=fixture()
  const c=create(owner,'team'), other=create()
  const upload=(conversationId:string,name:string) => h.chat.uploads.upload(conversationId,owner,randomUUID(),
    {name,mimeType:'text/plain'},(async function*(){yield Buffer.from('private-input')})())
  const input=await upload(c.id,'report.txt'), draft=await upload(c.id,'hidden-draft.txt')
  const wrong=await upload(other.id,'hidden-copy.txt')
  const run=send(c,[input.id])
  const userId='user:'+run
  const user=h.store.get<ChatMessage>('chat-message',userId)!
  h.store.put('chat-message',userId,{...user,attachments:[input,draft,wrong,input]})
  const deliver=(raw:string)=>h.chat.deliverDirect(run,'report.txt',Buffer.from(raw)).url.split('/').at(-1)!
  const one=deliver('private-first'), two=deliver('private-second')
  const published=h.store.list<ChatMessage>('chat-message').find(m=>m.deliveries?.[0]?.id===one)!
  const file=published.deliveries![0]!
  h.store.put('chat-message',published.id,{...published,deliveries:[file,file]})
  const pending=h.chat.deliverText(run,{name:'hidden-unpublished.txt',content:'private-review',requireApproval:true})
  expect(pending).toHaveProperty('messageId')
  const count=changes()
  const result=search({view:'files',q:'report.txt'})
  expect(result.items).toHaveLength(3)
  expect(search({q:'附件'}).items).toMatchObject([{kind:'upload',messageId:userId,attachmentId:input.id,size:13}])
  expect(h.chat.uploads.download(c.id,owner,input.id)).toMatchObject({triggerId:run})
  const versions=search({view:'deliveries',q:'产物 report'}).items
  expect(new Set(versions.map(row=>'deliveryId' in row && row.deliveryId))).toEqual(new Set([one,two]))
  expect(versions).toContainEqual(expect.objectContaining({deliveryId:one,size:13}))
  expect(versions).toContainEqual(expect.objectContaining({deliveryId:two,size:14}))
  for(const q of ['hidden','private','private-review']) expect(search({q})).toEqual({items:[]})
  expect(JSON.stringify(result)).not.toContain('private-')
  expect(changes()).toBe(count)
  expect(h.chat.deliveryEvidence(c.id,owner,two)).toMatchObject({version:{id:two,integrity:'checked'}})
  const row=h.store.get<DeliveryRow>('chat-delivery',one)!
  for(const change of [{published:false},{conversationId:other.id},{runId:'scheduled:missing'},{size:-1},{name:'another.txt'}]){
    h.store.put('chat-delivery',one,{...row,...change})
    expect(search({view:'deliveries'}).items).toMatchObject([{deliveryId:two}])
  }
  h.store.put('chat-delivery',one,row)
  clear(['chat-delivery',one],['asset',input.id])
  expect(search().items).toMatchObject([{kind:'delivery',deliveryId:two}])
  const message=versions.find(row=>row.kind==='delivery' && row.deliveryId===two)!
  clear(['chat-delivery',one],['chat-message',userId],['chat-message','messageId' in message ? message.messageId : ''])
  expect(search()).toEqual({items:[]})
})

it('rechecks the original grant of retained project files on the next request', async () => {
  const {h,create,send,search,changes}=fixture()
  h.scopes.command({action:'scope.put',operationId:'configure',expectedRevision:0,scope:{id:'team',tenantId:'local',
    name:'Team',managers:[JSON.stringify(['local','operator'])],sourceIds:['local'],workerIds:['build'],backendIds:['codex']}})
  const a=create(owner,'team',true), b=create(owner,'team',true)
  const source=send(a)
  const id=h.chat.deliverDirect(source,'shared.txt',Buffer.from('opaque-data')).url.split('/').at(-1)!
  const target=send(b)
  const attached=await h.chat.artifactTool(target,'chat_artifact_deliver',{id},()=>{})
  expect(attached.success).toBe(true)
  const args={q:'shared.txt',conversation:b.id,view:'deliveries'}
  const count=changes()
  expect(search({view:'deliveries'}).items).toHaveLength(2)
  expect(search(args).items).toMatchObject([{kind:'delivery',runId:target}])
  expect(changes()).toBe(count)
  h.store.put('router-cancelled',source,true)
  expect(search(args)).toEqual({items:[]})
  expect(search({view:'deliveries'}).items).toMatchObject([{kind:'delivery',runId:source}])
})

it('looks up a commit prefix only via an authorized matching publication record', () => {
  const {h,create,send,call,search,clear,changes}=fixture()
  const c=create(owner,'team'), run=send(c)
  const actor=h.chat.permissionActor(run)!
  const sha='ac432f0'+'d'.repeat(33), repository='example/repo', branch='main', tool='github_git'
  const args={repository,action:'push',branch}, facts={target:repository,branch,sha}
  const id=permissionActionId(actor,tool,args,facts)
  const source=call(c.id,run,{name:tool,trace:undefined})
  call(c.id,run,{name:tool,trace:undefined,sha})
  const action={id,actor,tool,args,facts,phase:'complete',approved:true,publicationCallId:source,
    receipt:{success:true,contentItems:[{type:'inputText',text:JSON.stringify({status:'complete',repository,branch,sha})}]}}
  h.store.put('chat-permission',id,action)
  const count=changes()
  const result=search({q:'AC432F0'})
  expect(result.items).toMatchObject([{kind:'call',callId:source}])
  expect(search({q:sha})).toEqual(result)
  expect(search({q:'ac432f'})).toEqual({items:[]})
  expect(JSON.stringify(result)).not.toContain(sha)
  expect(search({q:repository})).toEqual({items:[]})
  expect(changes()).toBe(count)
  h.store.put('chat-permission',id,{...action,approved:false})
  expect(search({q:sha})).toEqual({items:[]})
  h.store.put('chat-permission',id,action)
  clear(['chat-permission',id])
  expect(search({q:sha})).toEqual({items:[]})
})

it('keeps linked file operations, skips malformed records and limits repeated visibility reads to a single request', () => {
  const {h,create,send,search,call}=fixture()
  const c=create(), runId=send(c)
  const edit=call(c.id,runId,{name:'direct_edit',trace:{kind:'resource',label:'note.txt'}})
  const find=call(c.id,runId,{name:'workspace_shell',trace:{kind:'search',label:'note.txt'}})
  call(c.id,runId,{name:'direct_list',trace:{kind:'resource',label:'note.txt'}})
  call(c.id,runId,{name:'connector_tool_call',trace:{kind:'resource',label:'store · note.txt'}})
  const badLabel='bash --opaque-marker'
  call(c.id,runId,{name:'workspace_terminal',action:badLabel,trace:{kind:'command',label:badLabel}})
  call(c.id,runId,{name:'worker_manage',target:badLabel,trace:undefined})
  for (const extra of [{name:7},{state:'unrecognized'},{permission:'other'},{startedAt:-1},{kind:'private'},{id:'mismatch'}])
    call(c.id,runId,{...extra,trace:{kind:'read',label:'opaque-marker.md'}})
  h.chat.recordWorkerPatch('direct:'+runId,'same',
    'diff --git a/meta.md b/meta.md\n--- a/meta.md\n+++ b/meta.md\n@@ -1 +1 @@\n-vanish\n+appear\n')
  const patch=search({q:'meta.md'}).items[0]!
  if (patch.kind!=='patch') throw Error('missing revision')
  const message=h.store.get<ChatMessage>('chat-message',patch.messageId)!
  h.store.put('chat-message',message.id,{...message,fileChanges:[{...message.fileChanges![0],added:-4,removed:'NaN'}]})
  const item=search({q:'meta.md'}).items[0]!
  expect(item).not.toHaveProperty('added')
  expect(item).not.toHaveProperty('removed')
  for (let n=0;n<120;n++) call(c.id,runId)
  const get=vi.spyOn(h.store,'get')
  expect(search({q:'opaque-marker'})).toEqual({items:[]})
  expect(get.mock.calls.filter(([kind])=>kind==='chat-run').length).toBeLessThanOrEqual(2)
  get.mockRestore()
  const files=search({view:'files',q:'note.txt'}).items
  expect(new Set(files.map(row=>'callId' in row && row.callId))).toEqual(new Set([edit,find]))
  const row=h.store.get<Record<string,unknown>>('chat-call',edit)!
  h.store.put('chat-call',edit,{...row,state:'failed'})
  expect(search({view:'issues'}).items).toMatchObject([{callId:edit,outcome:'failed'}])
  const turn=h.store.get<ChatRun>('chat-run',runId)!
  h.store.put('chat-run',runId,{...turn,roppoDelivery:{}})
  expect(search()).toEqual({items:[]})
})

it('skips damaged source references instead of breaking other chats or linking an unreadable batch', () => {
  const {h,create,send,call,search,changes}=fixture()
  const bad=create(), old=send(bad), good=create(), current=send(good)
  const createFile=(run:string)=>h.chat.deliverDirect(run,'summary.txt',Buffer.from('example')).url.split('/').at(-1)!
  const damaged=createFile(old), readable=createFile(current)
  const message=h.store.list<ChatMessage>('chat-message').find(m=>m.deliveries?.[0]?.id===damaged)!
  h.store.put('chat-message',message.id,{...message,deliveries:['legacy-reference',...message.deliveries!]})
  for (const webBatch of [{items:[null]},{items:'invalid'},{}])
    call(bad.id,old,{name:'opencode/webfetch_batch',state:'failed',webBatch})
  const count=changes()
  expect(search({view:'deliveries'}).items).toMatchObject([{deliveryId:readable}])
  expect(search({view:'issues'})).toEqual({items:[]})
  expect(search().items).toMatchObject([{deliveryId:readable}])
  expect(changes()).toBe(count)
})
