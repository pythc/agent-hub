import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createSharedTask, sharedTaskInput, sharedTaskPatch, updateSharedTask } from '../dist/index.js'

const one={actor:'a',at:123}
const two={actor:'b',at:456}
const fresh=()=>createSharedTask(randomUUID(),{title:'Investigate',links:['a.md']},one)
test('host identity and version are separate from task edits',()=>{
  const id=randomUUID()
  const input=sharedTaskInput.parse({action:'task_update',id,revision:2,links:[],status:null,requestId:'req'})
  assert.deepEqual(sharedTaskPatch(input),{links:[],status:null})
  for(const field of ['actor','at','project','from','key','reviewer','changed'])
    assert.equal(sharedTaskInput.safeParse({...input,[field]:'spoof'}).success,false)
  for(const fields of [{revision:0},{revision:1.5},{revision:Infinity},{links:['same','same']},{links:Array(17).fill('same')},{body:'x'.repeat(2401)}])
    assert.equal(sharedTaskInput.safeParse({...input,...fields}).success,false)
  assert.throws(()=>sharedTaskInput.parse({action:'task_read',id,revision:1,conflict:randomUUID()}))
})

test('updates are immutable, change only named fields and detect A to B to A edits',()=>{
  const original=fresh(),before=structuredClone(original)
  const newLinks=['b.md']
  const first=updateSharedTask(original,1,{title:'Edited',links:newLinks},two).version
  newLinks.push('post-edit')
  assert.deepEqual(original,before)
  assert.deepEqual(first.data.links,['b.md'])
  const head=updateSharedTask(first,2,{title:'Investigate'},one).version
  const result=updateSharedTask(head,1,{title:'Proposal'},two)
  assert.deepEqual(result.fields,['title'])
  assert.deepEqual(result.changed,['title','links'])
  assert.equal(result.revision,3)
  assert.equal(head.changed.title.actor,'a')
  assert.equal(head.changed.links.actor,'b')
  assert.equal(head.data.title,'Investigate')
})

test('a disjoint stale edit is explicit and a no-op never bumps the head',()=>{
  const head=updateSharedTask(fresh(),1,{assignee:'c'},two).version
  const result=updateSharedTask(head,1,{status:'ready'},one)
  assert.equal(result.kind,'conflict')
  assert.deepEqual(result.fields,[])
  assert.deepEqual(result.changed,['assignee'])
  assert.deepEqual(result.patch,{status:'ready'})
  assert.equal(updateSharedTask(head,2,{links:['a.md']},one).kind,'unchanged')
  assert.throws(()=>updateSharedTask(head,3,{body:'future'},one),/revision/)
  assert.throws(()=>updateSharedTask(head,2,{},one),/change/)
})

test('branches pin exact source metadata and start independently',()=>{
  const first=fresh(),from={id:first.id,revision:first.revision,conflict:randomUUID()}
  const child=createSharedTask(randomUUID(),first.data,two,from)
  assert.notEqual(child.id,first.id)
  assert.deepEqual(child.from,from)
  assert.equal(child.revision,1)
  assert.equal(child.changed.title.actor,two.actor)
  assert.notStrictEqual(child.data.links,first.data.links)
})
