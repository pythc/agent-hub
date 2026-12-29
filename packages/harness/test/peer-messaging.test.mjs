import assert from 'node:assert/strict'
import test from 'node:test'
import { PeerInbox, PeerTeam } from '../dist/index.js'

function team() {
  let stored
  const room = new PeerTeam({read: () => structuredClone(stored), write: value => {stored = value}, atomic: fn => fn()})
  for (const [id, parent] of [['a', 'lead'], ['b', 'lead'], ['c', 'other']]) {
    room.record({id, parent, activation: id + '0', state: 'running'})
  }
  return room
}

test('retains one open question, accepts a causal reply during recovery, and fences stopped participants', () => {
  const room = team()
  const q = {id: 'question', from: 'a', to: 'b', text: 'What changed?', question: true}
  assert.throws(() => room.send({...q, to: 'c'}))
  assert.throws(() => room.send({...q, to: '__proto__'}))
  assert.throws(() => room.send({...q, replyTo: 'x'}))
  const first = room.send(q)
  assert.equal(room.send({...q, id: 'again'}).id, first.id)
  assert.equal(room.pending('b')[0].sourceActivation, 'a0')
  room.transition([q.id], 'queued', 'entered')
  room.record({id: 'a', parent: 'lead', activation: 'a0', state: 'interrupted'})
  assert.throws(() => room.send({id:'unsolicited', from:'b', to:'a', text:'wake up'}))
  room.send({id:'answer', from:'b', to:'a', text:'version 2', replyTo:q.id})
  assert.deepEqual(room.waiting('a'), [])
  assert.equal(room.pending('a').length, 1)
  room.record({id:'a', parent:'lead', activation:'a0', state:'stopped'})
  room.cancel('a')
  assert.deepEqual(room.pending('a'), [])
  assert.throws(() => room.send({...q, id:'after-stop'}))
})

test('uncertain native admission stays held; an explicit closed turn falls back to next input', async () => {
  const room = team()
  const inbox = new PeerInbox(room, 'b', async () => {})
  room.send({id:'held', from:'a', to:'b', text:'not for the board', question:true})
  const attempt = Promise.withResolvers()
  inbox.live({async peerNote(){attempt.resolve(); throw Error('lost acknowledgement')}})
  await attempt.promise
  await inbox.finish()
  assert.equal(room.needsAttention('a'), true)
  assert.equal(room.pending('b').length, 0)
  assert.equal(room.board().members.find(m=>m.id==='a').blocked, true)
  assert.ok(!JSON.stringify(room.board()).includes('not for the board'))
  const previous = room.revision
  room.send({id:'fallback', from:'a', to:'b', text:'next step'})
  const closed = Promise.withResolvers()
  inbox.live({async peerNote(){closed.resolve();throw Error('This API turn no longer accepts input')}})
  await closed.promise
  await inbox.finish()
  assert.deepEqual((await inbox.prepare()).map(l=>l.id), ['fallback'])
  assert.deepEqual(room.board(previous).members.map(m=>m.id).sort(), ['a','b'])
})

test('pins a queued letter to the activation that actually admits it, including after a wake', () => {
  const room = team()
  room.send({id:'q',from:'a',to:'b',text:'question',question:true})
  const queued = room.pending('b')[0]
  assert.equal(queued.targetActivation,'b0')
  assert.equal(typeof queued.sentAt,'number')
  room.record({id:'b',parent:'lead',activation:'b1',state:'running'})
  room.transition(['q'],'queued','entering')
  room.transition(['q'],'entering','entered')
  const admitted = room.due('b')[0]
  assert.equal(admitted.targetActivation,'b1')
  assert.equal(admitted.sourceActivation,'a0')
  assert.equal(admitted.sentAt,queued.sentAt)
  assert.equal(typeof admitted.deliveredAt,'number')
})

test('rechecks permission at consumption and refuses a saturated mailbox', async () => {
  const room = team()
  for(let i=0;i<8;i++)room.send({id:String(i),from:'a',to:'b',text:'restricted'})
  assert.throws(()=>room.send({id:'extra',from:'a',to:'b',text:'ninth'}), /budget/)
  const inbox = new PeerInbox(room,'b',async()=>{throw Error('connector revoked')})
  assert.deepEqual(await inbox.prepare(),[])
  assert.equal(room.pending('b').length,0)
  assert.equal(room.needsAttention('b'),true)
})

test('steer-only transports retain peer input for a boundary and never preempt the recipient',async()=>{
  const room=team(),inbox=new PeerInbox(room,'b',async()=>{})
  let steers=0
  inbox.live({async steer(){steers++}})
  for(const id of ['x','y'])room.send({id,from:'a',to:'b',text:id})
  inbox.notify()
  await inbox.finish()
  assert.equal(steers,0)
  const restored=new PeerInbox(room,'b',async()=>{})
  const pulls=await Promise.all([restored.take(),restored.take()])
  assert.equal(pulls.filter(Boolean).length,1)
  const entry=pulls.find(Boolean)
  assert.deepEqual(JSON.parse(entry.text).messages.map(m=>m.text),['x','y'])
  assert.equal(room.entering('b').length,2)
  entry.ack();entry.ack()
  assert.equal(room.entering('b').length,0)
  assert.equal(await restored.take(),undefined)
})

test('a cancelled or revoked peer letter is never admitted after async authorization',async()=>{
  for(const mode of ['cancel','revoke']){
    const room=team()
    const inbox=new PeerInbox(room,'b',async()=>{
      if(mode==='cancel')room.cancel('b')
      else throw Error('revoked')
    })
    room.send({id:'m',from:'a',to:'b',text:'private'})
    assert.equal(await inbox.take(),undefined)
    assert.deepEqual(room.entering('b'),[])
    assert.equal(room.needsAttention('a'),mode==='revoke')
  }
})

test('ordinary mail remains queued without waking a completed recipient',()=>{
  const room=team()
  room.record({id:'b',parent:'lead',activation:'b0',state:'completed'})
  const note={id:'n',from:'a',to:'b',text:'FYI'}
  assert.equal(room.send(note).state,'queued')
  assert.equal(room.pending('b').length,1)
  assert.equal(room.member('b').state,'completed')
  assert.equal(room.send({...note,id:'q',question:true}).state,'queued')
})

test('a replaced recipient cannot admit the new activation’s pending mail',async()=>{
  const room=team()
  room.send({id:'m',from:'a',to:'b',text:'older evidence'})
  const old=new PeerInbox(room,'b',async()=>{room.record({id:'b',parent:'lead',activation:'b1',state:'running'})})
  assert.equal(await old.take(),undefined)
  assert.equal(room.pending('b').length,1)
  const next=new PeerInbox(room,'b',async()=>{})
  const batch=await next.take()
  assert.equal(room.entering('b')[0].targetActivation,'b1')
  batch.ack()
})

test('pins an explicit file offer to the acknowledged peer activations and suppresses unacknowledged reuse',async()=>{
  const room=team()
  const fileOffer={sourceJob:'a0',targetJob:'b0',snapshot:3,version:'v3'}
  const letter={from:'a',to:'b',id:'send',text:'available',fileOffer}
  for (const bad of [{targetJob:'b1'},{sourceJob:'c0'},{snapshot:0},{version:''}])
    assert.throws(()=>room.send({...letter,fileOffer:{...fileOffer,...bad}}))
  const receipt=room.send(letter)
  assert.deepEqual(receipt,room.send(letter))
  assert.throws(()=>room.send({...letter,fileOffer:undefined}))
  assert.throws(()=>room.send({...letter,fileOffer:{...fileOffer,snapshot:2}}))
  const read=()=>room.receivedFileVersion('a0','b0',3)
  assert.equal(read(),undefined)
  const inbox=new PeerInbox(room,'b',async()=>{})
  const messages=await inbox.take()
  assert.deepEqual(messages.payload.messages,[{from:'a',id:'send',text:'available',files:{id:'a0',snapshot:3}}])
  assert.equal(read(),undefined)
  messages.ack()
  assert.equal(read(),'v3')
  assert.equal(room.receivedFileVersion('a0','c0',3),undefined)
  assert.equal(room.receivedFileVersion('a0','b0',2),undefined)
  room.send({...letter,id:'queued'})
  room.record({id:'b',activation:'b1',parent:'lead',state:'running'})
  assert.equal(read(),undefined)
  assert.equal(room.receivedFileVersion('a0','b1',3),undefined)
  assert.equal((await inbox.take()),undefined)
  assert.equal(room.needsAttention('a'),true)
  assert.throws(()=>room.send({...letter,id:'new'}))
})
test('held or cancelled offers grant no file access, even if the receiver knows the job ID',async()=>{
  const room=team()
  const fileOffer={sourceJob:'a0',targetJob:'b0',snapshot:2,version:'v2'}
  const letter={from:'a',to:'b',id:'a1',text:'look here',fileOffer}
  room.send(letter)
  const inbox=new PeerInbox(room,'b',async()=>{throw Error('Not authorized')})
  assert.equal(await inbox.take(),undefined)
  assert.equal(room.receivedFileVersion('a0','b0',2),undefined)
  room.send({...letter,id:'a2'})
  const allowed=new PeerInbox(room,'b',async()=>{})
  const token=await allowed.take()
  room.record({id:'a',activation:'another',parent:'lead',state:'running'})
  token.ack()
  assert.equal(room.receivedFileVersion('a0','b0',2),undefined)
  assert.equal(room.receivedFileVersion('another','b0',2),undefined)
})
