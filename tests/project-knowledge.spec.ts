import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.ts'
import { projectKnowledge } from '../src/project-knowledge.ts'

let dir:string, db:Store, other:Store
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'roppo-shared-'))
  db=new Store(join(dir,'state.sqlite'))
  other=new Store(join(dir,'state.sqlite'))
})
afterEach(()=>{db.close();other.close();rmSync(dir,{recursive:true,force:true})})

const author={key:'alpha',actor:'submitter',reviewer:false}
const reviewer={...author,actor:'reviewer',reviewer:true}
const member={...author,actor:'reader'}
const sample={
  kind:'experience',title:'重复测量',when:'独立试验并使用相同协议',
  body:'比较同一批次中的成对差值。',exception:'样本不一致时不要配对。',evidence:['report/repeat-2'],
}
type Actor=typeof author
type Receipt={id:string;revision:number;digest:string}
const invoke=(actor:Actor,verb:string,input:object={},store=db):any=>
  projectKnowledge(store,actor,{action:'knowledge_'+verb,...input})
const propose=(extra:object={})=>invoke(author,'propose',{...sample,...extra})
const at=({id,revision}:Receipt)=>({id,revision})
const read=(actor:Actor,v:Receipt,store=db)=>invoke(actor,'read',at(v),store)
const decision=({id,revision,digest}:Receipt)=>({id,revision,digest})
const approve=(v:Receipt,actor=reviewer)=>invoke(actor,'review',{...decision(v),decision:'approve'})
const publish=(v:Receipt)=>approve(read(reviewer,v))
const list=(actor:Actor,args:object={})=>invoke(actor,'list',args).items
const wireBytes=(value:unknown)=>Buffer.byteLength(JSON.stringify({
  success:true,contentItems:[{type:'inputText',text:JSON.stringify(value)}]
}))

it('only publishes explicitly submitted text, with no private lookup or executable payload',()=>{
  db.put('private-methods','submitter',{body:'not for this project'})
  expect(list(member)).toEqual([])
  for(const extra of [{actor:'reviewer'},{reviewer:true},{key:'beta'},{program:'return 1'},{privateId:'submitter'},
    {evidence:[]},{evidence:['请勿分享']},{title:'blank\u0000title'},{body:'private only'},{title:'请保密'},{when:'密码'},{exception:'do not share this'}])
    expect(()=>propose(extra)).toThrow()
  const v=propose({kind:'skill'})
  expect(v.status).toBe('pending')
  expect(list(member)).toEqual([])
  expect(list(author,{view:'mine'})).toMatchObject([{id:v.id,status:'pending',revision:1}])
  expect(list(reviewer,{view:'pending'})).toMatchObject([{kind:'skill'}])
  expect(()=>list(member,{view:'pending'})).toThrow()
  expect(()=>read(member,v)).toThrow()
  expect(()=>invoke(member,'history',{id:v.id})).toThrow()
  expect(()=>invoke(author,'read',{id:v.id})).toThrow()
  expect(read(author,v)).toMatchObject({...sample,kind:'skill',status:'pending'})
  publish(v)
  expect(invoke(member,'read',{id:v.id})).toMatchObject({...sample,kind:'skill',revision:1,status:'published'})
  expect(invoke(member,'list')).toEqual({items:[{...at(v),title:sample.title,kind:'skill',status:'published',when:sample.when}]})
  expect(db.get('private-methods','submitter')).toEqual({body:'not for this project'})
})

it('requires an actual read of this revision by this independent authorized reviewer',()=>{
  const v=propose()
  const alternate={...reviewer,actor:'reviewer-b'}
  const self={...author,reviewer:true}
  expect(()=>approve(v)).toThrow(/Read/)
  read(self,v)
  expect(()=>approve(v,self)).toThrow(/independent/)
  expect(read(reviewer,v,other)).toMatchObject({...sample,digest:v.digest})
  expect(()=>approve(v,alternate)).toThrow(/Read/)
  expect(()=>approve(v,{...reviewer,reviewer:false})).toThrow()
  expect(()=>approve({...v,digest:'a'.repeat(64)})).toThrow(/digest/)
  expect(()=>approve(v,{...reviewer,key:'beta'})).toThrow()
  expect(approve(v)).toMatchObject({status:'published'})
  expect(()=>approve(v)).toThrow()
  expect(list({...member,key:'beta'})).toEqual([])
  expect(()=>read({...member,key:'beta'},v)).toThrow()
})

it('rejects a stale decision across connections and keeps all earlier submissions',()=>{
  const v=propose()
  read(reviewer,v,other)
  const newer=propose({...at(v),body:'changed after review'})
  expect(newer.digest).not.toBe(v.digest)
  expect(()=>approve(v)).toThrow()
  expect(()=>approve(newer)).toThrow()
  expect(()=>propose({...at(v),body:'late edit'})).toThrow(/Stale/)
  expect(()=>propose({...at(newer),kind:'skill'})).toThrow()
  expect(()=>invoke(member,'propose',{...sample,...at(newer)})).toThrow()
  expect(read(author,v)).toMatchObject({body:sample.body,status:'superseded'})
  expect(list(member)).toEqual([])
  const latest=read(reviewer,newer)
  expect(()=>approve({...latest,digest:v.digest})).toThrow()
  approve(latest)
  expect(read(member,newer)).toMatchObject({body:'changed after review',revision:2})
  expect(invoke(author,'history',{id:v.id}).items.map((r:any)=>r.status)).toEqual(['published','superseded'])
})

it('does not leak, overwrite or rank a published method using private pending or rejected content',()=>{
  const first=propose()
  publish(first)
  const draft=propose({...at(first),title:'hidden plan'})
  expect(list(member,{query:'hidden'})).toEqual([])
  expect(list(member,{query:'相同协议'})).toMatchObject([{revision:1}])
  expect(()=>read(member,draft)).toThrow()
  const seen=read(reviewer,draft)
  invoke(reviewer,'review',{...decision(seen),decision:'reject',reason:'Insufficient evidence'})
  expect(invoke(member,'read',{id:first.id})).toMatchObject({revision:1,status:'published'})
  expect(list(reviewer,{view:'pending'})).toEqual([])
  const third=propose({...at(draft),title:'renewed'})
  publish(third)
  expect(()=>read(member,first)).toThrow()
  expect(list(member)).toMatchObject([{title:'renewed',revision:3}])
  const history=invoke(author,'history',{id:first.id,limit:2})
  expect(history).toMatchObject({items:[{status:'published'},{status:'rejected',review:{by:reviewer.actor,reason:'Insufficient evidence'}}],nextOffset:2})
  expect(invoke(author,'history',{id:first.id,offset:history.nextOffset}).items).toMatchObject([{revision:1,status:'superseded'}])
})

it('requires a fresh published read to revoke and never falls back to an older version',()=>{
  const first=propose()
  publish(first)
  const second=propose({...at(first),body:'second version'})
  publish(second)
  const revoke=(actor:Actor)=>invoke(actor,'revoke',decision(second))
  expect(()=>revoke(reviewer)).toThrow(/Read/)
  read(member,second)
  expect(()=>revoke({...member,reviewer:true})).toThrow()
  read(reviewer,second)
  expect(revoke(reviewer)).toMatchObject({status:'revoked'})
  expect(list(member)).toEqual([])
  expect(()=>read(member,second)).toThrow()
  expect(()=>invoke(member,'read',{id:second.id})).toThrow()
  expect(()=>invoke(member,'feedback',{...at(second),outcome:'used'})).toThrow()
  expect(read(author,second).status).toBe('revoked')
  expect(()=>approve(second)).toThrow()
})

it('only records self-reported feedback for inspected effective versions, independently of publication',()=>{
  const v=propose()
  publish(v)
  const send=(outcome:string)=>invoke(member,'feedback',{...at(v),outcome})
  expect(()=>send('used')).toThrow()
  read(member,v)
  expect(send('used')).toMatchObject({outcome:'used'})
  send('harmful')
  expect(db.list('project-knowledge-feedback')).toMatchObject([{actor:'reader',revision:1,outcome:'harmful'}])
  expect(invoke(author,'history',{id:v.id}).items[0].feedback).toEqual({harmful:1})
  expect(list(member)).toMatchObject([{id:v.id,status:'published'}])
  expect(()=>invoke(member,'feedback',{...at(v),outcome:'used',reason:'private only'})).toThrow()
})

it('keeps discovery compact, bounds multibyte pages and does not persist truncated text',()=>{
  expect(()=>propose({body:'验'.repeat(1100)})).toThrow(/3072/)
  expect(list(author,{view:'mine'})).toEqual([])
  const long={when:'检'.repeat(220),body:'正文'.repeat(130)}
  for(let i=1;i<=12;i++){
    const v=propose({...long,title:'Draft '+i})
    expect(wireBytes(read(reviewer,v))).toBeLessThanOrEqual(3072)
    approve(v)
  }
  let offset=0
  const ids=[]
  for(;;){
    const result=invoke(member,'list',{limit:10,query:'draft',offset})
    expect(wireBytes(result)).toBeLessThanOrEqual(3072)
    expect(JSON.stringify(result)).not.toMatch(/正文|digest|exception|evidence/)
    ids.push(...result.items.map((r:any)=>r.id))
    if(!result.nextOffset)break
    expect(result.nextOffset).toBeGreaterThan(offset)
    offset=result.nextOffset
  }
  expect(new Set(ids).size).toBe(12)
  expect(ids).toHaveLength(12)
})

it('reserves enough bytes for a status change at the single-read boundary',()=>{
  const baseline=read(author,propose())
  const room=3072-wireBytes({...baseline,body:'',status:'superseded'})
  const body='验'.repeat(Math.floor(room/3))+'x'.repeat(room%3)
  expect(()=>propose({body:body+'x'})).toThrow(/3072/)
  const v=propose({body})
  publish(v)
  expect(wireBytes(read(member,v))).toBeLessThanOrEqual(3072)
  publish(propose(at(v)))
  expect(wireBytes(read(author,v))).toBe(3072)
})

it('validates the stored material at publication and rolls back a partial write',()=>{
  const v=propose()
  read(reviewer,v)
  const change=db.db.prepare("UPDATE records SET body=json_set(body,'$.material.body',?) WHERE kind='project-knowledge-version'")
  change.run('replacement')
  expect(()=>approve(v)).toThrow()
  expect(list(member)).toEqual([])
  change.run(sample.body)
  db.recordObservers.set('project-knowledge',()=>{throw Error('disk error')})
  expect(()=>approve(v)).toThrow(/disk error/)
  db.recordObservers.delete('project-knowledge')
  expect(read(author,v).status).toBe('pending')
  approve(v)
  expect(list(member)).toMatchObject([{revision:1}])
})

it('deduplicates interrupted submissions per actor and project without treating a receipt as approval',()=>{
  const requestId='request-one'
  const first=propose({requestId})
  publish(first)
  expect(invoke(author,'propose',{...sample,requestId},other)).toEqual(first)
  expect(()=>propose({requestId,title:'new title'})).toThrow(/Request ID/)
  expect(list(member)).toMatchObject([{revision:1,status:'published'}])
  const second=invoke(member,'propose',{...sample,requestId})
  expect(second.id).not.toEqual(first.id)
  const third=invoke({...author,key:'beta'},'propose',{...sample,requestId})
  expect(third.id).not.toEqual(first.id)
  expect(list(reviewer,{view:'pending'})).toMatchObject([{id:second.id}])
})

it('opens only unique published matches, returning small choices for misses and ambiguity',()=>{
  const find=(query:string)=>invoke(member,'read',{query})
  const a=propose()
  expect(find('重复')).toEqual({items:[],publishedEmpty:true})
  expect(()=>invoke(member,'read',{})).toThrow()
  expect(()=>invoke(member,'read',{query:'重复',revision:1})).toThrow()
  expect(()=>invoke(member,'read',{query:'重复',id:a.id})).toThrow()
  publish(a)
  propose({...at(a),title:'秘密草稿'})
  expect(find('重复')).toMatchObject({...at(a),...sample})
  expect(invoke(member,'feedback',{...at(a),outcome:'used'})).toMatchObject({outcome:'used'})
  const miss=find('秘密')
  expect(miss).toMatchObject({noMatch:true,choices:[{id:a.id}]})
  expect(JSON.stringify(miss)).not.toContain('秘密')
  for(let i=0;i<5;i++)publish(propose({title:'重复'+i,when:'长'.repeat(230)}))
  const multi=find('重复')
  expect(multi.items.length).toBeGreaterThan(1)
  expect(multi.nextOffset).toBe(multi.items.length)
  expect(JSON.stringify(multi)).not.toContain(sample.body)
  expect(wireBytes(find('不存在'))).toBeLessThanOrEqual(3072)
})
