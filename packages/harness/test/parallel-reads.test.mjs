import assert from 'node:assert/strict'
import test from 'node:test'
import { SqliteRunStore, runHarness } from '../dist/index.js'

const read = (id, key = id) => ({ id, name: 'connector', arguments: JSON.stringify({ key }) })
const write = { id: 'write', name: 'connector', arguments: '{}' }
const plan = ({ key }) => key ? { key, revision: 'v1' } : undefined

function runBatch(t, calls, execute, { planParallelRead = plan, ...extra } = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  let receipts
  const run = runHarness({
    store, scopeKey:'scope', principal:'owner', requestId:'turn', prompt:'test',
    provider: { id: 'test', async step({messages}) {
      if (messages.at(-1).role !== 'tool') return {text:'', calls}
      receipts = messages.filter(m => m.role === 'tool')
      return {text:'ok', calls:[]}
    } },
    tools: [{ name:'connector', description:'Mixed', effect:'write', planParallelRead,
      inputSchema:{type:'object', properties:{key:{type:'string'}}, additionalProperties:false}, execute }],
    ...extra,
  })
  return {run, store, results:() => receipts}
}

test('shares only independent calls and keeps write barriers, recovery metadata and transcript order', async t => {
  const starts = [], ends = []
  const calls = [read('a'), read('b'), write, read('c'), read('d', 'c')]
  const gate = Promise.withResolvers()
  const batch = runBatch(t, calls, async (args, ctx) => {
    const id = ctx.callId
    starts.push(id)
    assert.equal(ctx.parallelReadRevision, args.key ? 'v1' : undefined)
    if (id === 'a') await gate.promise
    if (id === 'b') gate.resolve()
    if (id === 'write') assert.deepEqual(ends, ['b', 'a'])
    if (id === 'c') assert.equal(ends.at(-1), 'write')
    if (id === 'd') assert.equal(ends.at(-1), 'c')
    ends.push(id)
    return {id}
  })
  const result = await batch.run
  assert.equal(result.status, 'completed', result.output)
  assert.deepEqual(starts, calls.map(c => c.id))
  assert.deepEqual(batch.results().map(r => [r.callId, JSON.parse(r.content).id]), calls.map(c => [c.id,c.id]))
  const events = batch.store.events('owner',result.runId)
  assert.deepEqual(events.filter(e => e.type==='tool.started').map(e=>e.data.effect), calls.map(()=>'write'))
  assert(!JSON.stringify(events).includes('parallelReadRevision'))
})

test('rechecks the binding after waiting for capacity and rejects a stale plan before intent', async t => {
  let revision = 'before'
  const invoked = []
  const batch = runBatch(t, [read('a'),read('b')], async (_,ctx) => {
    invoked.push(ctx.callId)
    revision = 'after'
    return {}
  }, { limits:{concurrency:1}, planParallelRead:args => ({key:args.key,revision}) })
  const result = await batch.run
  assert.equal(result.status,'completed')
  assert.deepEqual(invoked,['a'])
  assert.equal(JSON.parse(batch.results()[1].content).executed,false)
  assert.deepEqual(batch.store.events('owner',result.runId).filter(e=>e.type.startsWith('tool.')).map(e=>e.type),
    ['tool.started','tool.completed','tool.rejected'])
})

test('a classifier failure stays exclusive, invalid data stays rejected and a lost write stays unknown', async t => {
  const invoked = []
  const batch = runBatch(t, [{...read('bad'),arguments:'{"key":5}'},read('a'),write,read('tail')], async (_,ctx) => {
    invoked.push(ctx.callId)
    assert.equal(ctx.parallelReadRevision, undefined)
    if (ctx.callId==='write') throw Error('lost response')
    return {}
  }, {planParallelRead(){throw Error('unavailable')}})
  const result = await batch.run
  assert.deepEqual(invoked,['a','write'])
  assert.notEqual(result.status,'completed')
  const events = batch.store.events('owner',result.runId)
  assert.equal(events.filter(e => e.type === 'tool.unknown').length,1)
  assert.equal(events.find(e => e.type === 'tool.rejected').data.callId,'bad')
})

test('a scheduling hook cannot bypass an SDK approval or record a premature intent', async t => {
  let planned = 0, executed = 0
  const batch = runBatch(t, [read('a')], async () => ++executed, {
    approvals: { tools:['connector'], timeoutMs:5 },
    planParallelRead(args) { planned++; return plan(args) },
  })
  const result = await batch.run
  const events = batch.store.events('owner',result.runId)
  assert.equal(planned,0)
  assert.equal(executed,0)
  assert.equal(events.filter(e => e.type === 'approval.requested').length,1)
  assert.deepEqual(events.filter(e => e.type.startsWith('tool.')).map(e => e.type), ['tool.rejected'])
})

test('cancels queued dynamic reads without invoking more tools', async t => {
  const stop = new AbortController()
  const invoked = []
  const batch = runBatch(t, [read('a'), read('b')], async (_,ctx) => {
    invoked.push(ctx.callId)
    stop.abort()
    return {}
  }, {signal:stop.signal, limits:{concurrency:1}})
  const result = await batch.run
  assert.equal(result.status, 'cancelled')
  assert.deepEqual(invoked, ['a'])
})
