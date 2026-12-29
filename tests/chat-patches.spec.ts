import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPatch, createTwoFilesPatch } from 'diff'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '../src/chat.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { netRecordedPatches } from '../src/worker-patch-net.ts'
import { splitWorkerPatch, type WorkerFilePatch } from '../src/worker-patch.ts'

const edit=(before:string,after:string,path='file.txt')=>'diff --git a/'+path+' b/'+path+'\n'+
  createTwoFilesPatch('a/'+path,'b/'+path,before,after,'','',{context:2}).replace(/^=+\n/,'')
const lines=Array.from({length:60},(_,index)=>'line-'+(index+1)+'\n').join('')
const first=lines.replace('line-3\n','A\n')
const second=first.replace('line-10\n','B\n').replace('line-50\n','C\n')

it('composes separate and overlapping hunk edits from recorded lines without reading a workspace',()=>{
  const net=netRecordedPatches([edit(lines,first),edit(first,second)])
  expect(net).toMatchObject({state:'changed',added:3,removed:3})
  if(net.state==='changed'){
    expect(net.text).toContain('+C\n')
    expect(applyPatch(lines,net.text)).toBe(second)
  }
  expect(netRecordedPatches([edit(lines,first),edit(first,lines)])).toEqual({state:'unchanged'})
  const changed=first.replace('A\n','A1\nA2\nA3\n')
  const reduced=changed.replace('line-11\n','').replace('line-50\n','last\n').trimEnd()
  const result=netRecordedPatches([edit(lines,first),edit(first,changed),edit(changed,reduced)])
  expect(result.state).toBe('changed')
  if(result.state==='changed')expect(applyPatch(lines,result.text)).toBe(reduced)
})

it('handles insertion-only and deletion-only spans including changes to the final LF',()=>{
  for(const [original,a,b] of [
    ['', 'one\n', 'one\ntwo\n'],
    ['a\nb\n','a\n',''],
    ['a\nb\n','a\nb','a\nc'],
    ['1\n2\n3','1\n2\n3\n','1\nX\n2\n3'],
    ['1\n2\n3\n','a\n2\n3\n','a\n2\n3'],
  ] as const){
    const result=netRecordedPatches([edit(original,a),edit(a,b)])
    expect(result.state).toBe('changed')
    if(result.state==='changed')expect(applyPatch(original,result.text)).toBe(b)
  }
})

it('distinguishes changes to file identity, records old names and counts real hunk boundaries',()=>{
  const rename='diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n'
  const copy='diff --git a/old b/new\nsimilarity index 100%\ncopy from old\ncopy to new\n'
  expect(splitWorkerPatch(rename+copy).map(p=>p.file)).toMatchObject([
    {path:'new',previousPath:'old',change:'renamed',hunkCount:0},
    {path:'new',previousPath:'old',change:'copied',hunkCount:0},
  ])
  expect(splitWorkerPatch(edit(first,second))[0]!.file).toMatchObject({hunkCount:2,added:2,removed:2,truncated:true})
  const add='diff --git a/file.txt b/file.txt\nnew file mode 100644\n--- /dev/null\n+++ b/file.txt\n@@ -0,0 +1 @@\n+hello\n'
  const del='diff --git a/file.txt b/file.txt\ndeleted file mode 100644\n--- a/file.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-hello\n'
  expect(netRecordedPatches([add,del])).toEqual({state:'unchanged'})
  expect(netRecordedPatches([del,add])).toMatchObject({state:'unavailable',reason:'metadata'})
  expect(netRecordedPatches([rename])).toMatchObject({state:'unavailable',reason:'metadata'})
  expect(netRecordedPatches([rename,copy])).toMatchObject({state:'unavailable'})
})

it('rejects inconsistent content, blob discontinuities, malformed counts, binary or excessive work',()=>{
  const one=edit(lines,first)
  const wrong=edit(lines,lines.replace('line-3\n','other\n'))
  const two=edit(first,second)
  expect(netRecordedPatches([one,wrong])).toMatchObject({state:'unavailable',reason:'lineage'})
  expect(netRecordedPatches([one.replace('\n','\nindex 12ab..34cd\n'),two.replace('\n','\nindex 34ac..78ff\n')])).toMatchObject({state:'unavailable'})
  expect(netRecordedPatches([one.replace(/@@ -.*/, '@@ -11,7 +13,4 @@')])).toMatchObject({state:'unavailable'})
  expect(netRecordedPatches([one,two.replace(/@@ -.*/, '@@ -11,7 +13,4 @@')])).toMatchObject({state:'unavailable'})
  expect(netRecordedPatches([one,'diff --git a/file.txt b/file.txt\nBinary files differ\n'])).toMatchObject({state:'unavailable',reason:'metadata'})
  expect(netRecordedPatches([one,two.replace(/@@ -.*/, '@@ -99999999,2 +99999999,2 @@')])).toMatchObject({state:'unavailable',reason:'large'})
  const excessive='diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -0,0 +1,80001 @@\n'+'+\n'.repeat(80001)
  expect(netRecordedPatches([excessive])).toMatchObject({state:'unavailable',reason:'large'})
  expect(netRecordedPatches(Array.from({length:99},()=>one))).toMatchObject({state:'unavailable',reason:'large'})
})

const patchRuntime=(dir:string)=>new Runtime(configSchema.parse({
  stateDir:join(dir,'state'),port:0,work:{sandboxDriver:'disabled'},
  execution:{router:{mode:'assessment'},workers:[]},
  sources:[{id:'local',kind:'local',cwd:dir,allowedActors:['operator']}],
}),{model:{async run(){return {threadId:randomUUID(),turnId:randomUUID(),text:'done'}}}})

function recordedTurn(){
  const dir=mkdtempSync(join(tmpdir(),'roppo-patch-history-')),h=patchRuntime(dir)
  const owner='local-operator',conversationId=h.chat.create(owner,undefined,'direct').id
  const runId=randomUUID(),ticketId='direct:'+runId
  const receipt=(id:string,sequence:number|undefined,fileChanges:Partial<WorkerFilePatch>[],extra={})=>
    h.store.put('chat-message',id,{id,sequence,fileChanges,conversationId,runId,role:'assistant',createdAt:123,text:'',...extra})
  const patch=(messageId:string,text:string)=>{
    const file=splitWorkerPatch(text)[0]!.file,id=randomUUID()
    h.store.put('chat-worker-patch',id,{id,conversationId,ticketId,messageId,path:file.path,text})
    return {...file,id}
  }
  return {
    receipt,patch,
    list:()=>h.chat.patchHistory(conversationId,owner).items.map(item=>item.id),
    net:(id:string,through=false)=>h.chat.turnPatch(conversationId,owner,id,through),
    async close(){await h.close();rmSync(dir,{recursive:true,force:true})},
  }
}

it('refuses to report a partial net when an earlier edit has only a legacy excerpt, including inside one receipt',async()=>{
  const {receipt,patch,list,net,close}=recordedTurn()
  try{
    const older={path:'file.txt',hunks:[{oldStart:1,newStart:1,lines:['-one','+two']}]}
    const current=patch('current',edit(first,second))
    receipt('earlier',1,[older])
    receipt('current',2,[current])
    const missing={state:'unavailable',reason:'missing'}
    expect(list()).toEqual([current.id])
    expect(net(current.id)).toEqual(missing)
    expect(net(current.id,true)).toEqual(missing)
    receipt('earlier',1,[{path:'unrelated.md'}])
    receipt('worker',3,[older],{ticketId:'worker-a'})
    receipt('different-run',4,[older],{runId:'another-run'})
    expect(net(current.id)).toMatchObject({state:'changed',count:1})
    receipt('earlier',1,[{path:'unrelated.md',id:randomUUID()}])
    expect(net(current.id)).toMatchObject({state:'changed',count:1})
    receipt('current',2,[older,current])
    expect(net(current.id,true)).toEqual(missing)
    receipt('current',2,[current,older])
    expect(net(current.id)).toEqual(missing)
    expect(net(current.id,true)).toMatchObject({state:'changed',count:1})
    receipt('current',2,[current])
    receipt('later',5,[older])
    expect(net(current.id)).toEqual(missing)
    expect(net(current.id,true)).toMatchObject({state:'changed',count:1})
    receipt('later',1,[{id:randomUUID()}])
    expect(net(current.id)).toEqual(missing)
    receipt('later',undefined,[older])
    expect(net(current.id,true)).toEqual(missing)
    receipt('later',5,[older],{sequence:'unknown'})
    expect(net(current.id,true)).toEqual(missing)
    receipt('later',1,[older],{id:'lost-origin'})
    expect(net(current.id)).toEqual(missing)
  }finally{await close()}
})

it('rejects interleaved rename and binary edits without changing the meaning of an earlier citation',async()=>{
  const {receipt,patch,net,close}=recordedTurn()
  try{
    const firstEdit=patch('initial',edit(lines,first)),lastEdit=patch('final',edit(first,second))
    receipt('initial',1,[firstEdit])
    receipt('final',3,[lastEdit])
    const rename=patch('middle','diff --git a/file.txt b/new.txt\nsimilarity index 100%\nrename from file.txt\nrename to new.txt\n')
    const binary=patch('middle','diff --git a/file.txt b/file.txt\nBinary files a/file.txt and b/file.txt differ\n')
    for(const item of [rename,binary,{path:rename.path,id:rename.id,hunks:[]}]){
      receipt('middle',2,[item])
      expect(net(lastEdit.id)).toMatchObject({state:'unavailable',reason:'metadata'})
      expect(net(firstEdit.id,true)).toMatchObject({state:'changed',count:1})
    }
    const elsewhere=patch('middle','diff --git a/else.txt b/new.txt\nsimilarity index 100%\nrename from else.txt\nrename to new.txt\n')
    const copy=patch('middle','diff --git a/file.txt b/new.txt\nsimilarity index 100%\ncopy from file.txt\ncopy to new.txt\n')
    for(const item of [elsewhere,copy,{path:elsewhere.path,id:elsewhere.id,hunks:[]}]){
      receipt('middle',2,[item])
      expect(net(lastEdit.id)).toMatchObject({state:'changed',count:2})
    }
    for(const item of [{...binary,id:undefined},{...rename,id:undefined},{path:rename.path,previousPath:rename.previousPath}]){
      receipt('middle',2,[item])
      expect(net(lastEdit.id,true)).toEqual({state:'unavailable',reason:'missing'})
      expect(net(firstEdit.id,true)).toMatchObject({state:'changed',count:1})
    }
  }finally{await close()}
})

it('pages immutable metadata by receipt and file, scopes access, preserves older links and computes only the selected turn',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'roppo-patches-'))
  const h=patchRuntime(dir)
  let server:Awaited<ReturnType<typeof serve>>|undefined
  try{
    server=await serve(h)
    const owner='local-operator'
    const chat=h.chat.create(owner,undefined,'direct')
    const other=h.chat.create(owner,undefined,'direct')
    const run=h.chat.send(chat.id,owner,{text:'change',clientMessageId:randomUUID()}).runId
    const record=(key:string,text:string)=>h.chat.recordWorkerPatch('direct:'+run,key,text)
    record('first',edit(lines,first))
    record('second',edit(first,second))
    record('second',edit(first,second))
    const raw=Array.from({length:90},(_,i)=>edit('before\n','after\n','documents/'+i+'.md')).join('')
    record('multiple',raw)
    const url=(id:string)=>server!.url+'/api/chat/conversations/'+id+'/patches'
    const auth={headers:{authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim()}}
    const get=async(query:string)=>fetch(url(chat.id)+query,auth)
    expect((await fetch(url(chat.id))).status).toBe(401)
    expect((await fetch(url(chat.id),{...auth,method:'POST'})).status).toBe(405)
    expect((await get('?before=-1')).status).toBe(400)
    const results=await get('')
    expect(results.headers.get('cache-control')).toContain('no-store')
    type Page=ReturnType<typeof h.chat.patchHistory>
    const page=await results.json() as Page
    expect(page.items).toHaveLength(64)
    expect(page.items[0]).toMatchObject({path:'documents/89.md',runId:run})
    expect(page.items[0]).not.toHaveProperty('hunks')
    expect(JSON.stringify(page)).not.toContain('+after')
    record('newer',edit('a\n','b\n','latest'))
    const next=await (await get('?before='+page.before)).json() as Page
    expect(next.before).toBeUndefined()
    expect(new Set([...page.items,...next.items].map(x=>x.id)).size).toBe(92)
    expect(next.items).toHaveLength(28)
    const filtered=await (await get('?q=FiLe.TxT&runId='+run)).json() as Page
    expect(filtered.items.map(x=>x.id)).toEqual(next.items.slice(-2).map(x=>x.id))
    const firstItem=filtered.items.at(-1)!
    const latest=filtered.items[0]!
    expect(await (await get('?patchId='+firstItem.id)).json()).toMatchObject({items:[{id:firstItem.id}]})
    expect(await (await get('/'+latest.id)).text()).toBe(edit(first,second))
    const result=await (await get('/'+firstItem.id+'/net')).json()
    expect(result).toMatchObject({count:2,latest:latest.id,state:'changed',added:3,removed:3})
    const quoted=await (await get('/'+firstItem.id+'/net?through=1')).json()
    expect(quoted).toMatchObject({count:1,latest:firstItem.id,state:'changed',text:edit(lines,first),added:1,removed:1})
    expect((await get('/'+firstItem.id+'/net?through=future')).status).toBe(400)
    expect((await fetch(url(other.id)+'/'+firstItem.id+'/net?through=1',auth)).status).toBe(404)
    expect((await fetch(url(other.id)+'/'+firstItem.id+'/net',auth)).status).toBe(404)
    expect((await fetch(url(other.id)+'?patchId='+firstItem.id,auth)).status).toBe(404)
    expect(()=>h.chat.patchHistory(chat.id,'other')).toThrow(/Conversation not found/)
    expect(()=>h.chat.turnPatch(chat.id,'other',firstItem.id)).toThrow(/Conversation not found/)
    const preceding=h.store.get<ChatMessage>('chat-message',firstItem.messageId)!
    h.store.put('chat-message',firstItem.messageId,{...preceding,fileChanges:[{path:firstItem.path,hunks:[]}]})
    expect(await (await get('/'+latest.id+'/net')).json()).toEqual({state:'unavailable',reason:'missing'})
    expect(await (await get('/'+latest.id)).text()).toBe(edit(first,second))
    h.store.put('chat-message',firstItem.messageId,preceding)
    const original=h.memory.cleanup.blocked.bind(h.memory.cleanup)
    const mask=vi.spyOn(h.memory.cleanup,'blocked').mockImplementation((kind,id,value)=>
      kind==='chat-worker-patch'&&id===firstItem.id || original(kind,id,value))
    expect(h.chat.patchHistory(chat.id,owner,{path:'file.txt'}).items).toEqual([latest])
    expect(h.chat.turnPatch(chat.id,owner,latest.id)).toMatchObject({state:'unavailable',reason:'missing'})
    mask.mockRestore()
    h.store.db.prepare("DELETE FROM records WHERE kind='chat-worker-patch' AND id=?").run(firstItem.id)
    expect(h.chat.turnPatch(chat.id,owner,latest.id)).toMatchObject({state:'unavailable',reason:'missing'})
  }finally{
    if(server)await server.shutdown()
    else await h.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
