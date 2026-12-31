import test from 'node:test'
import assert from 'node:assert/strict'
import { runHarness, SqliteRunStore, ModelProviderError, contributionSummary } from '../dist/index.js'
const say = (text) => ({ text, calls: [], usage: { inputTokens: 11, outputTokens: 3 } })
const call = (name, id, args = {}) => ({ ...say(''), calls: [{ name, id, arguments: JSON.stringify(args) }] })
const read = {
  name: 'sample',
  description: 'Sample',
  inputSchema: { type: 'object' },
  effect: 'read',
  async execute() {
    return 1
  },
}
const fact = { key: 'source', revision: '1', summary: 'current evidence' }
function setup(t, step, extensions = [], extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return {
    store,
    scopeKey: 'scope',
    principal: 'user',
    prompt: 'test',
    requestId: 'one',
    provider: { id: 'model', step },
    feedback: { team: true, extensions: extensions.map((e, i) => ({ version: '1', id: 'observer' + i, ...e })) },
    ...extra,
  }
}
test('ordered lifecycle, revision deltas, bounded repair and durable outcome', async (t) => {
  const history = [],
    requests = []
  const opts = setup(
    t,
    (r) => {
      requests.push({ ...r, messages: structuredClone(r.messages) })
      return requests.length < 3
        ? call('sample', 'id' + requests.length)
        : say(requests.length === 3 ? 'draft' : 'final')
    },
    [
      {
        beforeModel() {
          history.push('low')
        },
        afterTool() {
          throw Error('observer failed')
        },
      },
      {
        priority: 5,
        beforeModel({ turn }) {
          history.push('high')
          return [{ ...fact, revision: turn < 2 ? '1' : '2' }]
        },
        afterModel() {
          history.push('model')
        },
        beforeTool() {
          history.push('begin')
        },
        afterTool() {
          history.push('end')
        },
        beforeAcceptance({ output }) {
          return output === 'draft'
            ? { objective: 'partial', verification: 'failed', repair: 'missing evidence' }
            : { objective: 'complete', verification: 'verified' }
        },
        onFinish(e) {
          history.push(e.stop)
        },
      },
    ],
    { tools: [read] },
  )
  const result = await runHarness(opts)
  assert.equal(result.output, 'final')
  assert.deepEqual(history.slice(0, 5), ['high', 'low', 'model', 'begin', 'end'])
  assert.equal(history.at(-1), 'returned')
  assert.equal(history.filter((v) => v === 'end').length, 2)
  assert.deepEqual(
    requests.map((r) => !!r.runtimeObservation),
    [true, false, true, false],
  )
  assert.match(requests.at(-1).messages.at(-1).content, /missing evidence/)
  assert.deepEqual(result.outcome, { stop: 'returned', objective: 'complete', verification: 'verified' })
  assert.deepEqual(opts.store.get('user', result.runId), result)
  assert.deepEqual(await runHarness(opts), result)
  assert.equal(requests.length, 4)
  assert.doesNotMatch(JSON.stringify(opts.store.events('user', result.runId)), /current evidence/)
  opts.feedback.extensions[0].version = '2'
  await assert.rejects(runHarness(opts))
})
test('a retry sees unconsumed facts, a measure is not delivery, a revoked grant prevents dispatch', async (t) => {
  let attempts = 0
  const opts = setup(
    t,
    (r) => {
      attempts++
      assert.match(r.runtimeObservation, /current evidence/)
      if (attempts === 1) throw new ModelProviderError('transient', 'retry')
      return say('ok')
    },
    [{ beforeModel: () => [fact, fact] }],
    { modelRetry: { maxAttempts: 2, baseDelayMs: 0 } },
  )
  assert.equal((await runHarness(opts)).output, 'ok')
  assert.equal(attempts, 2)
  let current = true
  opts.feedback.extensions[0].beforeModel = () => [{ ...fact, current: () => current }]
  opts.provider.measure = () => {
    current = false
    return {}
  }
  assert.equal((await runHarness({ ...opts, requestId: 'revoke' })).status, 'failed')
  assert.equal(attempts, 2)
})
test('host judgments cannot bypass acceptance or force an unbounded retry', async (t) => {
  const opts = setup(
    t,
    () => say('claim'),
    [{ beforeAcceptance: () => ({ objective: 'complete', verification: 'verified' }) }],
    {
      maxOutputRepairs: 0,
      acceptOutput: async () => ({ accepted: false, feedback: 'not delivered' }),
    },
  )
  assert.equal((await runHarness(opts)).outcome.stop, 'rejected')
  delete opts.acceptOutput
  opts.feedback.extensions.push({
    id: 'second',
    version: '1',
    beforeAcceptance: () => ({ objective: 'blocked', verification: 'failed' }),
  })
  const result = await runHarness({ ...opts, requestId: 'second' })
  assert.deepEqual(result.outcome, { objective: 'blocked', verification: 'failed', stop: 'returned' })
  assert.equal(result.status, 'completed')
})
test('a budget stop without a verified result does not claim completion', async (t) => {
  const opts = setup(t, () => call('sample', 'one'), [], { limits: { maxSteps: 1 }, tools: [read] })
  assert.deepEqual((await runHarness(opts)).outcome, {
    stop: 'budget',
    objective: 'unknown',
    verification: 'unchecked',
  })
})
test('task-scoped equal facts and direct child costs with no sibling report leakage', async (t) => {
  let step = 0
  const children = [],
    requests = []
  const opts = setup(
    t,
    (r) => {
      requests.push({ ...r, messages: structuredClone(r.messages) })
      return step++ === 0
        ? call('delegate', 'go', {
            tasks: [
              { prompt: 'a', files: [] },
              { prompt: 'b', files: [] },
            ],
          })
        : say('final')
    },
    [
      {
        beforeModel: () => [fact],
        beforeAcceptance: ({ root }) => (root ? undefined : { objective: 'partial', verification: 'insufficient' }),
      },
    ],
    {
      allowDelegation: true,
      childProvider: {
        id: 'child',
        async step(r) {
          children.push(r)
          return say('duplicate')
        },
      },
    },
  )
  const result = await runHarness(opts)
  assert.equal(result.output, 'final')
  assert.equal(children.length, 2)
  for (const child of children) {
    assert.match(child.runtimeObservation, /current evidence/)
    assert.doesNotMatch(child.runtimeObservation, /duplicate|team/)
  }
  const last = requests.at(-1)
  const summary = JSON.parse(last.runtimeObservation).team
  assert.equal(summary.distinctReports, 1)
  assert.equal(summary.reports, 2)
  assert.equal(summary.reportedTokens, 28)
  assert.equal(summary.missingUsage, 0)
  assert.doesNotMatch(last.runtimeObservation, /current evidence|duplicate/)
  assert.match(last.messages.find((m) => m.role === 'tool').content, /insufficient/)
})
test('overlarge facts get no delivery receipt, missing usage is not counted as zero known cost', async (t) => {
  const requests = []
  const opts = setup(
    t,
    (r) => {
      requests.push(r)
      return say('ok')
    },
    [{ beforeModel: () => [{ ...fact, summary: '界'.repeat(2000) }] }],
  )
  assert.equal((await runHarness(opts)).output, 'ok')
  assert.equal(requests[0].runtimeObservation, undefined)
  assert.equal(contributionSummary([{ state: 'completed' }]).missingUsage, 1)
})

test('identical reads can continue, feedback is one-shot and does not replay payloads', async (t) => {
  let count = 0
  const hints = []
  const opts = setup(
    t,
    (r) => {
      hints.push(r.runtimeObservation)
      return count < 3 ? call('sample', 'read' + count) : say('done')
    },
    [],
    {
      tools: [
        {
          ...read,
          execute: async () => {
            count++
            return 'same raw text'
          },
        },
      ],
    },
  )
  assert.equal((await runHarness(opts)).output, 'done')
  assert.equal(count, 3)
  assert.equal(hints.filter(Boolean).length, 1)
  assert.deepEqual(JSON.parse(hints[2]).sameRead, { tool: 'sample', unchanged: true })
  assert.doesNotMatch(hints[2], /same raw text/)
})
test('marginal counters compare consecutive deliveries; each child keeps its own tool and model scope', async (t) => {
  let i = 0
  const hints = []
  const opts = setup(
    t,
    (r) => {
      if (r.runtimeObservation) hints.push(JSON.parse(r.runtimeObservation).team)
      return i++ < 2
        ? call('delegate', 'batch' + i, { tasks: [{ prompt: 'check again', files: [] }] })
        : say('conclude')
    },
    [],
    {
      allowDelegation: true,
      childProvider: {
        id: 'child',
        async step() {
          return say('same')
        },
      },
    },
  )
  const result = await runHarness(opts)
  assert.equal(result.output, 'conclude')
  assert.deepEqual(hints[1].sinceLast, { reports: 1, distinctReports: 0, artifacts: 0, tokens: 14 })
})
test('opt out preserves the original tool transcript and supplies no synthetic verification', async (t) => {
  const opts = setup(t, (r) => {
    assert.equal(r.runtimeObservation, undefined)
    return say('ok')
  })
  delete opts.feedback
  const result = await runHarness(opts)
  assert.equal('outcome' in result, false)
})
test('host review cannot hide a stricter outcome or turn cancellation into completion', async (t) => {
  const cancel = new AbortController()
  const opts = setup(
    t,
    () => {
      cancel.abort()
      return say('done')
    },
    [],
    { signal: cancel.signal },
  )
  assert.equal((await runHarness(opts)).outcome.stop, 'cancelled')
})

test('optional facts never spend the last affordable inference slot', async (t) => {
  const seen = []
  const opts = setup(
    t,
    (r) => {
      seen.push(r.runtimeObservation)
      return say('done')
    },
    [{ beforeModel: () => [fact] }],
    { limits: { maxTokens: 20, maxSteps: 1 } },
  )
  opts.provider.quote = ({ messages }) => ({ tokens: messages.length > 1 ? 30 : 20 })
  const run = await runHarness(opts)
  assert.equal(run.output, 'done')
  assert.deepEqual(seen, [undefined])
  const receipts = opts.store.events('user', run.runId).filter((e) => e.type === 'model.completed')
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].data.feedbackItems, undefined)
})

test('child cost includes priced retries and flags an unpriced attempt as incomplete', async (t) => {
  for (const priced of [true, false]) {
    let calls = 0,
      summary
    const opts = setup(
      t,
      (r) => {
        if (!r.runtimeObservation) return call('delegate', 'child', { tasks: [{ prompt: 'check', files: [] }] })
        summary = JSON.parse(r.runtimeObservation).team
        return say('done')
      },
      [],
      {
        modelRetry: { maxAttempts: 2, baseDelayMs: 0 },
        allowDelegation: true,
        childProvider: {
          id: 'child',
          step() {
            if (!calls++)
              throw new ModelProviderError(
                'transient',
                'retry',
                priced ? { usage: { inputTokens: 3, outputTokens: 2 } } : {},
              )
            return say('report')
          },
        },
      },
    )
    assert.equal((await runHarness(opts)).output, 'done')
    assert.equal(summary.missingUsage, priced ? 0 : 1)
    assert.equal(summary.reportedTokens, priced ? 19 : 0)
  }
})
test('restart reconstructs the delivered cursor from the committed inference', async (t) => {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'feedback-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const path = join(dir, 'run.sqlite')
  const url = new URL('../dist/index.js', import.meta.url).href
  const script = `import {SqliteRunStore,runHarness} from ${JSON.stringify(url)}
 const store=new SqliteRunStore(process.argv[1]),journal=store.journal.bind(store)
 store.journal=(...args)=>{const j=journal(...args);return {...j,put:(k,v,e)=>{
   j.put(k,v,e);if(e?.type==='model.completed'&&e.data.feedbackItems===1)process.exit(73)
 }}}
 await runHarness({store,principal:'user',scopeKey:'scope',requestId:'one',prompt:'test',
 feedback:{team:true,extensions:[{id:'observer0',version:'1',beforeModel:()=>[${JSON.stringify(fact)}]}]},
 tools:[{...${JSON.stringify(read)},execute:async()=>1}],
 provider:{id:'model',step:()=>(${JSON.stringify(call('sample', 'probe'))})}})`
  const crash = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], { encoding: 'utf8' })
  assert.equal(crash.status, 73, crash.stderr)
  const store = new SqliteRunStore(path)
  try {
    const opts = setup(
      t,
      (r) => say(r.runtimeObservation ? 'duplicated' : 'restored'),
      [{ beforeModel: () => [fact] }],
      { store, resume: true, tools: [read] },
    )
    const result = await runHarness(opts)
    assert.equal(result.output, 'restored')
    assert.equal(store.events('user', result.runId).filter((e) => e.data.feedbackItems).length, 1)
  } finally {
    store.close()
  }
})
