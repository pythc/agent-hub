import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import type { ChatConversation, ChatRun } from '../src/chat.ts'
import type { ComparisonPage } from '../web/shared/run-comparison.ts'
import { decisionTime } from '../src/run-comparison.ts'

const owner = 'local-operator'
const clean: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const finish of clean.splice(0)) await finish() })
function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'run-comparison-')))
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

function send(h: Runtime, text = 'Compute the same summary', as = owner, conversationId?: string) {
  const id = conversationId ?? h.chat.create(as, undefined, 'direct').id
  const {runId} = h.chat.send(id, as, {clientMessageId: randomUUID(), text})
  return h.store.get<ChatRun>('chat-run',runId)!
}

it('exposes only live owner samples, independent of pagination and without replaying pending work', async () => {
  const {h, calls, start} = fixture()
  const server = await start()
  const url = server.url + '/api/chat/run-comparisons'
  const headers = {authorization:'Bearer ' + readFileSync(server.tokenPath,'utf8').trim()}
  const get = (query = '') => fetch(url + query, {headers})
  const run = send(h)
  const hidden = send(h, 'hidden', 'guest')
  const changed: ChatRun[] = []
  for (const change of [{archived:true}, {deletedAt:1}, {roppoDelivery:{}}]) {
    const other = send(h, 'hidden')
    changed.push(other)
    const c = h.store.get<ChatConversation>('chat-conversation',other.conversationId)!
    h.store.put('chat-conversation',c.id,{...c,...change})
  }
  for (const sample of [run,hidden,...changed]) h.store.jobState('direct:'+sample.id,'uncertain')
  expect((await fetch(url)).status).toBe(401)
  const response = await get()
  expect(response.headers.get('cache-control')).toContain('no-store')
  const page = await response.json() as ComparisonPage
  expect(page.rows).toMatchObject([{runId:run.id, state:'unknown', elapsedMs:null, models:[], retries:null}])
  expect(JSON.stringify(page)).not.toContain('hidden')
  for (const other of [hidden,...changed]) expect((await get('?conversation=' + other.conversationId)).status).toBe(404)
  for (const q of ['?since=-2', '?before=xxx', '?unrecognized=something']) expect((await get(q)).status).toBe(400)
  expect(h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+run.id)?.state).toBe('uncertain')
  expect(calls()).toBe(0)
})

it('matches unabridged plain text and recorded first-turn settings only', () => {
  const {h} = fixture()
  const question = 'x'.repeat(210)
  const first = send(h, question)
  const same = send(h, question)
  const follow = send(h, question, owner, same.conversationId)
  const long = send(h, question + 'extra')
  const old = send(h, question)
  h.store.put('chat-run',old.id,{...old,intake:undefined})
  const quoted = send(h, question)
  const id = 'user:' + quoted.id
  h.store.put('chat-message',id,{...h.store.get<object>('chat-message',id),quote:{messageId:'quoted'}})
  const different = send(h, question)
  h.store.put('chat-run',different.id,{...different,intake:{...different.intake,settings:'a different budget'}})
  const page = h.chat.comparisons(owner,{})
  const row = (run: ChatRun) => page.rows.find(r => r.runId === run.id)!
  expect(row(first)).toMatchObject({origin:'initial',mode:'direct',budgetMs:h.config.turnTimeoutMs,
    version:expect.any(String),conditions:expect.any(String),question:expect.any(String)})
  expect(row(same).conditions).toBe(row(first).conditions)
  expect(row(follow).origin).toBe('continuation')
  expect(row(follow).conditions).toBeUndefined()
  expect(row(different).question).toBe(row(first).question)
  expect(row(different).conditions).not.toBe(row(first).conditions)
  expect(row(long).title).toBe(row(first).title)
  expect(row(long).question).not.toBe(row(first).question)
  expect(row(quoted).question).toBeUndefined()
  expect(row(old).version).toBeUndefined()
  expect(row(old).conditions).toBeUndefined()
  expect(JSON.stringify(page)).not.toMatch(/a different budget|extra|intake|triggerId|settings/)
})

it('pages equal timestamps by exact turn and reapplies cleanup fences to messages and jobs', () => {
  const {h} = fixture()
  const first = send(h)
  const seed = h.store.get<object>('chat-message','user:' + first.id)!
  for (let i=0;i<70;i++) {
    const id = randomUUID()
    h.store.put('chat-run', id, {...first, id, triggerId:id})
    h.store.put('chat-message','user:' + id,{...seed,id:'user:' + id,runId:id})
  }
  const a = h.chat.comparisons(owner,{since:first.createdAt})
  expect(a.next).toBeTruthy()
  expect(() => h.chat.comparisons(owner,{before:a.next})).toThrow(/refresh/i)
  const b = h.chat.comparisons(owner,{since:first.createdAt,before:a.next})
  const c = h.chat.comparisons(owner,{since:first.createdAt,before:b.next})
  expect(c.next).toBeUndefined()
  const ids = [...a.rows,...b.rows,...c.rows].map(r => r.runId)
  expect(ids).toHaveLength(71)
  expect([...new Set(ids)].sort().reverse()).toEqual(ids)
  vi.spyOn(h.memory.cleanup,'blocked').mockImplementation((kind,id) =>
    kind === 'chat-run' && id === ids[0] || kind === 'chat-message' && id === 'user:' + ids[1])
  expect(h.chat.comparisons(owner,{}).rows[0]!.runId).toBe(ids[2])
  expect(h.chat.comparisons(owner,{since:first.createdAt+1}).rows).toHaveLength(0)
})

it('unions only known windows, including zero, and rejects incomplete measurements', () => {
  expect(decisionTime([{start:9,end:9}])).toBe(0)
  expect(decisionTime([{start:9,end:90},{start:0,end:10},{start:101,end:105}])).toBe(94)
  expect(decisionTime([{start:4}])).toBeNull()
  expect(decisionTime([{start:4,end:3}])).toBeNull()
})

it('preserves rejected and unconfirmed outcomes and leaves later work untouched', () => {
  const {h} = fixture()
  const {id:runId,conversationId} = send(h)
  const actor = {runId,conversationId}
  h.store.jobState('direct:'+runId,'done')
  h.store.put('chat-permission','p',{id:'p',actor,phase:'denied',createdAt:100,decidedAt:210,args:{value:'private'}})
  h.store.put('chat-permission','q',{id:'q',actor,phase:'complete',automatic:true,createdAt:70})
  h.store.put('approval','n',{id:'n',chat:actor,status:'resolved',createdAt:200,decidedAt:230})
  h.store.put('approval','x',{id:'x',chat:{...actor,conversationId:'other'},status:'pending',createdAt:200})
  for (const state of ['approved','denied','pending','superseded']) {
    h.store.put('chat-message',state,{id:state,...actor,fileReview:{state,notice:'private'}})
  }
  h.chat.officePreviewVersion(runId, 'internal.docx', Buffer.from('private'))
  for (const id of ['visible','hidden']) {
    h.store.put('chat-delivery',id,{id,...actor,mime:'text/plain',size:7,published:id==='visible',excerpt:'private'})
  }
  for (const id of ['first','repeat']) h.store.put('chat-message',id,{
    id,...actor,role:'assistant',status:'complete',deliveries:[{id:'visible'}, {id:'hidden'}],
  })
  const row = () => h.chat.comparisons(owner,{}).rows[0]
  expect(row()).toMatchObject({approvals:2,waitingMs:130,state:'waiting',deliveries:1,reviews:{approved:1,denied:1,pending:1}})
  expect(JSON.stringify(row())).not.toContain('private')
  h.store.put('approval','old',{id:'old',chat:actor,status:'resolved',createdAt:200})
  expect(row()!.waitingMs).toBeNull()
  h.store.put('chat-permission','q',{id:'q',actor,phase:'uncertain',automatic:true,createdAt:70})
  expect(row()).toMatchObject({approvals:3,state:'unknown'})
  vi.spyOn(h.memory.cleanup,'blocked').mockImplementation((kind,id) =>
    kind==='chat-message' && ['first','repeat'].includes(id))
  expect(row()!.deliveries).toBe(0)
})

it('measures the model envelope, failed calls, retries and partial receipts independently', () => {
  const {h} = fixture()
  const {id:runId,conversationId} = send(h)
  const data = {runId,conversationId,startedAt:100,endedAt:400,state:'completed'}
  h.store.jobState('direct:'+runId,'failed')
  const model = randomUUID()
  h.store.put('chat-call',model,{...data,name:'direct',kind:'direct',id:model,model:'test-model'})
  h.usage.begin(model,'direct',{})
  for (const attempt of [0,1]) {
    h.usage.attempt(model,attempt,attempt ? 'completed':'failed')
    h.usage.record(model,attempt,{id:'step',inputTokens:10,cachedInputTokens:5,outputTokens:3})
  }
  h.usage.finish(model,'completed')
  for (const state of ['completed','failed']) {
    h.store.put('chat-call',state,{...data,id:state,kind:'tool',name:'direct_read',state,endedAt:180,output:'private'})
  }
  const row = () => h.chat.comparisons(owner,{}).rows[0]
  expect(row()).toMatchObject({state:'failed',elapsedMs:300,retries:1,models:['test-model'],
    tokens:{inputTokens:20,cachedInputTokens:10,totalTokens:26,outputTokens:6,partial:false},
    tools:[{name:'direct_read',count:2,failed:1,activeMs:80,measured:2}],failedTools:1,toolCount:2})
  expect(JSON.stringify(row())).not.toContain('private')
  vi.spyOn(h.memory.cleanup,'blocked').mockImplementation(kind => kind === 'model-usage')
  expect(row()).toMatchObject({tokens:{totalTokens:null,partial:true},retries:null})
})

it('shows interrupted approved shells as unconfirmed even when the originating request ended', () => {
  const { h, calls } = fixture()
  const { id:runId, conversationId } = send(h)
  const row = () => h.chat.comparisons(owner, {}).rows[0]
  h.store.jobState('direct:' + runId, 'done')
  expect(row()!.state).toBe('complete')
  const grant = { id:'grant', actor:{runId,conversationId}, createdAt:100, decidedAt:110, phase:'complete',
    jobId:'shell', args:{}, facts:{}, tool:'workspace_shell', receipt:{success:true,contentItems:[]} }
  h.store.put('chat-permission', 'grant', grant)
  const job = {id:'shell', ticketId:'direct:'+runId, state:'interrupted', output:'private output'}
  h.store.put('work', 'shell', job)
  expect(row()).toMatchObject({state:'unknown', approvals:1, waitingMs:10})
  expect(JSON.stringify(row())).not.toContain(job.output)
  h.store.put('work', 'shell', {...job, ticketId:'other'})
  expect(row()!.state).toBe('complete')
  h.store.put('chat-permission', 'grant', {...grant, jobId:undefined, tool:'superagent_shell',
    receipt:{success:false,contentItems:[{type:'inputText',text:JSON.stringify({state:'interrupted'})}]}})
  expect(row()!.state).toBe('unknown')
  expect(calls()).toBe(0)
})

it('reports mixed native batches once and keeps denied, cancelled, unknown and failed calls apart', () => {
  const { h } = fixture()
  const { id:runId, conversationId } = send(h)
  h.store.jobState('direct:'+runId,'done')
  const call = { runId, conversationId, kind:'tool', startedAt:100, endedAt:200 }
  const items = ['completed','failed','skipped'].map(status => ({
    target:'abcdeffedcba9876',status,queuedAt:100,startedAt:101,endedAt:200,
  }))
  h.store.put('chat-call','batch',{ ...call, id:'batch', state:'completed', name:'opencode/webfetch_batch',
    webBatch:{callId:'private-reference',items} })
  for (const permission of ['uncertain','denied','cancelled',undefined]) {
    const id = permission ?? 'failed'
    h.store.put('chat-call',id,{ ...call, id, state:'failed', name:'direct_read', permission })
  }
  const row = h.chat.comparisons(owner,{}).rows[0]!
  expect(row).toMatchObject({state:'complete', toolCount:5, failedTools:1, unknownTools:1, mixedTools:1,
    deniedTools:1, cancelledTools:1})
  expect(row.tools).toContainEqual(expect.objectContaining({name:'opencode/webfetch_batch',count:1,mixed:1,failed:0}))
  expect(row.tools).toContainEqual(expect.objectContaining({name:'direct_read',count:4,unknown:1,cancelled:1,denied:1,failed:1}))
  expect(row.acceptance).toBeUndefined()
  expect(JSON.stringify(row)).not.toMatch(/private-reference|abcdeffedcba9876/)
})
