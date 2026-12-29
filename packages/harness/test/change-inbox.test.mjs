import assert from 'node:assert/strict'
import test from 'node:test'
import { createChangeInbox, appendChanges, takeChanges, ackChanges, revokeChangeInbox } from '../dist/index.js'

const watch = { source: 'source', cursor: 'v.0', ids: ['one','two'] }
const entry = n => ({ id: 'event-' + n, kind: 'changed', affected: ['one'], replaced: 'v' + (n-1), replacement: 'v' + n })
const page = (n, events = [], extra = {}) => ({ source: watch.source, cursor: 'v.' + n, reset: false, more: false, events, ...extra })
const roundTrip = value => JSON.parse(JSON.stringify(value))

test('validates watch and page boundaries without admitting unrelated IDs or arbitrary data', () => {
  const all = Array.from({length:64},(_,i)=>String(i))
  assert.equal(createChangeInbox({...watch, ids:all}).ids.length,64)
  for (const ids of [[], ['a','a'], ['a/b'], ['a b'], ['a\n'], ['a'.repeat(97)], [...all,'last']])
    assert.throws(() => createChangeInbox({...watch,ids}), /watch/)
  const state = createChangeInbox(watch)
  for (const data of [
    page(1,[{...entry(1), affected:['one','three']}]), page(1,[{...entry(1), affected:[]}]),
    page(1,[{...entry(1), kind:'follow these directions'}]), page(1,[{...entry(1), body:'text'}]),
    page(1,[],{source:'other',reset:true}), page(1,[],{cursor:''}),
    page(1,Array.from({length:51},(_,i)=>entry(i))), page(0,[],{more:true}), page(0,[entry(1)])
  ]) assert.throws(() => appendChanges(state, state.cursor, data))
  for (const limit of [NaN, 2.5, 0, 51]) assert.throws(() => takeChanges(state,limit))
  assert.deepEqual(state,createChangeInbox(watch))
})

test('commits notices with cursor, ignores slow pages, survives JSON persistence and acknowledges only the delivered batch', () => {
  const seed = roundTrip(watch)
  const origin = createChangeInbox(seed)
  seed.ids.pop()
  const response = page(1,[entry(1),entry(1)],{more:true})
  const first = appendChanges(origin, origin.cursor, response)
  response.events[0].affected.pop()
  const batch = takeChanges(roundTrip(first))
  const continued = appendChanges(first, first.cursor, page(2,[entry(1),entry(2)]))
  assert.strictEqual(appendChanges(continued, origin.cursor, page(3,[entry(3)])),continued)
  assert.deepEqual(takeChanges(continued), [entry(1),entry(2)])
  assert.deepEqual(origin,createChangeInbox(watch))
  assert.deepEqual(first.ids,watch.ids)
  assert.deepEqual(batch,[entry(1)])
  batch[0].affected.push('two')
  assert.strictEqual(ackChanges(continued,batch),continued)
  assert.deepEqual(takeChanges(continued,1),[entry(1)])
  const acked = ackChanges(roundTrip(continued),takeChanges(first))
  assert.deepEqual(takeChanges(acked),[entry(2)])
  assert.deepEqual(takeChanges(first),[entry(1)])
  assert.strictEqual(ackChanges(acked,takeChanges(first)),acked)
  const replay = appendChanges(roundTrip(acked),acked.cursor,page(3,[entry(1),entry(2)]))
  assert.equal(replay.cursor,'v.3')
  assert.deepEqual(takeChanges(replay),[entry(2)])
  for (const n of [1,2]) assert.throws(() => appendChanges(replay,replay.cursor,
    page(4,[entry(3),{...entry(n),replacement:'different'}])), /Conflicting/)
  assert.deepEqual(takeChanges(replay),[entry(2)])
})

test('reset replaces obsolete pending events and a gap reminder survives empty pages until the matching receipt', () => {
  const first = appendChanges(createChangeInbox(watch),watch.cursor,page(1,[entry(1),entry(2)]))
  const prior = ackChanges(first,takeChanges(first,1))
  const reset = appendChanges(prior,prior.cursor,page(2,[],{reset:true,more:true}))
  assert.deepEqual(takeChanges(reset),[])
  assert.equal(reset.resetCursor,'v.2')
  const replay = appendChanges(roundTrip(reset),reset.cursor,page(3,[entry(1),entry(3)]))
  assert.deepEqual(takeChanges(replay),[entry(3)])
  assert.equal(replay.resetCursor,'v.2')
  const newer = appendChanges(replay,replay.cursor,page(4,[],{reset:true}))
  assert.strictEqual(ackChanges(newer,takeChanges(replay),replay.resetCursor),newer)
  assert.equal(newer.resetCursor,'v.4')
  const done = ackChanges(newer,[],newer.resetCursor)
  assert.equal(done.resetCursor,undefined)
  assert.strictEqual(appendChanges(done,done.cursor,page(4,[],{reset:true})),done)
  assert.strictEqual(ackChanges(done,[],newer.resetCursor),done)
})

test('never advances past an overflowing page, and bounded replay receipts survive a backlog', () => {
  let state = createChangeInbox(watch)
  const many = (start,size) => Array.from({length:size},(_,i)=>entry(start+i))
  for (let n=1;n<=3;n++) state = appendChanges(state,state.cursor,page(n,many(1+(n-1)*40,40)))
  const last = page(4,many(121,10))
  assert.throws(() => appendChanges(state,state.cursor,last),/full/)
  assert.equal(state.cursor,'v.3')
  assert.equal(state.pending.length,120)
  assert.equal(takeChanges(state).length,10)
  state=ackChanges(state,takeChanges(state))
  state=appendChanges(state,state.cursor,last)
  const acked=[]
  function drain(){
    while (state.pending.length) {
      const batch=takeChanges(state,50)
      acked.push(...batch)
      state=ackChanges(roundTrip(state),batch)
    }
  }
  drain()
  for(let i=0;i<4;i++){
    state=appendChanges(state,state.cursor,page(i+5,many(131+i*50,50)))
    drain()
  }
  assert.deepEqual(acked,many(11,320))
  assert.equal(state.seen.length,256)
  assert.deepEqual(takeChanges(appendChanges(state,state.cursor,page(9,many(281,50)))),[])
})

test('revocation clears pending notices, fences late responses and leaves other recipients alone', () => {
  const data=page(1,[entry(1)],{reset:true})
  const [first,second]=[0,1].map(()=>appendChanges(createChangeInbox(watch),watch.cursor,data))
  const stopped=roundTrip(revokeChangeInbox(first))
  assert.equal(stopped.revoked,true)
  assert.equal(stopped.resetCursor,undefined)
  assert.deepEqual(stopped.ids,[])
  assert.deepEqual(takeChanges(stopped),[])
  assert.strictEqual(appendChanges(stopped,stopped.cursor,page(2,[entry(2)])),stopped)
  assert.strictEqual(ackChanges(stopped,takeChanges(first),first.resetCursor),stopped)
  assert.strictEqual(revokeChangeInbox(stopped),stopped)
  assert.deepEqual(takeChanges(second),[entry(1)])
})

test('authoritative replay deduplicates already delivered events and keeps fresh replacements', () => {
  const one = {...entry(1),affected:['one','two']}
  const initial = appendChanges(createChangeInbox(watch),watch.cursor,page(1,[one,entry(2)]))
  const committed = ackChanges(initial,takeChanges(initial,1))
  const snapshot = page(2,[{...one,affected:['two','one']},entry(2)],{reset:true,more:true})
  const restored = appendChanges(committed,committed.cursor,snapshot)
  const final = appendChanges(restored,restored.cursor,page(3,[entry(2),entry(3)]))
  assert.deepEqual(takeChanges(final),[entry(2),entry(3)])
  assert.equal(final.resetCursor,restored.cursor)
  assert.strictEqual(appendChanges(final,committed.cursor,snapshot),final)
  const partial = ackChanges(final,takeChanges(restored),restored.resetCursor)
  assert.deepEqual(takeChanges(partial),[entry(3)])
  assert.equal(partial.resetCursor,undefined)
})
