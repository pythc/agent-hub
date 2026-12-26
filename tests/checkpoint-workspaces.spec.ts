import { randomUUID } from 'node:crypto'
import { existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach,expect,it,vi } from 'vitest'
import { configSchema } from '../src/config.ts'
import type { ChatMessage } from '../src/chat.ts'
import { fileDigest } from '../src/direct-files.ts'
import { planChatHistory } from '../src/history-cleanup.ts'
import type { ModelRequest } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'

const noop=()=>{}
const signal=new AbortController().signal
const cleanup:(()=>Promise<void>)[]=[]
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close()})

const pin=(snapshot:{point:string;version:string})=>({point:snapshot.point,version:snapshot.version})
function fixture(perform?:(r:ModelRequest)=>Promise<string>){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'roppo-checkpoint-workspaces-')))
  const source=join(root,'source')
  mkdirSync(source)
  writeFileSync(join(source,'notes.md'),'original\n')
  writeFileSync(join(source,'other.md'),'parent\n')
  const config=configSchema.parse({stateDir:join(root,'state'),port:0,
    execution:{router:{mode:'assessment'},workers:[]},work:{sandboxDriver:'disabled'},
    sources:[{id:'local',kind:'local',cwd:source,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'directory'}}]})
  const model={async run(request:ModelRequest){
    const threadId=request.threadId??randomUUID()
    request.onThread?.(threadId)
    return {threadId,turnId:randomUUID(),text:perform?await perform(request):'reply'}
  }}
  let h=new Runtime(config,{model})
  let stop=()=>h.close()
  cleanup.push(async()=>{await stop();rmSync(root,{recursive:true,force:true})})
  const owner='local-operator'
  const {id}=h.chat.create(owner,{cwd:source,sourceId:'local'},'direct')
  const seed=async()=>{
    const cwd=await h.chat.prepareWorkbench(id,owner)
    const m:ChatMessage={id:randomUUID(),conversationId:id,role:'user',runId:randomUUID(),text:'Review changes',sequence:1,createdAt:Date.now()}
    h.store.put('chat-message',m.id,m)
    return {cwd,point:'m:'+m.id}
  }
  return {root,source,owner,id,get h(){return h},seed,
    async serve(){const server=await serve(h,{clientHome:join(root,'client')});stop=()=>server.shutdown();return server},
    async restart(){await h.close();h=new Runtime(config,{model})}}
}

it('pins the post-write version to the actual final reply, never to an earlier edit or a later read-only turn',async()=>{
  const f=fixture(async r=>{
    if(JSON.parse(r.input).message==='edit'){
      const result=await r.onTool!('file_patch',{path:'notes.md',revision:fileDigest('original\n'),
        edits:[{oldText:'original',newText:'turn one'}]},randomUUID())
      if(!result.success)throw Error('fixture edit not applied')
    }
    return 'complete'
  })
  const {h,id,owner}=f
  h.chat.setApprovalMode(owner,'full')
  const send=async(text:string)=>{
    const {runId}=h.chat.send(id,owner,{text,clientMessageId:randomUUID()})
    await h.tick()
    await expect.poll(()=>h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+runId)?.state,{timeout:15000}).toBe('done')
  }
  await send('edit')
  const page=h.chat.checkpoints(id,owner)
  const first=page.records.at(-1)!.id
  const saved=h.chat.checkpointWorkspaces.preview(id,owner,first).snapshot!
  expect(saved).toMatchObject({point:first,kind:'reply'})
  expect(page.records.some(p=>p.kind==='edit')).toBe(true)
  for(const p of page.records.slice(0,-1))expect(h.chat.checkpointWorkspaces.preview(id,owner,p.id).snapshot).toBeUndefined()
  const dir=h.chat.workbenchRoot(id,owner)
  writeFileSync(join(dir,'notes.md'),'later')
  await send('read only')
  const last=h.chat.checkpoints(id,owner).records.at(-1)!.id
  expect(h.chat.checkpointWorkspaces.preview(id,owner,last).snapshot).toBeUndefined()
  await f.restart()
  const forks=f.h.chat
  const selected=await forks.forkCheckpoint(id,owner,last,randomUUID(),pin(saved))
  const path=await forks.prepareWorkbench(selected.id,owner)
  expect(readFileSync(join(path,'notes.md'),'utf8')).toBe('turn one\n')
  expect(readFileSync(join(dir,'notes.md'),'utf8')).toBe('later')
  expect(readFileSync(join(f.source,'notes.md'),'utf8')).toBe('original\n')
  expect(forks.checkpointOrigin(selected.id,owner)!.records.at(-1)?.id).toBe(last)
  const reply=f.h.store.get<ChatMessage>('chat-message',first.slice(2))!
  f.h.store.put('chat-message',reply.id,{...reply,text:'replacement'})
  await expect(forks.forkCheckpoint(id,owner,last,randomUUID(),pin(saved))).rejects.toMatchObject({code:'snapshot_unavailable'})
},40000)

it('compares exact files and restores a user selection only in a new copy, idempotently across concurrent retries and restart',async()=>{
  const f=fixture()
  const {cwd,point}=await f.seed()
  const {id,owner,h}=f
  const api=h.chat.checkpointWorkspaces
  const initial=api.options(id,owner,point).snapshots[0]!
  expect(initial.kind).toBe('initial')
  expect(api.preview(id,owner,point)).toEqual({count:1,truncated:false,files:'current',comparisons:true,branchCount:0,canSave:true})
  writeFileSync(join(cwd,'notes.md'),'revision\n')
  writeFileSync(join(cwd,'other.md'),'newer\n')
  writeFileSync(join(cwd,'.secret'),'hidden\n')
  symlinkSync('notes.md',join(cwd,'linked'))
  const capture=randomUUID()
  const saved=await api.save(id,owner,capture,noop,signal)
  expect(saved.kind).toBe('manual')
  writeFileSync(join(cwd,'notes.md'),'uncommitted')
  expect(await api.save(id,owner,capture,noop,signal)).toEqual(saved)
  const q={from:initial.point,fromVersion:initial.version,to:saved.point,toVersion:saved.version,offset:0}
  const compare=(path?:string)=>api.compare(id,owner,{...q,path},noop,signal)
  expect(await compare()).toMatchObject({omitted:true,total:2,files:[{path:'notes.md',status:'M'},{path:'other.md',status:'M'}]})
  expect(await compare('notes.md')).toMatchObject({text:expect.stringContaining('+revision')})
  for(const path of ['linked','.secret','../notes.md','*','not-an-edit']){
    await expect(compare(path)).rejects.toMatchObject({code:'snapshot_unavailable'})
  }
  const choice={...pin(initial),onto:pin(saved),paths:['notes.md']}
  const op=randomUUID()
  const branches=await Promise.all([1,2].map(()=>h.chat.forkCheckpoint(id,owner,point,op,choice)))
  expect(branches[0]!.id).toBe(branches[1]!.id)
  const child=branches[0]!.id
  expect(h.chat.checkpointOrigin(child,owner)?.fileSelection?.count).toBe(1)
  const dir=await h.chat.prepareWorkbench(child,owner)
  expect(readFileSync(join(dir,'notes.md'),'utf8')).toBe('original\n')
  expect(readFileSync(join(dir,'other.md'),'utf8')).toBe('newer\n')
  expect(readFileSync(join(cwd,'notes.md'),'utf8')).toBe('uncommitted')
  expect(api.options(id,owner,point).branches).toHaveLength(1)
  await f.restart()
  const chat=f.h.chat
  expect((await chat.forkCheckpoint(id,owner,point,op,choice)).id).toBe(child)
  for(const mismatch of [undefined,pin(saved),{...choice,paths:['other.md']}])
    await expect(chat.forkCheckpoint(id,owner,point,op,mismatch)).rejects.toMatchObject({code:'checkpoint_conflict'})
  await expect(chat.forkCheckpoint(id,owner,point,randomUUID(),{...pin(saved),version:initial.version})).rejects.toMatchObject({code:'snapshot_changed'})
  expect(readFileSync(join(f.source,'other.md'),'utf8')).toBe('parent\n')
},40000)

it('rejects stale, hidden, cross-owner and revoked access and never moves the recovery pointer during a manual save',async()=>{
  const f=fixture()
  const {cwd,point}=await f.seed()
  const {h,id,owner}=f,api=h.chat.checkpointWorkspaces
  const manager=h.direct.workspaces.manager
  const initial=api.options(id,owner,point).snapshots[0]!
  const runtimeBefore=manager.get(id)!
  writeFileSync(join(cwd,'notes.md'),'revision')
  expect(()=>api.options(id,'other',point)).toThrow('Conversation not found')
  await expect(api.save(id,'other',randomUUID(),noop,signal)).rejects.toMatchObject({code:'conversation_missing'})
  const busy=vi.spyOn(h.direct,'workspaceInUse').mockReturnValue(true)
  await expect(api.save(id,owner,randomUUID(),noop,signal)).rejects.toMatchObject({code:'snapshot_busy'})
  busy.mockRestore()
  const still=await api.save(id,owner,randomUUID(),noop,signal)
  expect(manager.get(id)).toEqual(runtimeBefore)
  const compare={from:initial.point,fromVersion:initial.version,to:still.point,toVersion:still.version,offset:0}
  const revoked=vi.fn().mockImplementationOnce(noop).mockImplementation(()=>{throw Error('session ended')})
  await expect(api.compare(id,owner,compare,revoked,signal)).rejects.toThrow('session ended')
  const op=randomUUID()
  const deny=vi.fn().mockImplementationOnce(noop).mockImplementationOnce(noop).mockImplementationOnce(noop).mockImplementation(()=>{throw Error('revoked')})
  await expect(h.chat.forkCheckpoint(id,owner,point,op,pin(still),deny)).rejects.toThrow('revoked')
  expect(api.options(id,owner,point).branches).toHaveLength(0)
  await expect(h.chat.forkCheckpoint(id,owner,point,op,pin(initial))).rejects.toMatchObject({code:'checkpoint_conflict'})
  expect(existsSync(cwd)).toBe(true)
  const deletion=planChatHistory(h.store,h.config.stateDir,'scope','clear',Date.now(),[id])
  expect(deletion.records.filter(([kind])=>kind==='chat-workspace-snapshot')).toHaveLength(1)
  expect(deletion.files).toContain(manager.gitFor(id).versions)
  const interrupted=h.store.db.prepare("SELECT json_extract(body,'$.forkId') AS child FROM records WHERE kind='chat-workspace-fork'").get()
  expect(deletion.files).toContain(manager.gitFor(String(interrupted!.child)).versions)
  h.config.sources[0]!.enabled=false
  await expect(api.compare(id,owner,compare,noop,signal)).rejects.toMatchObject({code:'project_source_unavailable'})
  await expect(h.chat.forkCheckpoint(id,owner,point,op,pin(still))).rejects.toMatchObject({code:'project_source_unavailable'})
  expect(manager.get(id)).toEqual(runtimeBefore)
},40000)

it('exposes only owner-authorized version selectors over HTTP and refuses a guessed version or unsupported workspace mode',async()=>{
  const f=fixture(),{cwd,point}=await f.seed()
  const server=await f.serve()
  const headers={authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim(),'content-type':'application/json'}
  const path=server.url+'/api/chat/conversations/'+f.id+'/checkpoints'
  const post=(suffix:string,input:unknown)=>fetch(path+suffix,{headers,method:'POST',body:JSON.stringify(input)})
  const args='?point='+encodeURIComponent(point)
  expect((await fetch(path+'/preview'+args)).status).toBe(401)
  expect(await (await fetch(path+'/preview'+args,{headers})).json()).toMatchObject({count:1,truncated:false,files:'current'})
  expect((await post('/preview',{})).status).toBe(405)
  const options=await (await fetch(path+'/versions'+args,{headers})).json() as {snapshots:{point:string;version:string}[]}
  const before=options.snapshots[0]!
  const {id}=f.h.chat.create(f.owner,undefined,'direct')
  const m:ChatMessage={id:randomUUID(),conversationId:id,role:'user',runId:randomUUID(),text:'New task',sequence:1,createdAt:Date.now()}
  f.h.store.put('chat-message',m.id,m)
  expect(f.h.chat.checkpointWorkspaces.preview(id,f.owner,'m:'+m.id)).toMatchObject({comparisons:false,canSave:false,files:'none'})
  await expect(f.h.chat.forkCheckpoint(id,f.owner,'m:'+m.id,randomUUID(),pin(before))).rejects.toMatchObject({code:'snapshot_unavailable'})
  writeFileSync(join(cwd,'other.md'),'edit')
  const op=randomUUID()
  const manual=await post('/versions',{operationId:op})
  expect(manual.status).toBe(200)
  const after=await manual.json() as typeof before
  const query=new URLSearchParams({from:before.point,fromVersion:before.version,to:after.point,toVersion:after.version})
  const compare=()=>fetch(path+'/comparison?'+query,{headers})
  expect(await (await compare()).json()).toMatchObject({total:1,files:[{path:'other.md'}]})
  query.set('path','other.md')
  expect(await (await compare()).json()).toMatchObject({text:expect.stringContaining('+edit')})
  query.set('path','.git/HEAD')
  expect((await compare()).status).toBe(400)
  const operationId=randomUUID()
  expect((await post('',{point,operationId,workspace:{...pin(before),paths:['other.md']}})).status).toBe(400)
  expect((await post('',{point,operationId,workspace:{...pin(before),version:after.version}})).status).toBe(409)
  const fork=await post('',{point,operationId:randomUUID(),workspace:pin(before)})
  expect(fork.status).toBe(201)
  const branch=await fork.json() as {id:string}
  expect(readFileSync(join(await f.h.chat.prepareWorkbench(branch.id,f.owner),'other.md'),'utf8')).toBe('parent\n')
},40000)
