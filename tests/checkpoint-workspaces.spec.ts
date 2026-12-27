import { randomUUID } from 'node:crypto'
import { existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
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
  expect(h.chat.checkpointWorkspaces.options(id,owner,first).snapshot).toEqual(saved)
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
  f.h.store.put('chat-message',reply.id,{...reply,commentary:true})
  await expect(forks.forkCheckpoint(id,owner,last,randomUUID(),pin(saved))).rejects.toMatchObject({code:'snapshot_unavailable'})
  f.h.store.put('chat-message',reply.id,{...reply,text:'replacement'})
  expect(forks.checkpointWorkspaces.options(id,owner,first).snapshot).toBeNull()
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

it('previews both directions before a selective fork and keeps manual edits pinned through restart and lost replies',async()=>{
  const f=fixture(),{id,owner,h}=f
  const {cwd,point}=await f.seed()
  const manager=h.direct.workspaces.manager,original=manager.get(id)
  const api=h.chat.checkpointWorkspaces
  const initial=api.options(id,owner,point).snapshots[0]!
  const notes=join(cwd,'notes.md'),extra=join(cwd,'later.txt'),kept=join(cwd,'kept.txt')
  writeFileSync(notes,'Manual revision\n')
  writeFileSync(extra,'Temporary\n')
  writeFileSync(kept,'Keep this version\n')
  writeFileSync(join(cwd,'.local-secret'),'private')
  rmSync(join(cwd,'other.md'))
  const op=randomUUID()
  const saved=await api.save(id,owner,op,noop,signal)
  const compare=(from:typeof saved,to:typeof saved,q?:string)=>api.compare(id,owner,
    {from:from.point,fromVersion:from.version,to:to.point,toVersion:to.version,q,offset:0},noop,signal)
  expect(await compare(initial,saved,'later')).toMatchObject({counts:{A:2,M:1,D:1},matched:1,omitted:true})
  const restore=await compare(saved,initial,'notes')
  expect(restore).toMatchObject({counts:{A:1,M:1,D:2},matched:1,files:[{path:'notes.md',status:'M'}],omitted:true})
  expect(JSON.stringify(restore)).not.toContain('secret')
  writeFileSync(kept,'Newer manual change\n')
  writeFileSync(notes,'Not part of the saved snapshot\n')
  const after=join(cwd,'after.txt')
  writeFileSync(after,'Created after preview\n')
  expect(await api.save(id,owner,op,noop,signal)).toEqual(saved)
  const later=await api.save(id,owner,randomUUID(),noop,signal)
  expect(await compare(later,initial)).toMatchObject({counts:{A:1,M:1,D:3}})
  const operation=randomUUID(),choice={...pin(initial),onto:pin(saved),paths:['notes.md','other.md','later.txt']}
  const created=await h.chat.forkCheckpoint(id,owner,point,operation,choice)
  await f.restart()
  const retry=await f.h.chat.forkCheckpoint(id,owner,point,operation,{...choice,paths:choice.paths.toReversed()})
  expect(retry.id).toBe(created.id)
  const dir=await f.h.chat.prepareWorkbench(retry.id,owner)
  expect(readFileSync(join(dir,'notes.md'),'utf8')).toBe('original\n')
  expect(readFileSync(join(dir,'other.md'),'utf8')).toBe('parent\n')
  expect(readFileSync(join(dir,'kept.txt'),'utf8')).toBe('Keep this version\n')
  expect(existsSync(join(dir,'later.txt')) || existsSync(join(dir,'after.txt'))).toBe(false)
  expect(readFileSync(kept,'utf8')).toBe('Newer manual change\n')
  expect(readFileSync(notes,'utf8')).toBe('Not part of the saved snapshot\n')
  expect(readFileSync(extra,'utf8')).toBe('Temporary\n')
  expect(readFileSync(after,'utf8')).toBe('Created after preview\n')
  expect(f.h.direct.workspaces.manager.get(id)).toEqual(original)
  expect(readFileSync(join(f.source,'notes.md'),'utf8')).toBe('original\n')
  const fresh=await f.h.chat.forkCheckpoint(id,owner,point,randomUUID(),{...choice,onto:pin(later)})
  const freshDir=await f.h.chat.prepareWorkbench(fresh.id,owner)
  expect(readFileSync(join(freshDir,'kept.txt'),'utf8')).toBe('Newer manual change\n')
  expect(readFileSync(join(freshDir,'after.txt'),'utf8')).toBe('Created after preview\n')
},40000)

it('flags a child path that cannot be added over a file and preserves the parent on conflict',async()=>{
  const f=fixture(),{id,owner,h}=f,{cwd,point}=await f.seed()
  const api=h.chat.checkpointWorkspaces
  const initial=api.options(id,owner,point).snapshots[0]!
  const name=join(cwd,'notes.md')
  rmSync(name)
  mkdirSync(name)
  writeFileSync(join(name,'nested.txt'),'folder')
  const saved=await api.save(id,owner,randomUUID(),noop,signal)
  const query={from:initial.point,fromVersion:initial.version,to:saved.point,toVersion:saved.version,offset:0}
  expect(await api.compare(id,owner,query,noop,signal)).toMatchObject({omitted:true,counts:{A:1,M:0,D:0},
    files:[{path:'notes.md/nested.txt',status:'A',needsDirectory:true}]})
  await expect(h.chat.forkCheckpoint(id,owner,point,randomUUID(),{...pin(saved),onto:pin(initial),
    paths:['notes.md/nested.txt']})).rejects.toMatchObject({code:'snapshot_conflict'})
  expect(api.options(id,owner,point).branches).toHaveLength(0)
  expect(readFileSync(join(name,'nested.txt'),'utf8')).toBe('folder')
},40000)

it('indexes existing branches on upgrade for version selection and idempotent retries',async()=>{
  const f=fixture()
  const {point}=await f.seed()
  const {id,owner}=f,operation=randomUUID()
  const child=await f.h.chat.forkCheckpoint(id,owner,point,operation)
  // Simulate a database created before the branch indexes existed.
  f.h.store.db.exec('DROP INDEX chat_workspace_branches; DROP INDEX chat_workspace_fork_operations')
  await f.restart()
  const {chat,store}=f.h
  const capture=vi.spyOn(store.db,'prepare')
  let reads:string[]
  try{
    expect(chat.checkpointWorkspaces.preview(id,owner,point).branchCount).toBe(1)
    expect((await chat.forkCheckpoint(id,owner,point,operation)).id).toBe(child.id)
    reads=capture.mock.calls.map(([sql])=>sql)
  }finally{capture.mockRestore()}
  // Check the plans of the actual reads. Wall-clock thresholds vary by machine.
  const plan=(field:string,...args:string[])=>{
    const query=reads.find(sql=>sql.includes(field))
    expect(query).toBeTruthy()
    return store.db.prepare('EXPLAIN QUERY PLAN '+query).all(...args).map(r=>r.detail).join('\n')
  }
  expect(plan('$.fork.point',id,point,owner)).toContain('SEARCH records USING INDEX chat_workspace_branches')
  expect(plan('$.fork.operation',owner,operation)).toContain('SEARCH records USING INDEX chat_workspace_fork_operations')
},40000)

it('copies current files independently of parent recovery and reuses the exact capture after a failed copy and restart',async()=>{
  const f=fixture(),{cwd,point}=await f.seed()
  const {h,id,owner}=f,manager=h.direct.workspaces.manager,operation=randomUUID()
  const before=manager.get(id)
  writeFileSync(join(cwd,'notes.md'),'dirty at fork')
  const git=manager.gitFor(id),inherit=git.inherit
  const fail=vi.spyOn(Object.getPrototypeOf(git) as typeof git,'inherit')
    .mockImplementationOnce(async function(this:typeof git,from,seed){
      await inherit.call(this,from,seed)
      throw Error('interrupted after clone')
    })
  try{
    await expect(h.chat.forkCheckpoint(id,owner,point,operation)).rejects.toMatchObject({code:'snapshot_failed'})
  }finally{fail.mockRestore()}
  expect(manager.get(id)).toEqual(before)
  expect(h.chat.checkpointWorkspaces.preview(id,owner,point).branchCount).toBe(0)
  writeFileSync(join(cwd,'notes.md'),'parent advanced')
  await f.restart()
  const retry=()=>f.h.chat.forkCheckpoint(id,owner,point,operation)
  const [first,second]=await Promise.all([retry(),retry()])
  expect(first.id).toBe(second.id)
  const copy=await f.h.chat.prepareWorkbench(first.id,owner)
  expect(readFileSync(join(copy,'notes.md'),'utf8')).toBe('dirty at fork')
  expect(readFileSync(join(cwd,'notes.md'),'utf8')).toBe('parent advanced')
  expect(readFileSync(join(f.source,'notes.md'),'utf8')).toBe('original\n')
  expect(f.h.direct.workspaces.manager.get(id)).toEqual(before)
  const page=f.h.chat.checkpointWorkspaces.options(id,owner,point)
  expect(page.branches).toHaveLength(1)
  expect(page.snapshots.map(s=>s.kind)).toEqual(['initial'])
  await expect(f.h.chat.forkCheckpoint(id,owner,point,operation,pin(page.snapshots[0]!)))
    .rejects.toMatchObject({code:'checkpoint_conflict'})
  // Losing the live checkout must restore the last runtime checkpoint, not
  // the dirty tree saved for the child. Keep the displaced files for inspection.
  renameSync(cwd,join(f.root,'displaced'))
  await f.restart()
  const afterLoss=await f.h.chat.forkCheckpoint(id,owner,point,randomUUID())
  expect(f.h.direct.workspaces.manager.get(id)?.checkpoint).toBe(before?.checkpoint)
  expect(readFileSync(join(await f.h.chat.prepareWorkbench(afterLoss.id,owner),'notes.md'),'utf8')).toBe('original\n')
  const restored=await f.h.chat.prepareWorkbench(id,owner)
  expect(readFileSync(join(restored,'notes.md'),'utf8')).toBe('original\n')
  expect(readFileSync(join(f.root,'displaced','notes.md'),'utf8')).toBe('parent advanced')
  expect(readFileSync(join(copy,'notes.md'),'utf8')).toBe('dirty at fork')
},40000)

it('shares initial preparation between current-file retries without losing concurrent idempotence',async()=>{
  const f=fixture(),{h,id,owner}=f,operation=randomUUID()
  const m:ChatMessage={id:randomUUID(),conversationId:id,role:'user',runId:randomUUID(),text:'Fork before first edit',sequence:1,createdAt:Date.now()}
  h.store.put('chat-message',m.id,m)
  expect(h.direct.workspaces.manager.get(id)).toBeUndefined()
  const fork=()=>h.chat.forkCheckpoint(id,owner,'m:'+m.id,operation)
  const [a,b]=await Promise.all([fork(),fork()])
  expect(a.id).toBe(b.id)
  const parent=h.direct.workspaces.manager.get(id)!
  expect(parent.checkpoint).toBe(parent.base)
  expect(readFileSync(join(await h.chat.prepareWorkbench(a.id,owner),'notes.md'),'utf8')).toBe('original\n')
},40000)

it('rejects current files mid-turn but permits an explicit sealed fork without moving the recovery pointer',async()=>{
  let release!:()=>void,edited=false
  const pause=new Promise<void>(resolve=>{release=resolve})
  const f=fixture(async r=>{
    const result=await r.onTool!('file_patch',{path:'notes.md',revision:fileDigest('original\n'),
      edits:[{oldText:'original',newText:'in progress'}]},randomUUID())
    if(!result.success)throw Error('fixture edit not applied')
    edited=true
    await pause
    return 'done'
  })
  const {h,id,owner}=f,{point,cwd}=await f.seed()
  h.chat.setApprovalMode(owner,'full')
  const initial=h.chat.checkpointWorkspaces.options(id,owner,point).snapshots[0]!
  const {runId}=h.chat.send(id,owner,{text:'change notes',clientMessageId:randomUUID()})
  const work=h.tick()
  try{
    await expect.poll(()=>edited,{timeout:15000}).toBe(true)
    const before=h.direct.workspaces.manager.get(id)
    expect(readFileSync(join(cwd,'notes.md'),'utf8')).toBe('in progress\n')
    await expect(h.chat.forkCheckpoint(id,owner,point,randomUUID())).rejects.toMatchObject({code:'snapshot_busy'})
    const copy=await h.chat.forkCheckpoint(id,owner,point,randomUUID(),pin(initial))
    expect(readFileSync(join(await h.chat.prepareWorkbench(copy.id,owner),'notes.md'),'utf8')).toBe('original\n')
    expect(h.direct.workspaces.manager.get(id)).toEqual(before)
  }finally{release();await work}
  await expect.poll(()=>h.store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+runId)?.state,{timeout:15000}).toBe('done')
},40000)

it.each(['new request','source revoked'])('checks the current-file grant again after cloning when %s',async change=>{
  const f=fixture(),{cwd,point}=await f.seed()
  const {h,id,owner}=f,manager=h.direct.workspaces.manager,before=manager.get(id)
  writeFileSync(join(cwd,'notes.md'),'pending')
  const git=manager.gitFor(id),inherit=git.inherit
  const copy=vi.spyOn(Object.getPrototypeOf(git) as typeof git,'inherit')
    .mockImplementationOnce(async function(this:typeof git,from,seed){
      const copied=await inherit.call(this,from,seed)
      if(change==='source revoked')h.config.sources[0]!.enabled=false
      else h.chat.send(id,owner,{text:'queue new work',clientMessageId:randomUUID()})
      return copied
    })
  try{
    await expect(h.chat.forkCheckpoint(id,owner,point,randomUUID())).rejects.toMatchObject({
      code:change==='source revoked'?'project_source_unavailable':'snapshot_busy',
    })
  }finally{copy.mockRestore();h.config.sources[0]!.enabled=true}
  expect(h.chat.checkpointWorkspaces.preview(id,owner,point).branchCount).toBe(0)
  expect(manager.get(id)).toEqual(before)
},40000)

it('rejects a current-file fork before capture while a terminal or workspace job can write',async()=>{
  const f=fixture(),{point}=await f.seed(),{h,id,owner}=f
  const manager=h.direct.workspaces.manager,save=vi.spyOn(manager,'saveSnapshot')
  const jobs=vi.spyOn(h.work,'workspaceBusy').mockReturnValueOnce(true)
  const terminal=vi.spyOn(h.terminals,'list').mockReturnValueOnce({
    enabled:true,directory:'fixture',selectedId:'term',
    sessions:[{id:'term',number:1,label:undefined,shell:'sh',author:'user',exited:false,exitCode:undefined}],
  })
  try{
    for(let attempt=0;attempt<2;attempt++)
      await expect(h.chat.forkCheckpoint(id,owner,point,randomUUID())).rejects.toMatchObject({code:'snapshot_busy'})
    expect(terminal).toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  }finally{jobs.mockRestore();terminal.mockRestore();save.mockRestore()}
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

it.each(['sealed','current'])('keeps cleanup fenced through an in-flight %s clone, including directories first created after the reset request',async mode=>{
  const f=fixture(),{point}=await f.seed()
  const {h,id,owner}=f,api=h.chat.checkpointWorkspaces,manager=h.direct.workspaces.manager
  const version=api.options(id,owner,point).snapshots[0]!
  let release!:()=>void,start!:(directory:string)=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const entering=new Promise<string>(resolve=>{start=resolve})
  const git=manager.gitFor(id)
  const original=git.inherit
  const copy=vi.spyOn(Object.getPrototypeOf(git) as typeof git,'inherit')
    .mockImplementation(async function(this:typeof git,from,key){
      start(this.versions)
      await gate
      return original.call(this,from,key)
    })
  const request=h.chat.forkCheckpoint(id,owner,point,randomUUID(),mode==='sealed'?pin(version):undefined)
  const cleanup=h.memory.cleanup
  try{
    const directory=await entering
    expect(existsSync(directory)).toBe(false)
    const plan=planChatHistory(h.store,h.config.stateDir,'scope','reset',Date.now(),[id])
    expect(plan.files).toContain(directory)
    cleanup.apply(plan)
    await cleanup.process(h.model,async()=>true)
    expect(cleanup.receipts()[0]).toMatchObject({status:'processing',phase:'quiescing'})
    release()
    await expect(request).rejects.toMatchObject({code:'conversation_reset'})
    expect(existsSync(directory)).toBe(true)
    await cleanup.process(h.model,async()=>true)
    expect(cleanup.receipts()[0]).toMatchObject({status:'completed'})
    expect(existsSync(directory)).toBe(false)
    expect(readFileSync(join(f.source,'notes.md'),'utf8')).toBe('original\n')
  }finally{
    release()
    await request.catch(noop)
    copy.mockRestore()
  }
},40000)

it('distinguishes equal snapshots across pages, filters files before paging, and declines incomplete managed versions',async()=>{
  const f=fixture(),{cwd,point}=await f.seed()
  const {h,id,owner}=f,api=h.chat.checkpointWorkspaces,manager=h.direct.workspaces.manager
  const initial=api.options(id,owner,point).snapshots[0]!
  for(let i=0;i<105;i++)writeFileSync(join(cwd,'file-'+String(i).padStart(3,'0')+'.txt'),'payload')
  const real=await api.save(id,owner,randomUUID(),noop,signal)
  const query={from:initial.point,fromVersion:initial.version,to:real.point,toVersion:real.version,offset:100}
  const page=await api.compare(id,owner,query,noop,signal)
  expect(page).toMatchObject({total:105,matched:105,more:false,files:Array.from({length:5},(_,i)=>({path:'file-'+(i+100)+'.txt',status:'A'}))})
  expect(await api.compare(id,owner,{...query,q:'FILE-10',offset:0},noop,signal)).toMatchObject({matched:5,total:105,counts:{A:105,M:0,D:0},more:false})
  const git=manager.gitFor(id)
  const base=await git.sealed(manager.get(id)!.base)
  const save=vi.spyOn(manager,'saveSnapshot').mockResolvedValue(base)
  for(let i=0;i<41;i++)await api.save(id,owner,randomUUID(),noop,signal)
  save.mockRestore()
  const first=api.options(id,owner,point)
  expect(first.snapshots).toHaveLength(41)
  expect(first.snapshots.at(-1)?.kind).toBe('initial')
  const second=api.options(id,owner,point,first.before)
  expect(second.snapshots.at(-1)).toEqual(real)
  expect(new Set([...first.snapshots,...second.snapshots].map(s=>s.point)).size).toBe(43)
  expect(second.before).toBeUndefined()
  const old=vi.spyOn(manager,'get').mockReturnValue(undefined)
  expect(api.preview(id,owner,point)).toMatchObject({canSave:false,comparisons:false})
  expect(api.options(id,owner,point)).toMatchObject({canSave:false,snapshots:[]})
  old.mockRestore()
  writeFileSync(join(git.versions,base.id,'version.json'),JSON.stringify({...base,commit:'0'.repeat(40)}))
  await expect(h.chat.forkCheckpoint(id,owner,point,randomUUID(),pin(initial))).rejects.toMatchObject({code:'snapshot_unavailable'})
  expect(api.options(id,owner,point).branches).toHaveLength(0)
},40000)
