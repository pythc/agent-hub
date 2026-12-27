import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { editFacts } from '../src/direct-files.ts'
import { permissionActionId } from '../src/chat-permissions.ts'
import { workChecks } from '../src/chat-work-center.ts'
import { callQuery } from '../src/chat-calls.ts'
import type { CallPage } from '../src/chat-insight-contract.ts'
import type { RouterGoal } from '../src/router-goals.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import type { ChatConversation } from '../src/chat.ts'
import type { WorkPage } from '../web/shared/task-center.ts'

const owner = 'local-operator'
const clean: Array<() => Promise<void>> = []
afterEach(async () => { for (const finish of clean.splice(0)) await finish() })
function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'work-center-')))
  const config = configSchema.parse({
    stateDir: join(cwd, 'state'), port: 0, work: { sandboxDriver: 'disabled' },
    execution: { router: { mode: 'host' }, management: { enabled: true },
      workers: [{ id: 'research', label: 'Research', backend: 'codex' }] },
    sources: [{ id: 'local', kind: 'local', cwd, allowedActors: ['operator'] }],
  })
  let calls = 0
  const h = new Runtime(config, { model: { async run() {
    calls++
    return { threadId: randomUUID(), turnId: randomUUID(), text: 'done' }
  } } })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  clean.push(async () => {
    if (server) await server.shutdown()
    else await h.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  return { h, calls: () => calls, start: async () => server = await serve(h) }
}

it('limits the work center and deep-linked results to the current visible owner and avoids replay on inspection', async () => {
  const {h, calls, start} = fixture(), server = await start()
  const headers = {authorization: 'Bearer ' + readFileSync(server.tokenPath, 'utf8').trim()}
  const url = server.url + '/api/chat/work-center'
  const direct = h.chat.create(owner, undefined, 'direct')
  const run = h.chat.send(direct.id, owner, {clientMessageId:randomUUID(), text:'Reconcile this result'}).runId
  h.store.jobState('direct:'+run,'uncertain')
  const others = [h.chat.create('someone'),h.chat.create(owner),h.chat.create(owner),h.chat.create(owner)]
  for (const [index,c] of others.entries()) {
    const record = h.store.get<ChatConversation>('chat-conversation',c.id)!
    const change = [{}, {archived:true}, {deletedAt:1}, {roppoDelivery:{}}][index]
    h.store.put('chat-conversation', c.id, {...record,title:'hidden conversation',...change})
  }
  const receipt = {id:'unknown', actor:{conversationId:direct.id,runId:run}, phase:'uncertain',
    tool:'direct_edit', args:{oldText:'private body'}, facts:{command:'private command'}, automatic:true, createdAt:1}
  h.store.put('chat-permission',receipt.id,receipt)
  const get = (path:string) => fetch(path,{headers})
  expect((await fetch(url)).status).toBe(401)
  const response = await get(url+'?view=attention')
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const visible = await response.json() as WorkPage
  expect(visible.conversations.map(item=>item.id)).toEqual([direct.id])
  expect(visible.items).toMatchObject([{kind:'run',id:run,title:'Reconcile this result',state:'uncertain'}])
  expect(JSON.stringify(visible)).not.toMatch(/private|hidden/)
  const lookup = server.url + '/api/chat/work-search'
  const search = (input:object) => fetch(lookup, { method:'POST', headers:{...headers,'Content-Type':'application/json'}, body: JSON.stringify(input) })
  expect((await fetch(lookup,{method:'POST',body:'{}'})).status).toBe(401)
  const results = await search({ view:'issues' })
  expect(results.status).toBe(200)
  expect(results.headers.get('cache-control')).toContain('no-store')
  const records = await results.json()
  expect(records).toMatchObject({ items:[{ kind:'run', conversationId:direct.id, runId:run, outcome:'uncertain' }] })
  expect(JSON.stringify(records)).not.toMatch(/private|hidden|permission/)
  expect(await (await search({ q:'private body' })).json()).toEqual({ items:[] })
  expect((await search({ q:'x'.repeat(121) })).status).toBe(400)
  expect((await search({ owner:'someone' })).status).toBe(400)
  const detail = (cid:string) => server.url+'/api/chat/conversations/'+cid+'/work-detail?kind=run&id='+run
  const outcome = (cid:string) => server.url+'/api/chat/conversations/'+cid+'/checkpoints/outcome'
  expect((await fetch(outcome(direct.id))).status).toBe(401)
  for(const other of others){
    expect((await search({conversation:other.id})).status).toBe(404)
    expect((await get(url+'?conversation='+other.id)).status).toBe(404)
    expect((await get(detail(other.id))).status).toBe(404)
    expect((await get(outcome(other.id))).ok).toBe(false)
  }
  const column = await get(outcome(direct.id))
  expect(column.headers.get('cache-control')).toContain('no-store')
  const branch = await column.json()
  expect(branch).toMatchObject({conversationId:direct.id,turn:{id:run,state:'uncertain',uncertain:true}})
  expect(JSON.stringify(branch)).not.toMatch(/private|hidden|receipt|permission/)
  expect((await get(outcome(direct.id)+'?run='+run)).status).toBe(400)
  const inspect = await get(detail(direct.id))
  expect(inspect.status).toBe(200)
  expect(await inspect.json()).toMatchObject({state:'uncertain',uncertain:true})
  expect((await get(url+'?view=made-up')).status).toBe(400)
  expect((await get(url+'?before=invalid')).status).toBe(400)
  expect(h.store.get('chat-permission', receipt.id)).toEqual(receipt)
  expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+run)?.state).toBe('uncertain')
  expect(calls()).toBe(0)
})

it('only discloses an exact, owner-visible skill selection and never its instructions or the current file', async () => {
  const {h, calls, start} = fixture()
  const c = h.chat.create(owner, undefined, 'direct')
  const other = h.chat.create('someone', undefined, 'direct')
  const skill = {id:'snapshot',name:'Release checklist',instructions:'confidential instructions',file:'/inaccessible/example.md'}
  const {runId} = h.chat.send(c.id, owner, {clientMessageId:randomUUID(), text:'Review', skillId:skill.id}, () => skill)
  const replyId = 'reply:direct:' + runId
  h.chat.preparationActivity(runId, 'chat_skill_load', skill, 'worker')
  h.chat.preparationActivity(runId, 'chat_skill_load', {...skill,id:'other'})
  h.chat.reply('direct:'+runId, runId, 'Done')
  h.store.jobState('direct:'+runId, 'done')
  const server = await start()
  const headers = {authorization: 'Bearer ' + readFileSync(server.tokenPath,'utf8').trim()}
  const url = (cid:string) => server.url+'/api/chat/conversations/'+cid+'/run-sources?'+new URLSearchParams({run:runId,reply:replyId})
  const get = () => fetch(url(c.id), {headers})
  expect((await fetch(url(c.id))).status).toBe(401)
  expect((await fetch(url(other.id), {headers})).status).toBe(404)
  expect((await fetch(url(c.id)+'&extra=a',{headers})).status).toBe(400)
  const expected = {runId,replyId,memories:[],experience:[],skill:{name:skill.name,loaded:false}}
  const first = await get()
  expect(first.headers.get('cache-control')).toContain('no-store')
  expect(await first.json()).toEqual(expected)
  h.chat.preparationActivity(runId,'chat_skill_load',skill)
  expect(await (await get()).json()).toEqual({...expected,skill:{name:skill.name,loaded:true}})
  const run = h.store.get<Record<string,unknown>>('chat-run',runId)!
  for (const state of [{cancelled:true},{roppoDelivery:{}},{remotePeer:{}},{feedback:[]},{directReplyIndex:1}]) {
    h.store.put('chat-run',runId,{...run,...state})
    expect((await get()).status).toBe(404)
  }
  h.store.put('chat-run',runId,run)
  h.store.jobState('direct:'+runId,'uncertain')
  expect((await get()).status).toBe(404)
  expect(calls()).toBe(0)
})

it('reads unanswered choices and private file reviews beyond the transcript window until the original endpoint closes them', () => {
  const { h } = fixture()
  const c = h.chat.create(owner), direct = h.chat.create(owner, undefined, 'direct')
  const {runId} = h.chat.send(c.id, owner, {clientMessageId:randomUUID(), text:'Choose the release layout'})
  const {messageId} = h.chat.requestDecision(runId,{question:'Which layout?',options:[{label:'Table'},{label:'List'}]})
  const draft = h.chat.deliverText(runId,{name:'draft.md',content:'Draft review text',requireApproval:true})
  if(!('messageId' in draft))throw Error('Expected a file review')
  const seed = h.chat.view(c.id,owner).messages[0]!
  for(let i=0;i<105;i++)h.store.put('chat-message','later-'+i,{...seed,id:'later-'+i,sequence:seed.sequence+10+i})
  expect(h.chat.view(c.id,owner).messages.some(m=>m.id===messageId)).toBe(false)
  const pending = () => h.chat.workCenter(owner,{view:'attention'}).items
  expect(pending().map(row=>row.id).sort()).toEqual([messageId,draft.messageId].sort())
  expect(JSON.stringify(pending())).not.toContain('Draft review text')
  expect(h.chat.workDetail(c.id,owner,'request',draft.messageId)).toMatchObject({text:'Draft review text'})
  expect(h.chat.workDetail(c.id,owner,'request',messageId)).toMatchObject({kind:'choice',decision:{question:'Which layout?'}})
  expect(()=>h.chat.workDetail(direct.id,owner,'request',draft.messageId)).toThrow()
  expect(h.chat.workCenter(owner,{view:'all',conversation:direct.id}).items).toEqual([])
  const reply = h.chat.answerDecision(c.id,owner,messageId,'List')
  h.chat.answerFileReview(c.id,owner,draft.messageId,'denied')
  expect(pending()).toEqual([])
  expect(()=>h.chat.workDetail(c.id,owner,'request',messageId)).toThrow()
  expect(h.chat.workCenter(owner,{view:'approvals',result:'answered'}).items).toMatchObject([{id:messageId}])
  expect(h.chat.workCenter(owner,{view:'approvals',result:'denied'}).items).toMatchObject([{id:draft.messageId}])
  const userId='user:'+reply.runId
  const answer=h.store.get<{createdAt:number}>('chat-message',userId)!
  const choice=()=>h.chat.workDetail(c.id,owner,'decision',messageId)
  expect(choice()).toMatchObject({kind:'choice',decision:{answer:'List'},answeredAt:answer.createdAt})
  expect(h.chat.workDetail(c.id,owner,'decision',draft.messageId)).toMatchObject({kind:'file',published:false})
  const revision=h.chat.deliverText(runId,{name:'draft.md',content:'Approved revision',requireApproval:true})
  if(!('messageId' in revision))throw Error('Expected another draft')
  h.chat.answerFileReview(c.id,owner,revision.messageId,'approved')
  const file=h.chat.view(c.id,owner).deliveries.find(file=>file.name==='draft.md')!
  expect(h.chat.workDetail(c.id,owner,'decision',revision.messageId))
    .toMatchObject({kind:'file',published:true,runId,review:{fileId:file.id,state:'approved'}})
  expect(()=>h.chat.workDetail(direct.id,owner,'decision',messageId)).toThrow()
  for(const mismatch of [{quote:{messageId:'different'}},{conversationId:direct.id},{text:'Other'}]){
    h.store.put('chat-message',userId,{...answer,...mismatch})
    expect(choice()).toMatchObject({answeredAt:undefined})
  }
  h.store.put('chat-message',userId,answer)
  h.store.put('history-plan','clearing',{id:'clearing',records:[['chat-message',userId]]})
  expect(choice()).toMatchObject({answeredAt:undefined})
})

it('separates request, decision and proven command end times without changing the saved permission', async () => {
  const {h,calls}=fixture(), c=h.chat.create(owner,undefined,'direct')
  const actor={conversationId:c.id,workerId:'research',runId:'run'}
  const read=(id:string)=>h.chat.workDetail(c.id,owner,'decision',id)
  const createdAt=Date.UTC(2025,3,2,23,59,59), id='edit'
  const original={id,createdAt,automatic:false,phase:'pending',actor,tool:'file_patch',args:{},facts:{}}
  h.store.put('chat-permission',id,original)
  h.permissions.decide(id,false,()=>{})
  const denied=h.store.get<{decidedAt:number}>('chat-permission',id)!
  expect(read(id)).toMatchObject({createdAt,decision:{state:'denied',at:denied.decidedAt}})
  expect(h.store.get('chat-permission',id)).toEqual(denied)
  expect(h.chat.workCenter(owner,{view:'approvals'}).items).toEqual([expect.objectContaining({id,at:createdAt})])
  for(const decidedAt of [undefined,createdAt-1,8.65e15,'yesterday']){
    h.store.put('chat-permission',id,{...denied,decidedAt})
    expect(read(id)).toMatchObject({decision:undefined})
  }

  await h.approvals.request('ticket',{id:'form',method:'item/tool/requestUserInput',
    params:{questions:[{id:'word',question:'Confirm?',isSecret:true}]}},actor)
  const form=h.store.list<{id:string}>('approval')[0]!
  h.approvals.answer(form.id,{word:{answers:['hidden-answer']}})
  const saved=h.store.get<{decidedAt:number}>('approval',form.id)!
  expect(read(form.id)).toMatchObject({decision:{state:'answered',at:saved.decidedAt}})
  expect(JSON.stringify(read(form.id))).not.toContain('hidden-answer')

  const jobId='job', decidedAt=createdAt+1500, endedAt=decidedAt+2500
  const grant={...original,phase:'complete',approved:true,decidedAt,jobId,tool:'workspace_shell'}
  const job={id:jobId,kind:'shell',state:'completed',ticketId:'direct:run',createdAt:decidedAt+1,
    endedAt,result:{id:jobId,endedAt,output:'private-output'}}
  h.store.put('chat-permission',id,{...grant,phase:'cancelled'})
  expect(read(id)).toMatchObject({decision:{state:'approved',at:decidedAt},request:{state:'expired'}})
  h.store.put('chat-permission',id,grant)
  h.store.put('work',jobId,job)
  expect(read(id)).toMatchObject({decision:{state:'approved',at:decidedAt},executionEndedAt:endedAt})
  expect(JSON.stringify(read(id))).not.toContain('private-output')
  for(const mismatch of [{ticketId:'other'},{state:'interrupted'},{result:{id:'different',endedAt}},{createdAt}]){
    h.store.put('work',jobId,{...job,...mismatch})
    expect(read(id)).toMatchObject({executionEndedAt:undefined})
  }
  h.store.put('work',jobId,job)
  h.store.put('history-plan','clearing',{id:'clearing',records:[['work',jobId]]})
  expect(read(id)).toMatchObject({executionEndedAt:undefined})
  expect(h.store.get('chat-permission',id)).toEqual(grant)
  expect(calls()).toBe(0)
})

it('combines approval history over tied timestamps without disclosing proposals or inferring a successful execution', () => {
  const {h} = fixture(), a = h.chat.create(owner), b = h.chat.create(owner,undefined,'direct')
  const seed = (id:string,conversationId:string,at=1000,automatic=false) => {
    h.store.put('chat-permission',id,{id,createdAt:at,phase:'complete',automatic,actor:{conversationId,workerId:'research',runId:'run',ticketId:'ticket'},
      tool:'workspace_shell',facts:{command:'sensitive proposal'},args:{},receipt:{success:false},notice:'Check a file'})
  }
  for(let i=0;i<45;i++)seed('item-'+String(i).padStart(2,'0'),i%2?a.id:b.id)
  seed('automatic',a.id,1001,true)
  seed('foreign',h.chat.create('elsewhere').id,1002)
  const page = (before?:string) => h.chat.workCenter(owner,{view:'approvals',q:'FILE',before})
  const first = page()
  expect(first.items).toHaveLength(20)
  expect(JSON.stringify(first)).not.toMatch(/sensitive|automatic|foreign/)
  seed('new',a.id,1003)
  const second = page(first.next)
  const last = page(second.next)
  expect(last.next).toBeUndefined()
  expect([...first.items,...second.items,...last.items].map(i=>i.id)).toEqual(
    Array.from({length:45},(_,i)=>'item-'+String(44-i).padStart(2,'0')))
  expect(first.items[0]).toMatchObject({state:'approved',id:'item-44'})
  expect(first.items[0]?.execution).toBe('failed')
  expect(h.chat.workDetail(b.id,owner,'decision','item-44')).toMatchObject({
    request:{executionState:'failed',facts:{command:'sensitive proposal'}}
  })
  expect(()=>h.chat.workCenter(owner,{view:'history',before:first.next})).toThrow()
})

it('paginates across conversations, filters by subject and keeps deleted sources hidden', () => {
  const { h } = fixture()
  const a = h.chat.create(owner), b = h.chat.create(owner,undefined,'direct')
  h.chat.update(b.id,owner,{title:'Documents'})
  for (let i=0;i<49;i++) {
    const id = 'turn-'+i, conversationId = i%2?a.id:b.id
    h.store.put('chat-run',id,{id,conversationId,createdAt:30,triggerId:id})
    h.store.put('chat-message','user:'+id,{id:'user:'+id,runId:id,conversationId,createdAt:30,
      role:'user',sequence:i,text:i===31?'Find this report':'History'})
  }
  const next = (before?:string) => h.chat.workCenter(owner,{view:'history',before})
  const one = next(), two = next(one.next), three = next(two.next)
  const entries = [...one.items,...two.items,...three.items]
  expect(entries).toHaveLength(49)
  expect(new Set(entries.map(item=>item.id)).size).toBe(49)
  expect(h.chat.workCenter(owner,{view:'all',q:'REPORT'}).items).toMatchObject([{id:'turn-31'}])
  expect(h.chat.workCenter(owner,{view:'all',q:'DOCUMENTS'}).items.every(i=>i.conversationId===b.id)).toBe(true)
  expect(h.chat.workDetail(b.id,owner,'run','turn-8')).toMatchObject({state:'recorded'})
  h.chat.update(b.id,owner,{archived:true})
  expect(h.chat.workCenter(owner,{view:'all',q:'DOCUMENTS'}).items).toEqual([])
  expect(()=>h.chat.workDetail(b.id,owner,'run','turn-8')).toThrow()
})

it('binds a result to a single run, even for older replies, and keeps worker-only messages private', () => {
  const { h } = fixture()
  const c = h.chat.create(owner,undefined,'direct')
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Make the report'})
  const add = (id:string,sequence:number,extra:Record<string,unknown>) => h.store.put('chat-message',id,{
    id,sequence,runId,conversationId:c.id,createdAt:Date.now(),text:'hidden',role:'assistant',status:'complete',...extra})
  add('reply:'+runId,2,{text:'Public answer'})
  for (let i=0;i<110;i++) add('private:'+i,10+i,{commentary:true})
  add('worker:handoff',121,{recipient:{id:'router'},speaker:{id:'research',kind:'worker',label:'Research'}})
  add('other-answer',122,{runId:'other',text:'Not this turn'})
  add('partial',123,{status:'streaming'})
  h.chat.recordWorkerPatch('direct:'+runId,'a','diff --git a/test.txt b/test.txt\n--- a/test.txt\n+++ b/test.txt\n@@ -1 +1 @@\n-before\n+after\n')
  const detail = h.chat.workDetail(c.id,owner,'run',runId)
  expect(detail).toMatchObject({title:'Make the report',reply:{text:'Public answer'},changes:{edits:1,files:1}})
  expect(JSON.stringify(detail)).not.toMatch(/hidden|Not this turn/)
})

it('retains the last completed answer ahead of late file cards and member evidence across transcript pages', () => {
  const { h } = fixture()
  const c = h.chat.create(owner,undefined,'direct')
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'x'.repeat(601)})
  h.chat.deliverDirect(runId,'results.md',Buffer.from('delivered'))
  const file = h.chat.view(c.id,owner).deliveries[0]!
  const add = (id:string,sequence:number,extra:Record<string,unknown>) => h.store.put('chat-message',id,{
    id,sequence,runId,conversationId:c.id,createdAt:Date.now(),text:'internal',role:'assistant',status:'complete',...extra})
  add('reply:'+runId,3,{text:'Completed answer'})
  add('direct-file:late',4,{text:file.name,deliveries:[file]})
  add('review-note',5,{text:'Private planning',planningOnly:true})
  add('partial',6,{status:'interrupted'})
  for (let i=0;i<104;i++) add('progress:'+i,10+i,{commentary:true})
  for (const task of ['one','two']) add('worker:'+task,task==='one'?114:115,{
    recipient:{id:'router'},ticketId:task,handoff:'files',deliveries:[file,{id:'missing',name:'unpublished'}],
    fileChanges:[{id:'patch-'+task,path:'same.md'}],
  })
  expect(h.chat.view(c.id,owner).hasMore).toBe(true)
  const result = h.chat.workDetail(c.id,owner,'run',runId)
  expect(result).toMatchObject({title:'x'.repeat(600),titleTruncated:true,reply:{text:'Completed answer'},
    documents:[{name:'results.md'}],changes:{edits:2,files:2}})
  expect(JSON.stringify(result)).not.toMatch(/internal|Private planning|unpublished/)
  const branch = h.chat.checkpointWorkspaces.outcome(c.id,owner)
  expect(branch.turn).toMatchObject({id:runId,question:'x'.repeat(601),answer:'Completed answer',
    deliveries:['results.md'],files:['same.md','same.md'],fileCount:2})
  expect(JSON.stringify(branch)).not.toMatch(/internal|Private planning|unpublished|titleTruncated/)
  expect(h.chat.workspacePreview(c.id,owner)).toBe('Completed answer')
  add('many-files',116,{ticketId:'job',recipient:{id:'router'},fileChanges:Array.from({length:105},(_,i)=>({
    id:'file-'+i,path:'dir/'+i+'.txt',
  }))})
  add('long-answer',117,{text:'a'.repeat(16_001)})
  const many = h.chat.checkpointWorkspaces.outcome(c.id,owner).turn!
  expect(many.files).toHaveLength(100)
  expect(many.fileCount).toBe(107)
  expect(many.answer).toHaveLength(16_000)
  expect(many.answerTruncated).toBe(true)
})

it('reveals complete, validated file edits only on scoped review, without changing the grant or its compact preview', () => {
  const { h } = fixture()
  const chat = h.chat.create(owner,undefined,'direct'), foreign = h.chat.create(owner)
  const {runId} = h.chat.send(chat.id,owner,{clientMessageId:randomUUID(),text:'Review the edit'})
  const actor = h.chat.permissionActor(runId)!
  const args = {path:'folder/project.txt',revision:'new',edits:[{oldText:'',newText:'x'.repeat(1800)+' end of file'}]}
  const facts = editFacts(args), id = permissionActionId(actor,'file_patch',args,facts)
  const action = {id,actor,createdAt:1,automatic:false,phase:'pending',tool:'file_patch',args,facts}
  h.store.put('chat-permission',id,action)
  expect(facts.change).toHaveLength(1000)
  expect(JSON.stringify(h.chat.workCenter(owner,{view:'attention'}))).not.toContain('end of file')
  expect(()=>h.chat.workDetail(foreign.id,owner,'request',id)).toThrow()
  const complete = {request:{facts:{path:args.path,revision:'new',change:JSON.stringify(args.edits)}}}
  expect(h.chat.workDetail(chat.id,owner,'request',id)).toMatchObject(complete)
  expect(h.store.get('chat-permission',id)).toEqual(action)
  expect(h.chat.view(chat.id,owner).approvals.find(a=>a.id===id)?.facts.change).toHaveLength(1000)
  h.store.put('chat-permission',id,{...action,phase:'complete'})
  const listed = (q:string) => h.chat.workCenter(owner,{view:'approvals',q}).items
  expect(listed('PROJECT.TXT')).toMatchObject([{id,title:'project.txt',proposedEdits:1}])
  expect(listed('file_patch')).toEqual(listed('project.txt'))
  expect(JSON.stringify(listed(''))).not.toMatch(/folder|end of file/)
  expect(listed('end of file')).toEqual([])
  expect(h.chat.workDetail(chat.id,owner,'decision',id)).toMatchObject(complete)
  expect(()=>h.chat.workDetail(chat.id,owner,'request',id)).toThrow()
  h.store.put('chat-permission',id,{...action,phase:'complete',args:{...args,path:'elsewhere.txt'}})
  expect(JSON.stringify(h.chat.workDetail(chat.id,owner,'decision',id))).not.toContain('end of file')
  expect(listed('')[0]).not.toHaveProperty('proposedEdits')
  h.store.put('history-plan','cleanup',{id:'cleanup',records:[['chat-permission',id]]})
  expect(h.chat.workCenter(owner,{view:'approvals'}).items).toEqual([])
  expect(()=>h.chat.workDetail(chat.id,owner,'decision',id)).toThrow()
})

it('shows only the declared check labels and scoped verdicts, without disclosing evidence or claiming a node is final',()=>{
  const { h } = fixture()
  const goal = {id:'goal',triggerId:'turn',scopeId:'scope',entryId:'entry',finalRoundId:'final',
    criteria:[{id:'report',description:'Signed report'}], nodes:[{id:'step',roundId:'review',title:'Inspect'}]} as RouterGoal
  const round = {id:'review',goalId:'goal',triggerId:'turn',scopeId:'scope',entryId:'entry',nodeId:'step',at:1,finishedAt:2,
    checks:[{criterionId:'report',verdict:'passed',explanation:'sensitive',method:'program'}],
    snapshot:{evidence:['private']},state:'passed'}
  h.store.put('goal-verification','review',round)
  h.store.put('goal-verification','final',{...round,id:'final',nodeId:undefined,scopeId:'other'})
  expect(workChecks(h,goal)).toEqual([{title:'Inspect',state:'passed',at:2,
    checks:[{label:'Signed report',verdict:'passed',method:'program'}]}])
  h.store.put('history-plan','cleanup',{id:'cleanup',records:[['goal-verification','review']]})
  expect(workChecks(h,goal)).toEqual([])
})

it('uses the original schedule scope, read-only status and optimistic revision on pause or resume', () => {
  const { h, calls } = fixture()
  h.scopes.command({action:'scope.put',operationId:'seed',expectedRevision:0,scope:{
    id:'local',tenantId:'local',name:'Local',managers:[JSON.stringify(['local','operator'])],
    sourceIds:['local'],workerIds:[],backendIds:['codex']}})
  const c=h.chat.create(owner), other=h.chat.create(owner)
  const {runId}=h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Check Wednesday'})
  const context=h.scopes.context(h.store.triggers.get(runId)!,'local:chat:'+c.id)!
  const startAt = new Date(Date.now()+3600000).toISOString()
  const schedule={id:'review',name:'Review checklist',triggerId:runId,prompt:'Private schedule body',
    mode:'standalone',notification:'always',timing:{kind:'once',startAt}}
  h.proactive.command({action:'schedule.put',scopeId:context.route.scopeId,operationId:'create',expectedRevision:0,schedule},context)
  const page=()=>h.chat.workCenter(owner,{view:'scheduled'}).items
  expect(page()).toMatchObject([{kind:'schedule',id:'review',state:'scheduled',conversationId:c.id}])
  expect(JSON.stringify(page())).not.toContain('Private schedule body')
  expect(()=>h.chat.workDetail(other.id,owner,'schedule','review')).toThrow()
  expect(h.chat.workDetail(c.id,owner,'schedule','review')).toMatchObject({revision:1,active:true})
  const change={id:'review',active:false,expectedRevision:1,operationId:randomUUID()}
  h.chat.changeSchedule(c.id,owner,change)
  expect(()=>h.chat.changeSchedule(c.id,owner,{...change,operationId:randomUUID(),active:true})).toThrow('Revision')
  expect(page()).toMatchObject([{kind:'schedule',id:'review',state:'disabled'}])
  expect(h.chat.workDetail(c.id,owner,'schedule','review')).toMatchObject({revision:2,active:false})
  expect(calls()).toBe(0)
})

it('reads assignment routing once per work page, keeping owner, routing and history decisions current', () => {
  const {h,calls}=fixture()
  const create=(as=owner)=>{
    const id=h.chat.create(as).id
    return h.store.get<ChatConversation>('chat-conversation',id)!
  }
  const a=create(), b=create(), other=create('other')
  create()
  const assign=(c:ChatConversation,title:string)=>{
    const ticketId=randomUUID(), callId=randomUUID()
    const {runId:triggerId}=h.chat.send(c.id,c.owner,{clientMessageId:randomUUID(),text:title})
    const route={discussion:c.discussion,parentTrigger:triggerId}
    h.store.put('ticket',ticketId,{id:ticketId,title,origin:{triggerId},assignments:[],ended:{by:'router'},
      createdAt:new Date(1).toISOString(),updatedAt:new Date(2).toISOString()})
    h.store.put('worker-assignment',ticketId,{...route,ticketId,workerId:'research',source:c.sourceId,actor:c.actor,mode:'host'})
    h.store.put('chat-call',callId,{id:callId,ticketId,runId:triggerId,conversationId:c.id,triggerId,
      kind:'tool',name:'direct_read',state:'completed',startedAt:1,endedAt:2})
    return {ticketId,task:'ticket:'+ticketId,callId,route}
  }
  const one=assign(a,'First'), two=assign(b,'Second'), foreign=assign(other,'Other owner')
  const authority=vi.spyOn(h,'taskAuthority')
  const listing=(as=owner,conversation?:string)=>{
    authority.mockClear()
    const page=h.chat.workCenter(as,{view:'all',conversation})
    expect(authority.mock.calls.length).toBeLessThanOrEqual(3)
    const rows=page.items.filter(row=>row.kind==='task')
    const index=new Map(rows.map(row=>[row.id,row.conversationId]))
    expect(index.size).toBe(rows.length)
    return index
  }
  const read=()=>h.chat.inspectCalls(a.id,owner,{task:one.task}) as CallPage
  try {
    h.chat.workCenter(owner,{view:'scheduled'})
    h.chat.workCenter(owner,{view:'approvals'})
    expect(authority).not.toHaveBeenCalled()
    expect(listing()).toEqual(new Map([[one.task,a.id],[two.task,b.id]]))
    expect(listing(owner,b.id)).toEqual(new Map([[two.task,b.id]]))
    expect(listing('other')).toEqual(new Map([[foreign.task,other.id]]))
    expect(()=>listing(owner,other.id)).toThrow('Conversation not found')
    authority.mockClear()
    expect(read().calls.map(row=>row.id)).toEqual([one.callId])
    expect(authority.mock.calls.length).toBeLessThanOrEqual(3)
    // A continuation changes the responsible chat until explicit routing supersedes it.
    h.store.put('task-continuation',one.ticketId,{discussion:b.discussion,triggerId:two.route.parentTrigger})
    expect(listing()).toEqual(new Map([[one.task,b.id],[two.task,b.id]]))
    expect(listing(owner,a.id).size).toBe(0)
    expect(()=>read()).toThrow('no longer available')
    h.store.put('task-routing',one.ticketId,one.route)
    expect(listing(owner,a.id)).toEqual(new Map([[one.task,a.id]]))
    expect(read().calls.map(row=>row.id)).toEqual([one.callId])
    h.store.put('history-plan','clearing',{id:'clearing',records:[['ticket',one.ticketId]]})
    expect(listing()).toEqual(new Map([[two.task,b.id]]))
    expect(()=>read()).toThrow('no longer available')
    // A new plan takes over the existing ticket in both scopes without a second row.
    const parent=randomUUID()
    h.store.put('chat-call',parent,{id:parent,kind:'router',name:'router',runId:two.route.parentTrigger,
      conversationId:b.id,state:'running',startedAt:Date.now()})
    expect(h.chat.publishPlan(parent,{title:'Review',steps:[{id:'check',title:'Check',state:'running'}]})).toBe(true)
    const [plan]=listing().keys()
    expect(plan).toMatch(/^plan:/)
    expect(listing()).toEqual(new Map([[plan,b.id]]))
    expect(listing(owner,b.id)).toEqual(listing())
    expect((h.chat.inspectCalls(b.id,owner,{task:plan!}) as CallPage).calls.map(call=>call.id)).toEqual([two.callId])
    expect(calls()).toBe(0)
  } finally { authority.mockRestore() }
})

it('links an explicit public task plan to its originating run and removes it when history is cleared', () => {
  const { h } = fixture(), c = h.chat.create(owner), other = h.chat.create(owner)
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Draft the plan'})
  const call = {id:'plan-activity',kind:'router',runId,conversationId:c.id,state:'running',startedAt:Date.now(),name:'Plan'}
  h.store.put('chat-call',call.id,call)
  expect(h.chat.publishPlan(call.id,{title:'Guide',steps:[{id:'draft',title:'Write the guide',state:'running'}]})).toBe(true)
  const task = h.chat.workCenter(owner,{view:'running'}).items.find(row=>row.kind==='task')!
  expect(task).toMatchObject({title:'Guide',state:'running'})
  expect(h.chat.workDetail(c.id,owner,'run',runId)).toMatchObject({tasks:[{id:task.id,title:'Guide'}]})
  expect(h.chat.workDetail(c.id,owner,'task',task.id)).toMatchObject({
    activity:{title:'Guide',steps:[{title:'Write the guide'}]},rounds:[]})
  expect(()=>h.chat.workDetail(other.id,owner,'task',task.id)).toThrow()
  h.store.put('history-plan','clearing',{id:'clearing',records:[['chat-plan',task.id]]})
  expect(h.chat.workCenter(owner,{view:'all'}).items.some(row=>row.id===task.id)).toBe(false)
  expect(()=>h.chat.workDetail(c.id,owner,'task',task.id)).toThrow()
})

it('scopes linked calls to visible tools across the exact plan and its continuation, before pagination', () => {
  const {h} = fixture(), c = h.chat.create(owner), other = h.chat.create(owner)
  const first = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Check a plan'}).runId
  const next = randomUUID(), hidden = randomUUID()
  h.store.put('chat-run', next, {id:next, conversationId:c.id, triggerId:next, createdAt:100})
  h.store.put('chat-run', hidden, {id:hidden, conversationId:c.id, feedback:true, createdAt:100})
  const add = (runId:string|undefined, extra:object={}) => {
    const row = {id:randomUUID(),kind:'tool',runId,triggerId:runId,conversationId:c.id,
      state:'completed',startedAt:100,name:'direct_read',...extra}
    h.store.put('chat-call',row.id,row)
    return row.id
  }
  const parent = add(first,{kind:'router',name:'router',state:'running'})
  expect(h.chat.publishPlan(parent,{title:'Inspect',steps:[{id:'draft',title:'Check',state:'running'}]})).toBe(true)
  const task = h.chat.workCenter(owner,{view:'running'}).items.find(row=>row.kind==='task')!.id
  const decision = randomUUID()
  h.store.put('chat-message',decision,{id:decision,conversationId:c.id,runId:first,createdAt:101,role:'assistant',
    status:'complete',decision:{planId:task,replyRunId:next}})
  const missing = add(undefined,{parentId:parent})
  const internal = add(first,{name:'chat_status_update'})
  const feedback = add(hidden,{parentId:parent})
  const foreign = add(first,{conversationId:other.id})
  const neighbor = add(first,{triggerId:randomUUID()})
  const read = (cursor?:string) => h.chat.inspectCalls(c.id,owner,{task,before:cursor}) as CallPage
  const detail = () => h.chat.workDetail(c.id,owner,'task',task)
  expect(detail()).toMatchObject({calls:[],callsTruncated:false,unlinkedCalls:true})
  expect(read().calls).toEqual([])
  // Legacy timeline still shows the activation and history lacking a run, without a link.
  const raw = h.chat.taskDetail(c.id,owner,task)
  expect(raw.calls.map(row=>row.id)).toContain(missing)
  for(const call of [parent,internal,missing,feedback,foreign,neighbor]){
    expect(()=>h.chat.inspectCalls(c.id,owner,{call,task})).toThrow('unavailable')
    expect(()=>h.chat.inspectCalls(c.id,owner,{task,related:call})).toThrow('unavailable')
    expect(()=>read(call)).toThrow('unavailable')
  }
  expect(()=>h.chat.inspectCalls(other.id,owner,{task})).toThrow()
  expect(()=>h.chat.inspectCalls(c.id,'stranger',{task})).toThrow()
  for (const query of [{task,run:first},{task,ids:neighbor},{task:'',call:neighbor},{task,before:parent,call:neighbor}])
    expect(()=>callQuery.parse(query)).toThrow()
  const ids = Array.from({length:205},(_,i)=>add(i%2 ? next : first))
  // Non-tools and internal calls cannot consume a tool slot or hide earlier calls.
  for(let i=0;i<210;i++) add(first,{kind:'router',name:'router',startedAt:200})
  const last = read(), mid = read(last.before), early = read(mid.before)
  expect(early.before).toBeUndefined()
  expect([...early.calls,...mid.calls,...last.calls].map(call=>call.id)).toEqual(ids)
  expect(detail()).toMatchObject({calls:ids.slice(-200).map(id=>({id})),callsTruncated:true})
  expect(h.chat.inspectCalls(c.id,owner,{task,call:ids[1]!})).toMatchObject({call:{runId:next}})
  const chain = (after?: string) =>
    h.chat.inspectCalls(c.id,owner,{task,related:ids[1]!,after}) as CallPage
  expect(chain().calls.map(row=>row.id)).toEqual(ids.slice(0,100))
  expect(chain(chain().after).calls.map(row=>row.id)).toEqual(ids.slice(100,200))
  expect(()=>chain(neighbor)).toThrow('unavailable')
  h.store.put('history-plan','clearing',{id:'clearing',records:[['chat-run',next]]})
  expect(()=>chain()).toThrow('unavailable')
  expect(read().calls.every(call=>call.runId===first)).toBe(true)
  expect(()=>h.chat.inspectCalls(c.id,owner,{task,call:ids[1]!})).toThrow()
  h.store.put('history-plan','clearing',{id:'clearing',records:[['chat-plan',task]]})
  expect(()=>read()).toThrow()
  expect(()=>h.chat.inspectCalls(c.id,owner,{task,call:ids[0]!})).toThrow()
})

it('reconciles interrupted shell jobs against the approved ticket even when the grant already completed', () => {
  const { h, calls } = fixture()
  const c = h.chat.create(owner,undefined,'direct')
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Prepare a report'})
  expect(h.chat.workDetail(c.id,owner,'run',runId)).toMatchObject({state:'queued'})
  h.store.jobState('direct:'+runId,'done')
  const id = 'approved-shell', jobId = 'job', ticketId = 'direct:'+runId
  const grant = {id,jobId,phase:'complete',createdAt:Date.now(),automatic:false,tool:'workspace_shell',
    actor:{conversationId:c.id,runId},args:{},facts:{command:'sensitive command'},notice:'Prepare report',
    receipt:{success:true,contentItems:[{type:'inputText',text:JSON.stringify({id:jobId,state:'running'})}]}}
  h.store.put('chat-permission',id,grant)
  const job = {id:jobId,state:'interrupted',ticketId,output:'private output'}
  h.store.put('work',jobId,job)
  const attention = () => h.chat.workCenter(owner,{view:'attention'}).items
  const result = () => h.chat.workDetail(c.id,owner,'run',runId)
  expect(attention()).toMatchObject([{id:runId,state:'uncertain'}])
  expect(result()).toMatchObject({state:'uncertain',uncertain:true})
  // The foreground model job has finished, while the approved write has not
  // produced a reliable result. This also reproduces on an untruncated turn.
  expect(h.chat.view(c.id,owner)).toMatchObject({hasMore:false,run:{state:'completed'}})
  const views = vi.spyOn(h.chat,'view')
  const column = h.chat.checkpointWorkspaces.outcome(c.id,owner)
  expect(views).toHaveBeenCalledTimes(1)
  views.mockRestore()
  expect(column.turn).toMatchObject({id:runId,state:'uncertain',uncertain:true,question:'Prepare a report'})
  expect(column.turn?.metrics.acceptance).toBeUndefined()
  expect(JSON.stringify(column)).not.toMatch(/sensitive command|private output|approved-shell/)
  const decisions = h.chat.workCenter(owner,{view:'approvals'}).items
  expect(decisions).toMatchObject([{id,state:'approved',execution:'uncertain'}])
  expect(JSON.stringify([attention(),result(),decisions])).not.toMatch(/sensitive command|private output/)
  for (const [work, execution] of [
    ['cancelled','cancelled'], ['failed','failed'], ['running','executing'], ['interrupted','uncertain'],
  ]) {
    h.store.put('work',jobId,{...job,state:work})
    expect(h.chat.workCenter(owner,{view:'approvals'}).items).toMatchObject([{id,state:'approved',execution}])
    expect(h.chat.workDetail(c.id,owner,'decision',id)).toMatchObject({request:{state:'approved',executionState:execution}})
  }
  h.store.put('work',jobId,{...job,ticketId:'other'})
  expect(attention()).toEqual([])
  expect(result()).toMatchObject({uncertain:false})
  expect(h.chat.checkpointWorkspaces.outcome(c.id,owner).turn).toMatchObject({state:'completed',uncertain:false})
  h.store.put('work',jobId,{...job,state:'succeeded'})
  expect(attention()).toEqual([])
  expect(h.store.get('chat-permission',id)).toEqual(grant)
  h.store.put('chat-permission',id,{...grant,jobId:undefined,tool:'superagent_shell',
    receipt:{success:false,contentItems:[{type:'inputText',text:JSON.stringify({state:'interrupted'})}]}})
  expect(attention()).toMatchObject([{id:runId,state:'uncertain'}])
  expect(calls()).toBe(0)
})

it('distinguishes a historical grant from a recorded shell outcome without creating a new hold', () => {
  const {h, calls} = fixture()
  const c = h.chat.create(owner, undefined, 'direct')
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Historical command'})
  h.store.jobState('direct:'+runId,'done')
  const id = 'historical-grant'
  const grant = {id,phase:'complete',approved:true,createdAt:Date.now(),automatic:false,tool:'workspace_shell',
    actor:{conversationId:c.id,runId},args:{},facts:{command:'historical command'}}
  const decisions = () => h.chat.workCenter(owner,{view:'approvals'}).items
  for (const partial of [{},{receipt:{success:true,contentItems:[]}},{jobId:'foreign'}]) {
    h.store.put('work','foreign',{ticketId:'another',state:'completed',exitCode:0})
    h.store.put('chat-permission',id,{...grant,...partial})
    expect(decisions()).toMatchObject([{id,state:'approved',execution:'unrecorded'}])
    expect(h.chat.workDetail(c.id,owner,'decision',id)).toMatchObject({
      request:{state:'approved',executionState:'complete',executionRecorded:false}})
    expect(h.chat.workCenter(owner,{view:'attention'}).items).toEqual([])
  }
  h.store.put('chat-permission',id,{...grant,receipt:{success:true,contentItems:[
    {type:'inputText',text:JSON.stringify({state:'completed',exitCode:0})}]}})
  const detail = h.chat.workDetail(c.id,owner,'decision',id)
  expect(detail).toMatchObject({request:{executionState:'complete'}})
  expect(detail).not.toHaveProperty('request.executionRecorded',false)
  expect(decisions()[0]?.execution).toBeUndefined()
  expect(calls()).toBe(0)
})

it('pins each comparison to the visible turn and keeps approval, mixed tools and final checks separate', () => {
  const { h, calls } = fixture()
  const { id } = h.chat.create(owner,undefined,'direct')
  const read = () => h.chat.checkpointWorkspaces.outcome(id,owner).turn
  expect(read()).toBeNull()
  const {runId} = h.chat.send(id,owner,{clientMessageId:randomUUID(),text:'Verify changes'})
  const run = h.store.get<object>('chat-run',runId)!
  const add = (name:string,status:string,extra:object={}) => {
    const key=randomUUID()
    h.store.put('chat-call',key,{id:key,conversationId:id,runId,kind:'tool',name,state:status,startedAt:100,endedAt:200,...extra})
  }
  const items = ['completed','failed','skipped'].map(status=>({target:'private-target',status,queuedAt:100,startedAt:101,endedAt:200}))
  add('opencode/webfetch_batch','completed',{webBatch:{callId:'provider-reference',items}})
  add('direct_read','failed')
  add('direct_read','interrupted')
  add('direct_read','completed',{runId:'other-run'})
  h.store.jobState('direct:'+runId,'done')
  const outcome = read()
  expect(outcome).toMatchObject({id:runId,state:'completed',metrics:{tools:{count:3,failed:1,mixed:1,unknown:1}}})
  expect(outcome?.metrics.acceptance).toBeUndefined()
  expect(JSON.stringify(outcome)).not.toMatch(/provider-reference|private-target|other-run/)
  for (const state of ['held','rebuilding']) {
    h.store.put('chat-run',runId,{...run,recovery:{state}})
    expect(read()?.state).toBe(state)
  }
  h.store.put('chat-run',runId,run)
  h.store.put('chat-run','aside',{...run,id:'aside',triggerId:'aside',interjection:{parentId:runId,state:'answered'}})
  h.store.put('chat-message','aside-message',{id:'aside-message',conversationId:id,runId:'aside',sequence:9,
    role:'assistant',status:'complete',text:'Unrelated aside',createdAt:Date.now()})
  expect(read()).toMatchObject({id:runId,question:'Verify changes',metrics:{tools:{count:3}}})
  expect(read()?.answer).toBeUndefined()
  h.store.put('history-plan','clearing',{id:'clearing',records:[['chat-run',runId]]})
  expect(read).toThrow()
  expect(calls()).toBe(0)
})

it('skips interrupted and private drafts in current and inherited conversation previews', async () => {
  const {h} = fixture(), c = h.chat.create(owner)
  const {runId} = h.chat.send(c.id,owner,{clientMessageId:randomUUID(),text:'Question'})
  const append = (sequence:number,text:string,extra:object={})=> {
    const id = 'message-'+sequence
    h.store.put('chat-message',id,{id,conversationId:c.id,runId,role:'assistant',status:'complete',text,
      createdAt:Date.now()+sequence,sequence,...extra})
  }
  const preview = () => h.chat.workspacePreview(c.id,owner)
  append(2,'Streaming draft',{status:'streaming'})
  expect(preview()).toBe('Question')
  append(2,'Completed answer')
  expect(preview()).toBe('Completed answer')
  append(3,'Worker draft',{recipient:{id:'router'}})
  append(4,'Error message',{status:'failed'})
  append(5,'Partial draft',{status:'interrupted'})
  expect(preview()).toBe('Completed answer')
  expect(h.chat.workspaceConversations(owner)[0]?.preview).toBe('Completed answer')
  const child = await h.chat.forkCheckpoint(c.id,owner,'m:message-5',randomUUID())
  expect(h.chat.workspacePreview(child.id,owner)).toBe('Completed answer')
  expect(h.store.get('chat-message','message-5')).toMatchObject({status:'interrupted',text:'Partial draft'})
})

it('preserves consent for a cancelled pre-dispatch operation without creating a receipt lookup or retry', () => {
  const {h, calls} = fixture()
  const c = h.chat.create(owner, undefined, 'direct')
  const beforeSend = { id:randomUUID(), actor:{conversationId:c.id,runId:'source',workerId:'router'},
    createdAt:10, decidedAt:12, phase:'cancelled', automatic:false, approved:true, remoteDispatch:'reserved',
    tool:'roppo_remote', facts:{peer:'Studio', target:'Notes'}, args:{text:'Do not send this'},
    receipt:{permission:'cancelled', success:false, contentItems:[]} }
  const closed = [
    { ...beforeSend, id:randomUUID(), approved:false },
    { ...beforeSend, id:randomUUID(), remoteDispatch:undefined },
    { ...beforeSend, id:randomUUID(), tool:'workspace_shell' },
  ]
  for (const action of [beforeSend, ...closed]) h.store.put('chat-permission',action.id,action)
  expect(h.chat.workCenter(owner,{view:'approvals',result:'approved'}).items).toMatchObject([
    {id:beforeSend.id, state:'approved', execution:'not_sent'},
  ])
  expect(h.chat.workCenter(owner,{view:'approvals',result:'closed'}).items.map(row=>row.id).sort())
    .toEqual(closed.map(row=>row.id).sort())
  const detail = h.chat.workDetail(c.id,owner,'decision',beforeSend.id)
  expect(detail).toMatchObject({request:{state:'approved',executionState:'not_sent'}})
  expect(detail).not.toHaveProperty('peer')
  expect(JSON.stringify(detail)).not.toContain('Do not send this')
  expect(()=>h.chat.workDetail(c.id,owner,'request',beforeSend.id)).toThrow()
  expect(h.store.get('chat-permission',beforeSend.id)).toEqual(beforeSend)
  expect(calls()).toBe(0)
})
