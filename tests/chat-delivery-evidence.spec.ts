import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ChatDeliveries } from '../src/chat-deliveries.ts'
import { commitEvidenceForRun, commitsForCall, linkCommitHistory } from '../src/chat-commit-evidence.ts'
import type { ChatCommit } from '../src/chat-commit-trail.ts'
import { inspectChatCalls } from '../src/chat-calls.ts'
import { permissionActionId } from '../src/chat-permissions.ts'
import { deliveriesForCall, type DeliveryRow } from '../src/chat-delivery-links.ts'
import type { ChatConversation } from '../src/chat.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'

const operator = 'local-operator'
const fixtures: Array<{host: Runtime; root: string}> = []
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
afterEach(async () => {
  for (const {host, root} of fixtures.splice(0)) {
    await host.close()
    rmSync(root,{recursive:true,force:true})
  }
})
function setup() {
  const root = mkdtempSync(join(tmpdir(),'roppo-evidence-'))
  const config = configSchema.parse({
    stateDir:join(root,'state'), port:0, work:{ sandboxDriver:'disabled',network:false,autoRecover:false },
    execution:{ router:{mode:'host'}, management:{enabled:true}, workers:[{id:'build',backend:'codex'}] },
    sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
  })
  const host = new Runtime(config, {model:{async run(){throw Error('No model turn is needed')}}})
  fixtures.push({host,root})
  const chat = host.chat.create(operator)
  const send = (attachments?: string[]) => host.chat.send(chat.id,operator,{text:'Make file',clientMessageId:randomUUID(),attachments})
  const evidence = (id:string, before?:string) => host.chat.deliveryEvidence(chat.id,operator,id,before)
  const deliver = (runId:string, data:string|Buffer,path?:string) => host.chat.deliverDirect(
    runId,'notes.md',Buffer.from(data),path ? digest(path) : undefined).url.split('/').at(-1)!
  return {host, chat, send, evidence, deliver}
}

it('binds concurrent deliveries to distinct host calls, keeps links private, and preserves the first download', async () => {
  const {host,chat,send,evidence,deliver} = setup()
  const {runId} = send()
  let allowSecond!: () => void
  const gate = new Promise<void>(resolve => { allowSecond = resolve })
  const produce = (name:string) => host.activity.tool('direct_deliver',{triggerId:runId},async () => {
    await (name === 'two' ? gate : Promise.resolve())
    return {success:true, id:deliver(runId,name,'private/directory/notes.md')}
  })
  const pending = produce('two')
  const {id:first} = await produce('one')
  allowSecond()
  const {id:second} = await pending
  const left = evidence(first), right = evidence(second)
  expect(left.version).toMatchObject({id:first,sha256:digest('one'),integrity:'checked'})
  expect(right.version).toMatchObject({id:second,sha256:digest('two'),integrity:'checked'})
  expect(left.history.map(file=>[file.id,file.relation])).toEqual([[second,'path'],[first,'selected']])
  expect(Buffer.from(host.chat.delivery(chat.id,operator,first).bytes).toString()).toBe('one')
  expect(Buffer.from(host.chat.delivery(chat.id,operator,second).bytes).toString()).toBe('two')
  expect(left.origin.call?.name).toBe('direct_deliver')
  expect(left.origin.call!.id).not.toBe(right.origin.call!.id)
  expect(deliveriesForCall(host,chat.id,runId,left.origin.call!.id)).toEqual([{id:first,name:'notes.md'}])
  expect(deliveriesForCall(host,chat.id,'wrong',left.origin.call!.id)).toEqual([])
  expect(deliver(runId,'one','another-origin')).toBe(first)
  expect(evidence(first).origin.call).toEqual(left.origin.call)
  expect(JSON.stringify(left)).not.toContain('private/directory')
  expect(JSON.stringify(new ChatDeliveries(host).list(chat.id))).not.toMatch(/provenance|pathKey|assignmentId/)
  expect(JSON.stringify(host.chat.delivery(chat.id,operator,first).item)).not.toMatch(/provenance|pathKey/)
  expect(JSON.stringify(host.chat.view(chat.id,operator).messages)).not.toMatch(/provenance|pathKey/)
})

it('returns same-name cards in publication order with bounded pages, never hidden snapshots or drafts', () => {
  const {host,chat,send,evidence,deliver} = setup()
  const {runId} = send()
  const ids = Array.from({length:35},(_,n)=>deliver(runId,String(n)))
  const copy = new ChatDeliveries(host).workspaceFile(chat.id,runId,'notes.md',Buffer.from('internal'))
  const draft = new ChatDeliveries(host).text(chat.id,runId,'notes.md','private',false)
  const latest = ids.at(-1)!
  const first = evidence(latest), middle = evidence(latest,first.before), last = evidence(latest,middle.before)
  expect(first.history).toHaveLength(16)
  expect(last.before).toBeUndefined()
  const all = [...first.history,...middle.history,...last.history]
  expect(all.map(row=>row.id)).toEqual([...ids].reverse())
  expect(all.slice(1).every(row=>row.relation==='name')).toBe(true)
  for (const id of [copy.id,draft.id]) {
    expect(()=>evidence(id)).toThrow('unavailable')
    expect(()=>evidence(latest,id)).toThrow('unavailable')
  }
  expect(()=>host.chat.deliveryEvidence(chat.id,'someone-else',latest)).toThrow('Conversation not found')
  const other = host.chat.create(operator)
  expect(()=>host.chat.deliveryEvidence(other.id,operator,latest)).toThrow('unavailable')
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-message' AND id=?").run(first.origin.messageId)
  expect(()=>evidence(latest)).toThrow('unavailable')
  expect(evidence(ids[0]!).history.some(item=>item.id===latest)).toBe(false)
})

it('distinguishes supplied inputs from proven edits and never substitutes a different file version',async()=>{
  const {host,chat,send,evidence,deliver} = setup()
  const input = randomUUID()
  await host.chat.uploads.upload(chat.id,operator,input,{name:'data.csv',mimeType:'text/csv'},(async function*(){ yield Buffer.from('x,y') })())
  const {runId} = send([input])
  const id = deliver(runId,'written')
  expect(evidence(id).inputs).toEqual([{kind:'supplied',attachmentId:input,name:'data.csv',size:3,sha256:digest('x,y')}])
  const store = host.store
  const stored = store.get<DeliveryRow>('chat-delivery',id)!
  const data = store.db.prepare('UPDATE chat_delivery_bytes SET bytes=? WHERE id=?')
  data.run(Buffer.from('changed'),id)
  expect(evidence(id).version).toMatchObject({integrity:'mismatch',sha256:digest('written')})
  data.run(Buffer.from('short'),id)
  expect(evidence(id).version.integrity).toBe('missing')
  const {provenance,...legacy} = stored
  store.put('chat-delivery',id,legacy)
  data.run(Buffer.from('written'),id)
  expect(evidence(id).version).toMatchObject({integrity:'computed',sha256:digest('written')})
  const larger = Buffer.alloc(4*1024*1024+1,1)
  expect(evidence(deliver(runId,larger)).version).toMatchObject({integrity:'recorded',sha256:digest(larger)})
  store.db.prepare("DELETE FROM records WHERE kind='asset' AND id=?").run(input)
  expect(evidence(id).inputs).toEqual([])
})

it('protects the HTTP evidence route, withholds payloads and rejects unrelated cursors',async()=>{
  const {host,chat,send,deliver}=setup()
  const id=deliver(send().runId,'secret-delivery-contents')
  const server=await serve(host)
  try{
    const path=server.url+'/api/chat/conversations/'+chat.id+'/deliveries/'+id+'/evidence'
    const headers={authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim()}
    expect((await fetch(path)).ok).toBe(false)
    const response=await fetch(path,{headers})
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const data=await response.json() as ReturnType<typeof host.chat.deliveryEvidence>
    expect(data.version.id).toBe(id)
    expect(JSON.stringify(data)).not.toContain('secret-delivery-contents')
    expect((await fetch(path+'?acceptance=test',{headers})).status).toBe(400)
    expect((await fetch(path+'?before='+randomUUID(),{headers})).status).toBe(404)
    const commits=server.url+'/api/chat/commit-trail?conversation='+chat.id+'&repository=local&branch=main'
    for(const query of ['&offset=20','&offset=19&cursor='+'a'.repeat(40),'&cursor=HEAD~40','&offset=1000&cursor='+'a'.repeat(40)])
      expect((await fetch(commits+query,{headers})).status).toBe(400)
  }finally{
    server.server.closeAllConnections()
    await new Promise<void>(ok=>server.server.close(()=>ok()))
  }
})

it('links only same-conversation confirmed push receipts at this exact SHA and never exports provider data',()=>{
  const {host,chat,send}=setup()
  const {runId}=send(), sha='a'.repeat(40), other='b'.repeat(40)
  const repo='public/repo'
  const receipt={status:'complete',repository:repo,branch:'topic',sha,private:'should not appear'}
  const action={id:'push',actor:host.chat.permissionActor(runId)!,approved:true,tool:'github_git',args:{action:'push',repository:repo},
    facts:{sha,target:repo,branch:'topic'},phase:'complete',receipt:{success:true,contentItems:[{type:'inputText',text:JSON.stringify(receipt)}]}}
  host.store.put('chat-permission',action.id,action)
  const trail=(repository:string)=>{
    const commits:ChatCommit[]=[{id:other,author:{name:'agent'},at:8,message:'Published '+sha,
      commits:[{id:sha,author:{name:'another'},message:'message',at:7}]}]
    linkCommitHistory(host,host.store.get<ChatConversation>('chat-conversation',chat.id)!,repository,commits)
    return commits[0]!
  }
  const record=[{kind:'push',runId,sha}]
  expect(commitEvidenceForRun(host,chat.id,runId)).toEqual(record)
  expect(trail('local').evidence).toBeUndefined()
  expect(trail('github:'+repo).commits?.[0]?.evidence).toEqual(record)
  expect(trail('github:other/repo').commits?.[0]?.evidence).toBeUndefined()
  for (const invalid of [{phase:'uncertain'},{approved:false},{actor:{...action.actor,workerId:'another'}},{facts:{...action.facts,sha:other}},{actor:{runId,conversationId:randomUUID()}},
    {actor:{runId:'orphan',conversationId:chat.id}},{receipt:{...action.receipt,success:false}}]){
    host.store.put('chat-permission',action.id,{...action,...invalid})
    expect(commitEvidenceForRun(host,chat.id,runId)).toEqual([])
    expect(trail('local').commits?.[0]?.evidence).toBeUndefined()
  }
})

it('compares only published immutable copies in publication order with bounded binary and large-file fallbacks',()=>{
  const {host,chat,send,deliver}=setup()
  const {runId}=send()
  const earlier=deliver(runId,'1\n2\n3\n')
  const later=deliver(runId,'1\n2\nthird\n')
  const compare=(another:string)=>host.chat.deliveryComparison(chat.id,operator,earlier,another)
  const diff=compare(later)
  expect(diff).toMatchObject({kind:'text',from:{id:earlier},to:{id:later}})
  expect(diff.patch).toContain('-3\n+third')
  expect(host.chat.deliveryComparison(chat.id,operator,later,earlier).patch).toEqual(diff.patch)
  expect(compare(deliver(runId,Buffer.from([0,1,2]))).kind).toBe('binary')
  expect(compare(deliver(runId,Buffer.from([0xc0]))).kind).toBe('binary')
  expect(compare(deliver(runId,'\n'.repeat(41_000))).kind).toBe('large')
  expect(compare(deliver(runId,'a'.repeat(256*1024+1))).kind).toBe('large')
  expect(compare(deliver(send().runId,'1\n2\n3\n')).kind).toBe('same')
  const other=host.chat.deliverDirect(runId,'other.md',Buffer.from('private')).url.split('/').at(-1)!
  expect(()=>compare(other)).toThrow('unavailable')
  expect(()=>compare(earlier)).toThrow('unavailable')
  const draft = new ChatDeliveries(host).text(chat.id,runId,'notes.md','private',false)
  expect(()=>compare(draft.id)).toThrow('unavailable')
  host.store.db.prepare('UPDATE chat_delivery_bytes SET bytes=? WHERE id=?').run(Buffer.from('1\nX\n3\n'),earlier)
  expect(compare(later)).toMatchObject({kind:'unavailable'})
  expect(compare(later).patch).toBeUndefined()
})

it('attributes a file review to the approved revision only',()=>{
  const {host,chat,send,evidence}=setup()
  const {runId}=send()
  const draft=(content:string)=>{
    const response=host.chat.deliverText(runId,{name:'report.md',content,requireApproval:true})
    if(!('messageId' in response))throw Error('draft expected')
    const {messageId}=response
    const fileId=host.store.get<{fileReview:{fileId:string}}>('chat-message',messageId)!.fileReview.fileId
    return {messageId,fileId}
  }
  const one=draft('draft')
  expect(()=>evidence(one.fileId)).toThrow('unavailable')
  const two=draft('finished')
  host.chat.answerFileReview(chat.id,operator,two.messageId,'approved')
  expect(evidence(two.fileId)).toMatchObject({version:{sha256:digest('finished')},reviews:{approvedAt:expect.any(Number)}})
  expect(evidence(two.fileId).history).toHaveLength(1)
  expect(()=>evidence(one.fileId)).toThrow('unavailable')
})

it('links the approved execution, never its pending request, replay, another actor or a mismatched receipt',async()=>{
  const {host,chat,send}=setup()
  const {runId}=send()
  const principal={...host.chat.permissionActor(runId)!,mode:'ask' as const}
  const conversation=host.store.get<ChatConversation>('chat-conversation',chat.id)!
  const sha='d'.repeat(40),repository='demo/repository',branch='topic'
  const args={repository,action:'push',branch},facts={target:repository,branch,sha}
  const actionId=permissionActionId(principal,'github_git',args,facts)
  let effects=0
  const perform=async()=>{
    effects++
    return {success:true,contentItems:[{type:'inputText' as const,text:JSON.stringify({status:'complete',repository,branch,sha})}]}
  }
  let current=''
  const invoke=()=>host.activity.tool('github_git',{triggerId:runId},()=>{
    current=host.activity.currentToolId()!
    return host.permissions.run(principal,'github_git',args,facts,perform)
  })
  const links=(id:string)=>commitsForCall(host,chat.id,runId,id)
  expect((await invoke()).permission).toBe('pending')
  const pending=current
  expect(host.permissions.get(actionId)?.publicationCallId).toBeUndefined()
  expect(links(pending)).toEqual([])
  host.permissions.decide(actionId,true,()=>{})
  expect((await invoke()).success).toBe(true)
  const source=current
  expect((await invoke()).success).toBe(true)
  const replay=current
  expect(effects).toBe(1)
  const action=host.permissions.get(actionId)!
  expect(action.publicationCallId).toBe(source)
  expect(links(pending)).toEqual([])
  expect(links(replay)).toEqual([])
  expect(links(source)).toEqual([{kind:'push',sha}])
  expect(commitEvidenceForRun(host,chat.id,runId)).toEqual([{kind:'push',runId,sha,callId:source}])
  expect(inspectChatCalls(host,conversation,{call:source},()=>undefined)).toMatchObject({
    commits:[{kind:'push',sha}],
  })
  for(const invalid of [{publicationCallId:randomUUID()}, {publicationCallId:pending},
    {actor:{...principal,workerId:'missing'}}, {actor:{...principal,ticketId:'missing'}},
    {facts:{...facts,target:'other/repository'}}, {args:{...args,branch:'elsewhere'}},
    {receipt:{...action.receipt,permission:'uncertain'}}]){
    host.store.put('chat-permission',actionId,{...action,...invalid})
    expect(links(source)).toEqual([])
    expect(links(pending)).toEqual([])
  }
})
