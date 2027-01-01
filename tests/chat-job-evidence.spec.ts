import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { StoredCall } from '../src/chat-calls.ts'
import type { CallRecord } from '../src/chat-insight-contract.ts'
import { configSchema } from '../src/config.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import type { WorkItem } from '../src/work.ts'
import type { WorkResult } from '../web/shared/task-center.ts'

const fixtures: {root:string; host:Runtime}[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const {root,host} of fixtures.splice(0)) {
    await host.close()
    rmSync(root,{recursive:true,force:true})
  }
})

function fixture(perform?: (request: ModelRequest) => Promise<void>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'roppo-job-evidence-')))
  const cwd = join(root,'project')
  mkdirSync(cwd)
  const config = configSchema.parse({stateDir:join(root,'state'),port:0,
    execution:{router:{mode:'assessment'},workers:[]},work:{sandboxDriver:'disabled',network:true},
    sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}]})
  const host = new Runtime(config,{model:{async run(request) {
    const threadId = request.threadId ?? randomUUID()
    request.onThread?.(threadId)
    await perform?.(request)
    return {threadId,turnId:randomUUID(),text:'The command was launched.'}
  }}})
  fixtures.push({root,host})
  const {chat,store} = host
  const owner = 'owner'
  chat.setApprovalMode(owner,'full')
  const create = () => chat.create(owner,{cwd,sourceId:'local'},'direct').id
  const id = create(), other = create()
  const {runId} = chat.send(id,owner,{text:'Inspect the task',clientMessageId:randomUUID()})
  const add = (data: Partial<StoredCall>) => {
    const call: StoredCall = {id:randomUUID(),conversationId:id,runId,triggerId:runId,kind:'tool',
      name:'web_read',state:'completed',startedAt:200,endedAt:300,...data}
    store.put('chat-call',call.id,call)
    return call.id
  }
  const inspect = (call:string) => chat.inspectCalls(id,owner,{call}) as CallRecord
  const summary = () => chat.workDetail(id,owner,'run',runId) as WorkResult
  return {host,chat,store,owner,id,other,runId,root,add,inspect,summary}
}

it.skipIf(process.platform === 'win32')('follows a real detached shell past its reply, without reading logs or replaying the command',async () => {
  let jobId = '', launches = 0
  const command = 'while [ ! -f release ]; do sleep .03; done; echo private-output; exit 7'
  const f = fixture(async request => {
    launches++
    const result = await request.onTool!('workspace_shell',{command,background:true},randomUUID())
    if (!result.success) throw Error(result.contentItems[0]?.text)
    jobId = JSON.parse(result.contentItems[0]!.text!).id
  })
  const job = () => f.store.get<WorkItem>('work',jobId)!
  const cycle = async () => {
    await f.host.tick()
    return f.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+f.runId)?.state
  }
  let callId = ''
  try {
    await expect.poll(cycle,{timeout:10000,interval:15}).toBe('done')
    expect(job().state).toBe('running')
    const call = f.chat.view(f.id,f.owner).calls.find(c => c.receipt?.kind === 'shell' && c.receipt.jobId === jobId)!
    callId = call.id
    const logs = vi.spyOn(f.host.work,'view')
    expect(f.inspect(callId)).toMatchObject({call:{state:'completed'},command:{callId,state:'running',background:true}})
    expect(f.summary()).toMatchObject({state:'completed',background:1,commands:[{callId,state:'running'}]})
    const rows = f.chat.workCenter(f.owner,{view:'running'}).items
    expect(rows.find(row => row.id === f.runId)).toMatchObject({state:'done',execution:'command_running'})
    expect(JSON.stringify(rows)).not.toMatch(/private-output/)
    expect(f.chat.workCenter(f.owner,{view:'history'}).items.some(row => row.id === f.runId)).toBe(true)
    expect(logs).not.toHaveBeenCalled()
    logs.mockRestore()
    expect(JSON.stringify(f.chat.inspectCalls(f.id,f.owner,{run:f.runId}))).not.toContain(command)
  } finally {
    if (job()) {
      expect(realpathSync(job().cwd).startsWith(f.root + '/')).toBe(true)
      writeFileSync(join(job().cwd,'release'),'ok')
    }
  }
  await expect.poll(async () => { await cycle(); return job().state },{timeout:10000,interval:15}).toBe('failed')
  const failed = {callId,state:'failed',exitCode:7,background:true,endedAt:expect.any(Number)}
  expect(f.inspect(callId)).toMatchObject({call:{state:'completed'},command:failed})
  const displayed = () => (f.chat.inspectCalls(f.id,f.owner,{call:callId,toolCommands:'1'}) as CallRecord).call.shellCommand
  expect(displayed()).toBe(command)
  expect(f.summary()).toMatchObject({state:'completed',commands:[failed]})
  expect(f.summary().background).toBeFalsy()
  expect(f.chat.workCenter(f.owner,{view:'running'}).items.some(row => row.id === f.runId)).toBe(false)
  expect(JSON.stringify([f.inspect(callId),f.summary()])).not.toMatch(/private-output/)
  expect(f.chat.workbenchJobs(f.id,f.owner,{jobId,offset:0,page:0}).selected?.output).toContain('private-output')
  const read = () => f.chat.commandOutput(f.id,f.owner,{jobId,callId,offset:0})
  expect(read()).toEqual({selected:{id:jobId,output:'private-output\n',offset:0,nextOffset:null}})
  expect(() => f.chat.commandOutput(f.id,f.owner,{jobId,callId:randomUUID(),offset:0})).toThrow()
  expect(() => f.chat.commandOutput(f.other,f.owner,{jobId,callId,offset:0})).toThrow()
  expect(() => f.chat.commandOutput(f.id,'other',{jobId,callId,offset:0})).toThrow()
  expect(launches).toBe(1)
  expect(() => f.chat.inspectCalls(f.other,f.owner,{call:callId})).toThrow()
  expect(() => f.chat.inspectCalls(f.id,'stranger',{call:callId})).toThrow()
  f.store.put('router-cancelled',f.runId,{at:Date.now()})
  expect(displayed()).toBeUndefined()
  expect(read).toThrow()
  expect(f.inspect(callId).command).toBeUndefined()
  expect(f.summary().commands).toBeUndefined()
},25000)

it.skipIf(process.platform === 'win32')('counts a parked command and a detached command once each in one turn', async () => {
  const jobs: string[] = []
  const f = fixture(async request => {
    if (jobs.length) return
    for (const wakeOnCompletion of [true,false]) {
      const command = 'while [ ! -f release ]; do sleep .05; done; echo ' + (wakeOnCompletion ? 'parked' : 'detached')
      const result = await request.onTool!('workspace_shell',{command,background:true,...(wakeOnCompletion && {wakeOnCompletion})},randomUUID())
      if (!result.success) throw Error(result.contentItems[0]?.text)
      jobs.push(JSON.parse(result.contentItems[0]!.text!).id)
    }
  })
  const cycle = async () => {
    await f.host.tick()
    return f.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+f.runId)?.state
  }
  try {
    await expect.poll(cycle,{timeout:10000,interval:15}).toBe('background')
    expect(f.chat.view(f.id,f.owner).backgroundRuns).toMatchObject([{id:f.runId,jobs:1}])
    expect(f.summary()).toMatchObject({background:2,commands:[{state:'running'},{state:'running'}]})
  } finally {
    for (const id of jobs) {
      const cwd = f.store.get<WorkItem>('work',id)!.cwd
      expect(realpathSync(cwd).startsWith(f.root + '/')).toBe(true)
      writeFileSync(join(cwd,'release'),'ok')
    }
  }
  await expect.poll(cycle,{timeout:10000,interval:15}).toBe('done')
  // The detached shell can finish after the turn. Keep ticking to collect its result.
  await expect.poll(async () => { await cycle(); return f.summary().commands },{timeout:10000,interval:15}).toMatchObject([
    {state:'completed',exitCode:0},{state:'completed',exitCode:0},
  ])
  expect(f.summary().background).toBeFalsy()
},25000)

it('includes only safe source domains and original scoped captures in single-call details', () => {
  const f = fixture()
  const source = {host:'private-label',url:'https://www.example.org/private-path?q=private-query'}
  const site = f.add({name:'browser_control',trace:{kind:'website',sites:[source.url,'http://localhost/private']}})
  expect(f.inspect(site).call.trace?.sites).toEqual(['www.example.org'])
  const web = f.add({name:'web_search',trace:{kind:'website',webActivity:{kind:'search',queryCount:2,
    sources:[source,source,{host:'localhost',url:'http://localhost/secret'},{host:'private-label',url:'https://a:b@example.org'}]}}})
  const id = randomUUID()
  const capture = f.add({name:'workspace_browser',action:'screenshot',analysisImageIds:[id]})
  const asset = {id,kind:'browser-screenshot',conversationId:f.id,runId:f.runId,ticketId:'direct:'+f.runId,
    url:source.url,title:'private-title',path:'private-path'}
  f.store.put('asset',id,asset)
  expect(f.inspect(web).web).toEqual({kind:'search',queryCount:2,sites:['example.org']})
  expect(f.inspect(capture).screenshot).toEqual({id,site:'www.example.org'})
  expect(JSON.stringify([f.inspect(web),f.inspect(capture)])).not.toMatch(/private-|localhost/)
  const page = JSON.stringify(f.chat.inspectCalls(f.id,f.owner,{run:f.runId}))
  for (const value of ['private-','localhost',id,'queryCount']) expect(page).not.toContain(value)
  for (const diff of [{id:randomUUID()},{runId:'elsewhere'},{ticketId:'another'},{conversationId:f.other},{kind:'chat-upload'}]) {
    f.store.put('asset',id,{...asset,...diff})
    expect(f.inspect(capture).screenshot).toBeUndefined()
  }
  f.store.put('asset',id,asset)
  vi.spyOn(f.host.memory.cleanup,'blocked').mockImplementation((kind,key) => kind === 'asset' && key === id)
  expect(f.inspect(capture).screenshot).toBeUndefined()
})

it('shows each measured web result without exposing provider ids, target digests or malformed timing', () => {
  const f = fixture()
  const target = '0123456789abcdef', name = 'opencode/webfetch_batch'
  const callId = 'private-provider-call'
  const one = {target,queuedAt:200,startedAt:220,endedAt:250,status:'completed' as const,reused:true as const}
  const two = {target,queuedAt:200,startedAt:230,endedAt:300,status:'failed' as const,failure:'http' as const,httpStatus:503}
  const call = f.add({name,webBatch:{callId,items:[one,two]}})
  const detail = f.inspect(call)
  expect(detail.pageReceipts).toMatchObject([
    {status:'completed',startedAt:220,endedAt:250,reused:true},
    {status:'failed',startedAt:230,endedAt:300,failure:'http',httpStatus:503},
  ])
  expect(JSON.stringify(detail)).not.toMatch(/private-provider-call|0123456789abcdef/)
  expect(JSON.stringify(f.chat.inspectCalls(f.id,f.owner,{run:f.runId}))).not.toContain('pageReceipts')
  for (const diff of [{startedAt:301},{endedAt:350},{httpStatus:12},{target:'https://example.org/private'}]) {
    expect(f.inspect(f.add({name,webBatch:{callId,items:[one,{...two,...diff}]}})).pageReceipts).toBeUndefined()
  }
})

it('recovers a legacy page receipt without exposing raw data and rejects overlapping calls', () => {
  const f = fixture()
  const first = f.add({name:'web_read'})
  const id = randomUUID()
  const text = JSON.stringify({pages:[{url:'https://example.org/private-path',text:'private-content'}]})
  const old = {id,connection:'web-search',tool:'web_read',ticketId:'direct:'+f.runId,
    state:'complete',result:{content:[{type:'text',text}]}}
  f.store.put('tool-receipt',id,old)
  expect(f.inspect(first).web).toEqual({kind:'read',sites:['example.org']})
  expect(JSON.stringify(f.inspect(first))).not.toContain('private')
  expect(f.chat.toolSite(f.id,f.owner,first,0,true)).toEqual({host:'example.org',allowFetch:true})
  f.store.put('tool-receipt',id,{...old,result:{...old.result,withheld:true}})
  expect(f.inspect(first).web).toBeUndefined()
  f.store.put('tool-receipt',id,old)
  const second = f.add({name:'web_read',startedAt:250,endedAt:350})
  expect(f.inspect(first).web).toBeUndefined()
  expect(f.inspect(second).web).toBeUndefined()
})

it('never borrows the receipt of a long parallel read or a different web tool', () => {
  const f = fixture()
  const addReceipt = () => {
    const id = randomUUID()
    const text = JSON.stringify({pages:[{url:'https://unrelated.example.org'}]})
    f.store.put('tool-receipt',id,{id,connection:'web-search',tool:'web_read',ticketId:'direct:'+f.runId,
      state:'complete',result:{content:[{type:'text',text}]}})
  }
  f.add({startedAt:100,endedAt:600})
  f.add({startedAt:200,endedAt:250})
  const overlapping = f.add({startedAt:300,endedAt:400})
  addReceipt()
  const search = f.add({name:'web_search',startedAt:700,endedAt:800})
  addReceipt()
  for (const call of [overlapping, search]) {
    expect(f.inspect(call).web).toBeUndefined()
    expect(f.chat.toolSite(f.id,f.owner,call,0,true)).toBeUndefined()
  }
})

it('binds a command to its immutable request, excludes managed edits and suppresses revoked job metadata', () => {
  const f = fixture()
  const {store,chat,id,runId,owner} = f
  const jobId = randomUUID(), ticketId = 'direct:'+runId, action = randomUUID(), key = randomUUID()
  const job: WorkItem = {id:jobId,ticketId,assignmentId:runId,cwd:chat.workbenchRoot(id,owner),kind:'shell',
    shellTool:'workspace_shell',createdAt:100,sandbox:'workspace-write',notify:'held',depth:0,
    state:'interrupted',backgroundSession:id,command:'private command',error:'private error'}
  const grant = {id:action,actor:{conversationId:id,runId},jobId,tool:'workspace_shell',args:{},facts:{},
    phase:'complete',approved:true,createdAt:100}
  store.put('work',jobId,job)
  store.put('chat-permission',action,grant)
  store.put('work-request',ticketId+':'+runId+':root:'+action,jobId)
  store.put('chat-shell-call',key,{id:action,conversationId:id,runId})
  const shell = {name:'workspace_shell',receipt:{kind:'shell' as const,jobId},shellCallKey:key}
  const callId = f.add(shell)
  f.add(shell)
  const read = () => chat.commandOutput(id,owner,{callId,jobId,offset:0})
  expect(f.summary().commands).toEqual([{callId,calledAt:200,state:'interrupted',background:true}])
  expect(f.inspect(callId).command).toMatchObject({callId,state:'interrupted'})
  expect(JSON.stringify(f.inspect(callId))).not.toContain('private')
  expect(read().selected.error).toBe('private error')
  for (const diff of [{agentId:'other'},{permission:'pending' as const},{shellCallKey:'other'},{ticketId:'other'}]) {
    expect(f.inspect(f.add({...shell,...diff})).command).toBeUndefined()
  }
  for (const diff of [{backgroundSession:f.other},{cwd:f.root},{shellTool:'direct_edit'},{assignmentId:'other'},
    {ticketId:'another'},{kind:'agent'},{state:'unknown'}]) {
    store.put('work',jobId,{...job,...diff})
    expect(f.inspect(callId).command).toBeUndefined()
    expect(read).toThrow()
  }
  for (const state of ['starting','running','cancelled','interrupted']) {
    store.put('work',jobId,{...job,state,exitCode:0})
    expect(f.inspect(callId).command).toMatchObject({state})
    expect(f.inspect(callId).command?.exitCode).toBeUndefined()
  }
  store.put('work',jobId,{...job,state:'completed',exitCode:9})
  expect(f.inspect(callId).command).toMatchObject({state:'failed',exitCode:9})
  store.put('chat-permission',action,{...grant,phase:'denied'})
  expect(read).toThrow()
  store.put('chat-permission',action,grant)
  for (const hidden of ['work','chat-permission','chat-shell-call','chat-call']) {
    const block = vi.spyOn(f.host.memory.cleanup,'blocked').mockImplementation(kind => kind === hidden)
    expect(read).toThrow()
    expect(f.summary().commands).toBeUndefined()
    block.mockRestore()
  }
})
