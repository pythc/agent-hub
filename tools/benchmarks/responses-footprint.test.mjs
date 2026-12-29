import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createResponsesFootprint } from './responses-footprint.mjs'

const user = { role: 'user', content: '请核对 🧪' }
const marker = { role: 'developer', content: 'Earlier steps in this assignment are retained. 123' }
const answer = { type: 'function_call_output', call_id: 'a', output: [{type:'input_text', text:'1'}] }
const recall = { type: 'function', name: 'backend_recall' }
const size = item => Buffer.byteLength(JSON.stringify(item))

test('empty, append, retry, trim, replace, reattach and reset', () => {
  const { observe, reset } = createResponsesFootprint()
  const check = (input, common, n) => {
    const x = observe({input})
    assert.equal(x.sharedItems, common)
    assert.equal(x.previousItems, n)
    assert.equal(x.itemBytes, input.reduce((k,i)=>k+size(i),0))
    assert.equal(x.sharedBytes, input.slice(0,common).reduce((k,i)=>k+size(i),0))
    return x
  }
  const initial = check([],0,null)
  assert.equal(initial.previousBytes,null)
  assert.equal(initial.markerChanged,null)
  assert.equal(initial.modelChanged,null)
  assert(!initial.trailingUser)
  assert(check([user],0,0).trailingUser)
  check([user,answer],1,1)
  check([user,answer],2,2)
  check([user],1,2)
  check([answer],0,1)
  check([user,answer],0,1)
  reset()
  check([user],0,null)
})

test('identical suffix cannot extend a prefix across the first change', () => {
  const { observe } = createResponsesFootprint()
  observe({input:[user,answer,answer]})
  const r = observe({input:[user,user,answer]})
  assert.equal(r.sharedItems,1)
  assert.equal(r.previousBytes,size(user)+2*size(answer))
})

test('history references and namespace recall are separate signals', () => {
  const { observe } = createResponsesFootprint()
  assert(!observe({input:[{...marker,role:'user'}]}).hasWindowMarker)
  const a = observe({input:[user,marker],tools:[{type:'namespace',tools:[recall]}]})
  assert(a.recallOffered && a.hasWindowMarker && a.markerChanged)
  const b = observe({input:[user,marker,answer],tools:[recall]})
  assert(b.recallOffered && b.hasWindowMarker && !b.markerChanged && b.toolsChanged)
  assert(observe({input:[user,{...marker,content:marker.content+' 2'}]}).markerChanged)
  const d = observe({input:[user]})
  assert(!d.hasWindowMarker && d.markerChanged && !d.recallOffered)
})

test('per-stream isolation, immutable results and value snapshots', () => {
  const a = createResponsesFootprint(), b = createResponsesFootprint()
  const r = {input:[structuredClone(user)],model:'model-1',instructions:'abc',prompt_cache_key:'s1'}
  const frozen = a.observe(r)
  assert(Object.isFrozen(frozen))
  assert.equal(frozen.cacheKeyChanged,null)
  assert.equal(b.observe(r).previousItems,null)
  r.input[0].content='another'
  const x=a.observe(r)
  assert.equal(x.sharedItems,0)
  assert(!x.instructionsChanged && !x.cacheKeyChanged && !x.modelChanged && !x.toolsChanged)
  const y=b.observe({...r,model:'model-2',instructions:'other',prompt_cache_key:'s2'})
  assert(y.instructionsChanged && y.modelChanged && y.cacheKeyChanged && y.cacheKeyPresent)
  const z=b.observe({input:[]})
  assert(z.cacheKeyChanged && !z.cacheKeyPresent)
  assert.equal(a.observe(r).sharedItems,1)
})

test('only counts and flags are exported, including for opaque payloads', () => {
  const { observe } = createResponsesFootprint()
  const body = {input:[user,{type:'reasoning',encrypted_content:'dummy-content'}],
    tools:[{type:'function',name:'private_name'}],model:'m1',instructions:'never return me',prompt_cache_key:'private'}
  const before = structuredClone(body)
  for (const r of [observe(body), observe(body)]) {
    for (const v of Object.values(r)) assert(v === null || typeof v === 'boolean' || (Number.isInteger(v) && v >= 0))
    assert.equal(r.instructionBytes,size(body.instructions))
    assert.equal(r.toolBytes,size(body.tools))
  }
  assert.deepEqual(body,before)
})

test('invalid input never advances state', () => {
  const { observe } = createResponsesFootprint()
  observe({input:[user]})
  for (const r of [null, {}, {input:'text'}, {input:[],tools:null},{input:[undefined]}]) {
    assert.throws(()=>observe(r),TypeError)
  }
  assert.equal(observe({input:[user]}).sharedItems,1)
})

test('deterministic sequences agree with a direct byte and item comparison', () => {
  const { observe } = createResponsesFootprint()
  const pool = [user,answer,marker,{role:'developer',content:[{type:'input_text',text:'e\u0301'}]},'']
  let last=[],state=178
  const rnd = n => {state=(Math.imul(1664525,state)+1013904223)>>>0;return state%n}
  for(let i=0;i<400;i++){
    const input=last.slice(0,rnd(last.length+1)).concat(Array.from({length:rnd(6)},()=>pool[rnd(pool.length)]))
    const x=observe({input:structuredClone(input)})
    let same=0
    while(same<last.length && same<input.length && JSON.stringify(last[same])===JSON.stringify(input[same]))same++
    assert.equal(x.sharedItems,same)
    assert.equal(x.sharedBytes,last.slice(0,same).reduce((s,r)=>s+size(r),0))
    last=input
  }
})
