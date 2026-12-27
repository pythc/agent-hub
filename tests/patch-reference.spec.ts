import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '../src/chat.ts'
import { patchReferenceStatus, referenceQuery } from '../src/chat-patch-reference.ts'
import { configSchema } from '../src/config.ts'
import { mapReferenceLine } from '../src/patch-reference.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import { splitWorkerPatch } from '../src/worker-patch.ts'

const change=(body:string,hash='1234567..2345678',path='a.txt')=>
  'diff --git a/'+path+' b/'+path+'\n'+(hash?'index '+hash+' 100644\n':'')+'--- a/'+path+'\n+++ b/'+path+'\n'+body
const first=change('@@ -1,3 +1,3 @@\n start\n-before\n+quoted\n last\n')
const second=change('@@ -1,3 +1,3 @@\n start\n-quoted\n+middle\n last\n','2345678..3456789')
const third=change('@@ -1,3 +1,4 @@\n+heading\n start\n-middle\n+final\n last\n','3456789..4567890')
const coordinate={hunk:0,line:{side:'next',number:2}} as const
const raw={kind:'edit',hunk:0,side:'next',line:2} as const
const net={...raw,kind:'net'} as const
const target={hunk:0,line:{side:'next',number:3}}

it('tracks one-to-one changes and context through insertions, deletion offsets and distinct hunk boundaries',()=>{
  expect(mapReferenceLine(first,first,[second,third],third,coordinate)).toEqual({outcome:'edited',position:target})
  const prepend=change('@@ -0,0 +1,2 @@\n+a\n+b\n','2345678..3456789')
  const remove=change('@@ -1,2 +1 @@\n-a\n b\n@@ -4 +3 @@\n-quoted\n+final\n','3456789..4567890')
  expect(mapReferenceLine(first,first,[prepend,remove],remove,coordinate))
    .toEqual({outcome:'edited',position:{...target,hunk:1}})
  const prior={hunk:0,line:{side:'old',number:1}} as const
  expect(mapReferenceLine(first,first,[second],second,prior))
    .toMatchObject({outcome:'same',position:{line:{side:'next',number:1}}})
})

it('never searches for a familiar line or guesses its position after a rewrite or a gap',()=>{
  const move=(text:string)=>mapReferenceLine(first,first,[text],text,coordinate)
  expect(move(change('@@ -2,2 +2,2 @@\n-quoted\n-last\n+last\n+quoted\n','2345678..3456789')))
    .toEqual({outcome:'rewritten'})
  expect(move(change('@@ -2 +1,0 @@\n-quoted\n','2345678..3456789'))).toEqual({outcome:'removed'})
  expect(move(change('@@ -2 +2 @@\n-wrong\n+quoted\n'))).toEqual({outcome:'gap'})
  expect(move(second.replace('2345678','7654321'))).toEqual({outcome:'gap'})
  expect(move(change('@@ -10 +10 @@\n-old\n+quoted\n','2345678..3456789'))).toEqual({outcome:'outside'})
  expect(move(change('@@ -10 +10 @@\n-old\n+quoted\n',''))).toEqual({outcome:'gap'})
  expect(move(second.replace('@@ -1,3','@@ -1,4'))).toEqual({outcome:'gap'})
  expect(mapReferenceLine(first,first,[second],second,{hunk:0,line:{side:'old',number:2}})).toEqual({outcome:'old'})
  expect(mapReferenceLine(first,first,[second],second,{hunk:9,line:coordinate.line})).toEqual({outcome:'gap'})
})

function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'roppo-patch-reference-')),owner='local-operator'
  const host=new Runtime(configSchema.parse({
    stateDir:join(dir,'state'),port:0,work:{sandboxDriver:'disabled'},
    execution:{router:{mode:'assessment'},workers:[]},
    sources:[{id:'local',kind:'local',cwd:dir,allowedActors:['operator']}],
  }),{model:{async run(){return {threadId:randomUUID(),turnId:randomUUID(),text:'done'}}}})
  const conversation=host.chat.create(owner,undefined,'direct').id
  let seq=0
  function record(raw:string,options:{run?:string;ticket?:string;legacy?:boolean;missing?:boolean;root?:string}={}){
    const runId=options.run??'example',ticketId=options.ticket??'direct:'+runId
    const messageId=randomUUID()
    const fileChanges=splitWorkerPatch(raw).map(({file,raw:text})=>{
      const id=randomUUID(),path=options.root?join(options.root,file.path):file.path
      host.store.put('chat-worker-patch',id,{id,conversationId:conversation,ticketId,messageId,path,text})
      const previousPath=options.root&&file.previousPath?join(options.root,file.previousPath):file.previousPath
      return {...(options.legacy?{hunks:[]}:{...file,previousPath}),path,id:options.missing?undefined:id}
    })
    host.store.put('chat-message',messageId,{id:messageId,conversationId:conversation,runId,ticketId:options.ticket,
      fileChanges,sequence:++seq,role:'assistant',createdAt:12,status:'complete',text:''})
    return fileChanges[0]!.id!
  }
  const follow=(id:string,input:ReturnType<typeof referenceQuery.parse>=raw)=>
    patchReferenceStatus(host,conversation,owner,id,input)
  async function close(server?:Awaited<ReturnType<typeof serve>>){
    if(server)await server.shutdown()
    else await host.close()
    rmSync(dir,{recursive:true,force:true})
  }
  return {host,conversation,owner,record,follow,close}
}

it('finds the true successor across history pages, tied times and different turns without mixing workers',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    record(second,{ticket:'worker-task'})
    record(change('@@ -1 +1 @@\n-x\n+y\n','','elsewhere'))
    expect(follow(original)).toEqual({state:'current'})
    record(second)
    const latest=record(third)
    record(Array.from({length:75},(_,i)=>change('@@ -1 +1 @@\n-x\n+y\n','','other-'+i)).join(''))
    expect(follow(original)).toEqual({state:'updated',outcome:'edited',latest:{patchId:latest,net:false,position:target}})
    expect(follow(original,net)).toEqual({state:'updated',outcome:'edited',latest:{patchId:latest,net:true,position:target}})
    const next=record(change('@@ -3 +3 @@\n-final\n+later\n','4567890..5678901'),{run:'two'})
    expect(follow(original,net)).toMatchObject({latest:{patchId:next,net:false,position:target}})
    expect(follow(next)).toEqual({state:'current'})
  }finally{await close()}
})

it('uses a verified net hunk when the last raw edit omitted the still-present line',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    const latest=record(change('@@ -20 +20 @@\n-x\n+y\n','2345678..3456789'))
    expect(follow(original)).toMatchObject({outcome:'same',latest:{patchId:latest,net:true,position:coordinate}})
  }finally{await close()}
})

it('follows explicit renames in order, ignores replacements at the source and ends identity on deletion',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first,{root:'/extra'})
    const renamed=record('diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n',
      {legacy:true,root:'/extra'})
    expect(follow(original)).toMatchObject({outcome:'outside',renamedTo:'/extra/b.txt',latest:{patchId:renamed}})
    record(second,{root:'/extra'})
    const latest=record(second.replaceAll('a.txt','b.txt'),{root:'/extra'})
    expect(follow(original)).toMatchObject({outcome:'edited',latest:{patchId:latest,net:false,position:coordinate}})
    const removed=record('diff --git a/b.txt b/b.txt\ndeleted file mode 100644\n--- a/b.txt\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-start\n-middle\n-last\n',{root:'/extra'})
    record(second.replaceAll('a.txt','b.txt'),{root:'/extra'})
    expect(follow(original)).toEqual({state:'updated',outcome:'deleted',renamedTo:'/extra/b.txt',latest:{patchId:removed,net:false}})
  }finally{await close()}
})

it('distinguishes a full revert, missing evidence and a hidden update from the original position',async()=>{
  const {host,record,follow,close}=fixture()
  try{
    const original=record(first)
    const reverted=record(change('@@ -1,3 +1,3 @@\n start\n-quoted\n+before\n last\n','2345678..1234567'))
    for(const mode of [raw,net]){
      expect(follow(original,mode)).toMatchObject({state:'updated',outcome:'reverted',latest:{patchId:reverted,net:false}})
    }
    const blocked=host.memory.cleanup.blocked.bind(host.memory.cleanup)
    const mask=vi.spyOn(host.memory.cleanup,'blocked').mockImplementation((kind,id,value)=>
      kind==='chat-worker-patch'&&id===reverted||blocked(kind,id,value))
    expect(follow(original)).toEqual({state:'unavailable',reason:'missing'})
    mask.mockRestore()
    record(first,{missing:true})
    expect(follow(original)).toEqual({state:'unavailable',reason:'missing'})
  }finally{await close()}
})

it('starts in the exact quoted aggregate, even when that line is absent from the underlying latest patch',async()=>{
  const {record,follow,close}=fixture()
  try{
    record(first)
    const quoted=record(change('@@ -20 +20 @@\n-x\n+y\n','2345678..3456789'))
    const latest=record(third.replace('-middle','-quoted'))
    expect(follow(quoted,raw)).toMatchObject({outcome:'gap',latest:{patchId:latest,net:false}})
    expect(follow(quoted,net)).toMatchObject({outcome:'edited',latest:{patchId:latest,net:true,position:target}})
    expect(follow(quoted,{kind:'edit',hunk:0})).toEqual({state:'updated',outcome:'version',latest:{patchId:latest,net:false}})
  }finally{await close()}
})

it('does not highlight unrelated edits when only the quoted line was restored',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    const latest=record(change('@@ -1,3 +1,4 @@\n+heading\n start\n-quoted\n+before\n last\n','2345678..5678901'))
    for(const mode of [raw,net])
      expect(follow(original,mode)).toEqual({state:'updated',outcome:'lineReverted',latest:{patchId:latest,net:false}})
  }finally{await close()}
})

it('stops at replacement, a binary edit, or an incomplete net source without emitting a line',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    const binary=record('diff --git a/a.txt b/a.txt\nindex 2345678..5678901 100644\nBinary files a/a.txt and b/a.txt differ\n')
    expect(follow(original)).toEqual({state:'updated',outcome:'binary',latest:{patchId:binary,net:false}})
    const deleted=record('diff --git a/file b/file\ndeleted file mode 100644\n--- a/file\n+++ /dev/null\n@@ -1 +0,0 @@\n-quoted\n')
    const replacement=record(change('@@ -1 +1 @@\n-quoted\n+middle\n','','file'))
    expect(follow(deleted,{kind:'edit',hunk:0,side:'old',line:1}))
      .toEqual({state:'updated',outcome:'replaced',latest:{patchId:replacement,net:false}})
    record(first,{missing:true,run:'incomplete'})
    const incomplete=record(second,{run:'incomplete'})
    expect(follow(incomplete,net)).toEqual({state:'unavailable',reason:'missing'})
    expect(follow(incomplete)).toEqual({state:'current'})
  }finally{await close()}
})

it('matches only the exact sequence of explicit renames across roots and ignores unrelated copies',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first,{root:'/extra'})
    const rename=(from:string,to:string)=>
      'diff --git a/'+from+' b/'+to+'\nsimilarity index 100%\nrename from '+from+'\nrename to '+to+'\n'
    record(rename('a.txt','b.txt'),{root:'/other'})
    record(rename('a.txt','unrelated.txt').replaceAll('rename ','copy '),{root:'/extra'})
    expect(follow(original)).toEqual({state:'current'})
    record(rename('a.txt','b.txt'),{root:'/extra'})
    record(rename('b.txt','c.txt'),{root:'/extra'})
    const latest=record(second.replaceAll('a.txt','c.txt'),{root:'/extra'})
    expect(follow(original)).toEqual({state:'updated',outcome:'edited',renamedTo:'/extra/c.txt',
      latest:{patchId:latest,net:false,position:coordinate}})
  }finally{await close()}
})

it('falls back to the new raw edit if the latest net no longer displays a cited context line',async()=>{
  const {record,follow,close}=fixture()
  try{
    const unchanged=' two\n three\n four\n five\n six\n seven\n'
    const original=record(change('@@ -1,8 +1,8 @@\n-before\n+quoted\n'+unchanged+' last\n'))
    const latest=record(change('@@ -1,8 +1,8 @@\n-quoted\n+before\n'+unchanged+'-last\n+new last\n','2345678..4567890'))
    expect(follow(original,net)).toEqual({state:'updated',outcome:'same',latest:{patchId:latest,net:false,position:coordinate}})
  }finally{await close()}
})

it('does not step over receipts lacking an identifiable run or sequence',async()=>{
  for(const field of ['runId','sequence']){
    const {host,owner,conversation,record,follow,close}=fixture()
    try{
      const original=record(first),later=record(second)
      const key=host.chat.workerPatch(conversation,owner,later).messageId
      const message=host.store.get<ChatMessage>('chat-message',key)!
      host.store.put('chat-message',key,{...message,[field]:undefined})
      expect(follow(original)).toEqual({state:'unavailable',reason:'missing'})
    }finally{await close()}
  }
})

it('bounds work for a long history even if every subsequent entry is in the same receipt',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    record(second.repeat(100))
    expect(follow(original)).toEqual({state:'unavailable',reason:'large'})
  }finally{await close()}
})

it('preserves a quoted span across revisions and never highlights its endpoints alone after an intervening edit',async()=>{
  const {record,follow,close}=fixture()
  try{
    const original=record(first)
    const range={...net,line:1,end:3}
    expect(follow(original,range)).toEqual({state:'current'})
    expect(follow(original,{...range,end:4})).toEqual({state:'unavailable',reason:'range'})
    record(second)
    const latest=record(third)
    for(const kind of ['edit','net'] as const){
      expect(follow(original,{...range,kind})).toMatchObject({state:'updated',outcome:'edited',
        latest:{patchId:latest,net:kind==='net',position:{hunk:0,line:{side:'next',number:2,end:4}}}})
    }
    const changed=record(change('@@ -2,3 +2,4 @@\n start\n+unrelated\n final\n last\n','4567890..5678901'))
    expect(follow(original,range)).toEqual({state:'updated',outcome:'separated',latest:{patchId:changed,net:true}})
  }finally{await close()}
})

it('requires ownership, accepts only coordinates, and never returns patch content from the reference lookup',async()=>{
  const {host,conversation,owner,record,close}=fixture()
  let server:Awaited<ReturnType<typeof serve>>|undefined
  try{
    server=await serve(host)
    const original=record(first+second)
    const other=host.chat.create(owner,undefined,'direct').id
    const url=(id:string)=>server!.url+'/api/chat/conversations/'+id+'/patches/'+original+'/reference'
    const auth={headers:{authorization:'Bearer '+readFileSync(server.tokenPath,'utf8').trim()}}
    const endpoint=url(conversation)+'?kind=edit&hunk=0&line=2&side=next'
    expect((await fetch(endpoint)).status).toBe(401)
    expect((await fetch(endpoint,{...auth,method:'POST'})).status).toBe(405)
    expect((await fetch(url(other)+'?kind=edit',auth)).status).toBe(404)
    for(const bad of ['kind=edit&line=1','kind=net&side=next&line=1','kind=net&hunk=-1','kind=edit&path=x']){
      expect((await fetch(url(conversation)+'?'+bad,auth)).status).toBe(400)
    }
    for(const bad of ['1','2','3.5','-3','10&path=x'])
      expect((await fetch(endpoint+'&end='+bad,auth)).status).toBe(400)
    const range=await fetch(endpoint+'&end=3',auth)
    expect(await range.json()).toMatchObject({state:'updated',latest:{position:{hunk:0,line:{side:'next',number:2,end:3}}}})
    expect(await (await fetch(endpoint+'&end=4',auth)).json()).toEqual({state:'unavailable',reason:'range'})
    const response=await fetch(endpoint,auth)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const status=await response.json()
    expect(status).toMatchObject({state:'updated',outcome:'edited',latest:{position:coordinate}})
    expect(JSON.stringify(status)).not.toMatch(/(?:quoted|middle|before)/)
  }finally{await close(server)}
})
