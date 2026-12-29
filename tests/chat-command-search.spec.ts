import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { StoredCall } from '../src/chat-calls.ts'
import type { CallRecord } from '../src/chat-insight-contract.ts'
import { permissionActionId } from '../src/chat-permissions.ts'
import { configSchema } from '../src/config.ts'
import { preparePersonalSetup } from '../src/personal-setup.ts'
import { Runtime } from '../src/runtime.ts'
import type { WorkItem } from '../src/work.ts'
import type { WorkSearchView } from '../web/shared/work-search.ts'

const cleanup: (()=>Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0)) await close()
})

function fixture() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(),'command-search-')))
  const config = configSchema.parse({stateDir:join(cwd,'state'),port:0,work:{sandboxDriver:'disabled',network:false,autoRecover:false},
    execution:{router:{mode:'assessment'},workers:[]},
    sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  const run = vi.fn(async () => { throw Error('Unexpected model call') })
  const host = new Runtime(config,{model:{run}})
  const {chat,store,work} = host
  const owner = 'test-owner'
  cleanup.push(async () => {
    for (const job of work.list()) if (job.state === 'running' || job.state === 'starting')
      store.put('work',job.id,{...job,state:'interrupted'})
    await host.close()
    rmSync(cwd,{recursive:true,force:true})
    expect(run).not.toHaveBeenCalled()
  })
  const create = (as = owner) => chat.create(as,undefined,'direct').id
  const send = (id:string, as = owner) => {
    const {runId} = chat.send(id,as,{text:'synthetic input',clientMessageId:randomUUID()})
    store.jobState('direct:'+runId,'done')
    return runId
  }
  const id = create(), runId = send(id)
  const add = (conversationId=id, turn=runId, as=owner) => {
    const callId = randomUUID(), jobId = randomUUID(), shellCallKey = randomUUID()
    const actor = chat.permissionActor(turn)!
    const args = {command:'private-args-'+jobId}, tool = 'workspace_shell'
    const action = permissionActionId(actor,tool,args,{})
    const grant = {id:action,actor,tool,jobId,args,facts:{},phase:'complete',approved:true,createdAt:100}
    const job:WorkItem = {id:jobId,ticketId:'direct:'+turn,assignmentId:turn,cwd:chat.workbenchRoot(conversationId,as),
      kind:'shell',shellTool:tool,sandbox:'workspace-write',depth:0,notify:'held',backgroundSession:conversationId,
      createdAt:120,startedAt:130,endedAt:210,state:'failed',exitCode:7,command:'private-command',error:'private-error'}
    const call:StoredCall = {id:callId,conversationId,runId:turn,triggerId:turn,name:tool,kind:'tool',startedAt:100,endedAt:150,
      state:'completed',shellCallKey,trace:{kind:'command',label:'npm test'},receipt:{kind:'shell',jobId}}
    const request = [job.ticketId,turn,'root',action].join(':')
    store.put('chat-permission',action,grant)
    store.put('work',jobId,job)
    store.put('work-request',request,jobId)
    store.put('chat-call',callId,call)
    store.put('chat-shell-call',shellCallKey,{id:action,conversationId,runId:turn})
    return {job,call,grant,request,jobId,callId,action,shellCallKey}
  }
  const search = (q = '',view:WorkSearchView = 'all',before?:string) => chat.workSearch(owner,{view,q,before})
  const changes = () => store.db.prepare('SELECT total_changes() AS count').get()!.count
  const inspect = (callId:string) => chat.inspectCalls(id,owner,{call:callId}) as CallRecord
  return {host,store,chat,work,owner,id,runId,create,send,add,search,changes,inspect}
}

it('finds a failed job under its original returned call and rechecks each query without reading output', () => {
  const f = fixture(), {callId,jobId,job} = f.add()
  const logs = vi.spyOn(f.work,'view'), count = f.changes()
  const command = {state:'failed',background:true,exitCode:7}
  expect(f.inspect(callId)).toMatchObject({call:{state:'completed'},command})
  for (const q of ['workspace_shell','失败','后台命令 退出码 7','npm test 退出码7','background failed','exit code 7','exitCode 7']) {
    const result = f.search(q,'issues')
    expect(result.items).toMatchObject([{kind:'call',callId,runId:f.runId,outcome:'completed',command}])
    expect(JSON.stringify(result)).not.toMatch(/private-/)
    expect(JSON.stringify(result)).not.toContain(jobId)
  }
  expect(f.search('workspace_shell','calls').items).toMatchObject([{callId,command}])
  expect(f.search('调用已返回').items).toMatchObject([{callId,command}])
  for (const q of ['成功','completed','private-args','private-command','private-error',jobId]) expect(f.search(q).items).toEqual([])
  expect(f.changes()).toBe(count)
  for (const state of ['running','starting','completed','interrupted','cancelled'] as const) {
    f.store.put('work',jobId,{...job,state,exitCode:0})
    expect(f.search('workspace_shell','issues').items).toHaveLength(['interrupted','cancelled'].includes(state) ? 1 : 0)
    const [hit] = f.search('workspace_shell '+state).items
    expect(hit).toMatchObject({callId,command:{state,background:true}})
    if (state !== 'completed') expect(hit).not.toHaveProperty('command.exitCode')
  }
  f.store.put('work',jobId,{...job,state:'completed',exitCode:7})
  expect(f.search('失败','issues').items).toMatchObject([{callId,command}])
  f.store.jobState('direct:'+f.runId,'failed')
  expect(f.search('','issues').items).toMatchObject([{kind:'call',callId,command}])
  const other = f.add()
  f.store.put('work',other.jobId,{...other.job,exitCode:17})
  for (const q of ['exit code 7','退出码7','exitCode7']) expect(f.search(q).items).toMatchObject([{callId,command}])
  expect(logs).not.toHaveBeenCalled()
})

it('keeps grants, repeated receipts, runs and conversations isolated and drops deleted or revoked metadata', () => {
  const f = fixture(), {call,jobId,job,action,grant,shellCallKey,request} = f.add()
  const other = f.create(), foreign = f.create('other')
  f.add(foreign,f.send(foreign,'other'),'other')
  const replay = randomUUID()
  f.store.put('chat-call',replay,{...call,id:replay})
  for (const diff of [{conversationId:other,runId:f.send(other)},{runId:f.send(f.id)},
    {ticketId:'wrong'},{sourceId:'another'},{agentId:'child'},{shellCallKey:randomUUID()}]) {
    const id = randomUUID()
    f.store.put('chat-call',id,{...call,...diff,id})
  }
  const issues = () => f.search('workspace_shell','issues').items
  expect(issues()).toHaveLength(2)
  expect(issues()).toEqual(expect.arrayContaining([call.id,replay].map(callId => expect.objectContaining({callId}))))
  expect(f.chat.workSearch(f.owner,{view:'issues',conversation:other}).items).toEqual([])
  expect(() => f.chat.workSearch(f.owner,{view:'issues',conversation:foreign})).toThrow()
  // Older records may omit both the job discriminator and invocation key.
  f.store.put('work',jobId,{...job,shellTool:undefined})
  f.store.put('chat-call',replay,{...call,id:replay,shellCallKey:undefined})
  expect(issues()).toHaveLength(2)
  for (const diff of [{shellTool:'direct_edit'},{backgroundSession:other},{cwd:'elsewhere'},{assignmentId:'other'}]) {
    f.store.put('work',jobId,{...job,...diff})
    expect(issues()).toEqual([])
  }
  f.store.put('work',jobId,job)
  f.store.put('work-request',request,randomUUID())
  expect(issues()).toEqual([])
  f.store.put('work-request',request,jobId)
  f.store.put('chat-permission',action,{...grant,phase:'denied'})
  expect(issues()).toEqual([])
  f.store.put('chat-permission',action,grant)
  f.store.put('history-plan','hide',{id:'hide',records:[['chat-shell-call',shellCallKey]]})
  expect(issues()).toMatchObject([{callId:replay}])
  for (const row of [['work',jobId],['chat-permission',action],['chat-run',f.runId],['chat-conversation',f.id]]) {
    f.store.put('history-plan','hide',{id:'hide',records:[row]})
    expect(issues()).toEqual([])
  }
  f.store.put('history-plan','hide',{id:'hide',records:[]})
  expect(issues()).toHaveLength(2)
  const source = f.host.config.sources[0]!, saved = source.allowedActors
  source.allowedActors = ['not-the-current-actor']
  expect(issues()).toEqual([])
  expect(f.inspect(call.id).command).toBeUndefined()
  source.allowedActors = saved
  expect(issues()).toHaveLength(2)
  f.store.put('router-cancelled',f.runId,{at:Date.now()})
  expect(issues()).toEqual([])
  for (const hit of f.search('workspace_shell').items) expect(hit).not.toHaveProperty('command')
})

it('checks a conversation once and each relevant run once per page, even at tied timestamps', () => {
  const f = fixture()
  const turns = [f.runId, f.send(f.id), f.send(f.id)]
  const ids = Array.from({length:46},(_,i)=>f.add(f.id,turns[i%3]!).callId).sort().reverse()
  const root = vi.spyOn(f.chat,'workbenchRoot'), commands = vi.spyOn(f.work,'shellCommands')
  const first = f.search('failed','issues')
  expect(first.items).toHaveLength(20)
  expect(root).toHaveBeenCalledTimes(1)
  expect(commands.mock.calls.length).toBeLessThanOrEqual(3)
  const second = f.search('failed','issues',first.next)
  const third = f.search('failed','issues',second.next)
  const rows = [...first.items,...second.items,...third.items]
  expect(rows.map(item=>'callId' in item && item.callId)).toEqual(ids)
  expect(third.next).toBeUndefined()
  expect(root).toHaveBeenCalledTimes(3)
  root.mockClear()
  expect(f.search('no-such-document.md').items).toEqual([])
  expect(f.search('exit code 17').items).toEqual([])
  expect(f.search('','files').items).toEqual([])
  expect(root).not.toHaveBeenCalled()
  f.store.put('router-cancelled',f.runId,{at:Date.now()})
  const after = f.search('failed','issues',first.next)
  expect(after.items.length).toBeGreaterThan(0)
  expect(after.items.every(hit => hit.runId !== f.runId)).toBe(true)
})

it('rechecks retained Team tickets and continuation boundaries, including legacy shell discriminators', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'command-search-team-')))
  const config = preparePersonalSetup(dir).config
  config.execution.workers = [{id:'builder',backend:'codex'}]
  const run = vi.fn(async () => { throw Error('Unexpected model call') })
  const host = new Runtime(config,{model:{run}})
  const {chat,store} = host
  cleanup.push(async () => {
    await host.close()
    rmSync(dir,{recursive:true,force:true})
    expect(run).not.toHaveBeenCalled()
  })
  const owner = 'local-operator', {id} = chat.create(owner,undefined,'team')
  const {runId} = chat.send(id,owner,{text:'Check the project',clientMessageId:randomUUID()})
  const trigger = store.triggers.get(runId)!, discussion = 'local:chat:'+id
  const scoped = host.scopes.context(trigger,discussion)
  await host.manager.call({action:'assign',id:'builder',text:'Inspect the project',revision:0,requestId:'assign'},
    {trigger,discussion,scoped,manifest:scoped && host.memory.build(scoped,{},'codex').manifest})
  const {ticketId} = store.list<{ticketId:string;parentTrigger:string}>('worker-assignment').find(a=>a.parentTrigger===runId)!
  const jobId = randomUUID(), callId = randomUUID(), assignmentId = randomUUID()
  const job:WorkItem = {id:jobId,assignmentId,ticketId,cwd:config.sources[0]!.cwd,depth:0,sandbox:'workspace-write',
    notify:'held',kind:'shell',state:'failed',createdAt:1000,exitCode:5,command:'private-team-command'}
  store.put('work',jobId,job)
  store.put('work-request',[ticketId,assignmentId,'root',randomUUID()].join(':'),jobId)
  const call: StoredCall = {id:callId,conversationId:id,runId,triggerId:runId,ticketId,workerId:'builder',name:'workspace_shell',
    kind:'tool',state:'completed',startedAt:980,endedAt:1010,receipt:{kind:'shell',jobId}}
  store.put('chat-call',callId,call)
  const hits = () => chat.workSearch(owner,{view:'issues',q:'exit code 5'}).items
  const detail = () => (chat.inspectCalls(id,owner,{call:callId}) as CallRecord).command
  const current = {state:'failed',exitCode:5}
  expect(detail()).toMatchObject(current)
  expect(hits()).toMatchObject([{callId,command:current}])
  store.put('chat-call',callId,{...call,ticketId:randomUUID()})
  expect(hits()).toEqual([])
  store.put('chat-call',callId,call)
  const continuation = {ticketId,triggerId:runId,discussion,at:1000}
  store.put('task-continuation',ticketId,continuation)
  expect(hits()).toEqual([])
  expect(detail()).toBeUndefined()
  store.put('task-continuation',ticketId,{...continuation,at:999,discussion:'local:chat:'+randomUUID()})
  expect(hits()).toEqual([])
  store.put('task-continuation',ticketId,{...continuation,at:999})
  expect(hits()).toHaveLength(1)
  for (const kind of ['worker-assignment','ticket']) {
    store.put('history-plan','clearing',{id:'clearing',records:[[kind,ticketId]]})
    expect(hits()).toEqual([])
    expect(detail()).toBeUndefined()
  }
})
