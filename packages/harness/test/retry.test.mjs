import assert from 'node:assert/strict'
import test from 'node:test'
import { ConnectorManager, createMemoryWorkspace, runHarness, SqliteRunStore } from '../dist/index.js'

const say = (text) => ({ text, calls: [] })
const ask = (name, args) => ({ text: '', calls: [{ id: name, name, arguments: JSON.stringify(args) }] })
const writer = (execute) => ({
  name: 'save',
  description: 'Write once',
  inputSchema: { type: 'object' },
  effect: 'write',
  execute,
})

function setup(t, step, extra = {}) {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  return {
    store,
    provider: { id: 'test-model', step },
    principal: 'p',
    requestId: 'r',
    scopeKey: 'scope',
    prompt: 'root',
    limits: { maxSteps: 40, maxToolCalls: 32 },
    ...extra,
  }
}

for (const asyncTeam of [false, true]) {
  test(
    (asyncTeam ? 'asynchronous wait' : 'synchronous delegation') +
      ' retries a failed branch and dependents, preserves sister and prior write',
    async (t) => {
      let fail = true,
        writes = 0,
        siblings = 0,
        attempts = 0,
        dependents = 0,
        summaries = 0
      const opts = setup(
        t,
        async ({ messages }) => {
          const prompt = messages.find((x) => x.role === 'user').content
          const last = messages.at(-1)
          if (prompt === 'stable') {
            siblings++
            return say('stable report')
          }
          if (prompt === 'transient') {
            attempts++
            if (fail) throw Error('offline')
            return say('recovered result')
          }
          if (prompt === 'dependent') {
            dependents++
            assert.match(messages[0].content, /recovered result/)
            return say('verified')
          }
          if (last.role === 'user') return ask('save', {})
          if (last.callId === 'save')
            return ask(asyncTeam ? 'spawn_tasks' : 'delegate', {
              tasks: [
                { prompt: 'stable', files: [] },
                { key: 'unstable', prompt: 'transient', files: [] },
                { prompt: 'dependent', after: ['unstable'], files: [] },
              ],
            })
          if (last.callId === 'spawn_tasks')
            return ask('wait_tasks', { mode: 'all', ids: JSON.parse(last.content).map((t) => t.taskId) })
          summaries++
          return say(JSON.parse(last.content).some((x) => x.status === 'failed') ? 'partial' : 'all complete')
        },
        { allowDelegation: true, asyncTeam, tools: [writer(async () => ++writes)] },
      )
      const first = await runHarness(opts)
      assert.equal(first.output, 'partial')
      const failed = opts.store
        .events('p', first.runId)
        .find((e) => e.type === 'task.failed' && e.data.error === 'offline').taskId
      const budget = () => opts.store.journal('p', first.runId).read('budget')
      const before = budget()
      assert.throws(() => opts.store.retryTask('other', first.runId, failed, 'retry'))
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'running')
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'running')
      assert.throws(() => opts.store.retryTask('p', first.runId, first.runId, 'retry'), /conflicts/)
      assert.deepEqual(budget(), before)
      const journal = opts.store.journal('p', first.runId)
      const stable = opts.store
        .events('p', first.runId)
        .find((e) => e.type === 'task.completed' && e.data.output === 'stable report').taskId
      assert.equal(journal.read('attempt/' + first.runId).number, 2)
      assert.equal(journal.read('attempt/' + failed).number, 2)
      assert.equal(journal.read('attempt/' + stable), undefined)
      fail = false
      const complete = await runHarness({ ...opts, resume: true })
      assert.equal(complete.output, 'all complete')
      assert.equal(journal.read('attempt/' + failed).number, 2)
      assert.deepEqual([siblings, attempts, dependents, summaries, writes], [1, 2, 1, 2, 1])
      assert.equal(budget().children, 3)
      assert.equal(budget().steps, before.steps + 3)
      assert.equal(opts.store.retryTask('p', first.runId, failed, 'retry').status, 'completed')
      assert.equal(
        opts.store.events('p', first.runId).filter((e) => e.type === 'run.retry_requested').length,
        1,
      )
    },
  )
}

test('retry a failed root keeps the confirmed write and spends the remaining original allowance', async (t) => {
  let fail = true,
    writes = 0
  const opts = setup(
    t,
    ({ messages }) => {
      if (messages.at(-1).role === 'user') return ask('save', {})
      if (fail) throw Error('model unavailable')
      return say('done')
    },
    { tools: [writer(async () => ++writes)], limits: { maxSteps: 3 } },
  )
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  opts.store.retryTask('p', first.runId, first.runId, 'once')
  fail = false
  assert.equal((await runHarness({ ...opts, resume: true })).output, 'done')
  assert.equal(writes, 1)
  assert.equal(opts.store.journal('p', first.runId).read('budget').steps, 3)
})

test('a failed root cannot reopen an unresolved write', async (t) => {
  const opts = setup(t, () => ask('save', {}), {
    tools: [
      writer(async () => {
        throw Error('uncertain')
      }),
    ],
  })
  const first = await runHarness(opts)
  assert.equal(first.status, 'failed')
  assert.throws(() => opts.store.retryTask('p', first.runId, first.runId, 'once'), /reconciled/)
  assert.equal(opts.store.get('p', first.runId).status, 'failed')
})

for (const session of [false, true]) {
  test(
    session
      ? 'committed session revision blocks branch rewind'
      : 'acknowledged downstream external write blocks branch rewind',
    async (t) => {
      let writes = 0
      const opts = setup(
        t,
        ({ messages }) => {
          const prompt = messages.find((x) => x.role === 'user').content
          if (prompt === 'child') throw Error('unavailable')
          const last = messages.at(-1)
          if (last.role === 'user') return ask('delegate', { tasks: [{ prompt: 'child', files: [] }] })
          if (last.callId === 'delegate' && !session) return ask('save', {})
          return say('partial')
        },
        {
          allowDelegation: true,
          tools: [writer(async () => ++writes)],
          ...(session && { sessionId: 'bound' }),
        },
      )
      const first = await runHarness(opts)
      const failed = opts.store.events('p', first.runId).find((e) => e.type === 'task.failed').taskId
      assert.throws(
        () => opts.store.retryTask('p', first.runId, failed, 'once'),
        session ? /Session already advanced/ : /Downstream external write/,
      )
      assert.equal(opts.store.get('p', first.runId).output, 'partial')
      assert.equal(writes, Number(!session))
    },
  )
}

for (const nested of [false, true]) test('a failed read is refreshed before retrying its dependent root acceptance' +
  (nested ? ' (inside a completed program)' : ''), async (t) => {
  let ready = false,
    reads = 0
  const opts = setup(
    t,
    ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') return nested ? program('return await tools.inspect({})') : ask('inspect', {})
      return say(JSON.parse(last.content) === true ? 'ready' : 'stale')
    },
    {
      codeMode: nested,
      tools: [
        {
          ...writer(async () => {
            reads++
            if (!ready) throw Error('temporarily offline')
            return true
          }),
          name: 'inspect',
          effect: 'read',
        },
      ],
      acceptOutput: async (text) =>
        text === 'ready' ? { accepted: true } : { accepted: false, feedback: 'Needs current input' },
      maxOutputRepairs: 0,
    },
  )
  const first = await runHarness(opts)
  assert.match(first.output, /acceptance failed/)
  ready = true
  opts.store.retryTask('p', first.runId, first.runId, 'retry')
  assert.equal((await runHarness({ ...opts, resume: true })).output, 'ready')
  assert.equal(reads, 2)
})

test('an irreversible write later in the same model tool batch blocks retry', async (t) => {
  const opts = setup(
    t,
    ({ messages }) => {
      const prompt = messages.find((x) => x.role === 'user').content
      if (prompt === 'child') throw Error('offline')
      if (messages.at(-1).role === 'user')
        return {
          text: '',
          calls: [
            ...ask('delegate', { tasks: [{ prompt: 'child', files: [] }] }).calls,
            ...ask('save', {}).calls,
          ],
        }
      return say('partial')
    },
    { allowDelegation: true, tools: [writer(async () => true)] },
  )
  const first = await runHarness(opts)
  const failed = opts.store.events('p', first.runId).find((e) => e.type === 'task.failed').taskId
  assert.throws(() => opts.store.retryTask('p', first.runId, failed, 'retry'), /Downstream external write/)
})

const program = source => ask('code_mode', { source })
const reader = execute => ({ ...writer(execute), name: 'lookup', effect: 'read' })

for (const legacy of [false, true]) {
  test('a later model failure retains confirmed program reads and writes' + (legacy ? ' (legacy journal)' : ''), async t => {
    let reads = 0, writes = 0, offline = true
    const opts = setup(t, ({ messages }) => {
      if (messages.at(-1).role === 'user') return program('return [await tools.lookup({}), await tools.save({})]')
      if (offline) throw Error('model offline')
      return say(messages.at(-1).content)
    }, { codeMode: true, tools: [reader(async () => ++reads), writer(async () => ++writes)] })
    if (legacy) {
      const open = opts.store.journal.bind(opts.store)
      opts.store.journal = (...args) => {
        const journal = open(...args)
        return { ...journal, put(key, value, event) {
          delete value.programParent
          journal.put(key, value, event)
        } }
      }
    }
    const first = await runHarness(opts)
    assert.equal(first.output, 'model offline')
    const journal = opts.store.journal('p', first.runId)
    const events = opts.store.events('p', first.runId).filter(e => e.type === 'tool.completed')
    const [read, write, outer] = events.map(e => e.data.operationId)
    const before = [read, write, outer].map(op => journal.read('tool/' + op))
    assert.equal(before[0].programParent, legacy ? undefined : outer)
    opts.store.retryTask('p', first.runId, first.runId, 'retry')
    assert.deepEqual([read, write, outer].map(op => journal.read('tool/' + op)), before)
    offline = false
    assert.equal((await runHarness({ ...opts, resume: true })).output, '[1,1]')
    assert.deepEqual([reads, writes], [1, 1])
  })
}

test('retry invalidates only the changed program and charges each newly dispatched child', async t => {
  let calls = 0, failed = true
  const opts = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    if (last.role === 'user') {
      const first = program('return await tools.lookup({q:"first".repeat(20)})')
      first.calls[0].id = 'first:code:1'
      return first
    }
    if (last.callId === 'first:code:1') return ask('inspect', {})
    if (last.callId === 'inspect') {
      const query = JSON.parse(last.content) === 'ready' ? 'ready' : 'stale'.repeat(20)
      return program('return await tools.lookup({q:' + JSON.stringify(query) + '})')
    }
    return say(last.content)
  }, {
    codeMode: true,
    resultRetention: { inlineBytes: 32 },
    tools: [
      reader(async ({ q }) => { calls++; return q }),
      { ...reader(async () => { if (failed) throw Error('offline'); return 'ready' }), name: 'inspect' },
    ],
    acceptOutput: async () => failed ? { accepted: false, feedback: 'Need the input' } : { accepted: true },
    maxOutputRepairs: 0,
  })
  const first = await runHarness(opts)
  assert.match(first.output, /acceptance failed/)
  const journal = opts.store.journal('p', first.runId)
  const [early, late] = opts.store.events('p', first.runId)
    .filter(e => e.type === 'tool.completed' && e.data.name === 'lookup')
    .map(e => 'tool/' + e.data.operationId)
  const retained = journal.read(early)
  const keptRef = JSON.parse(retained.content).ref
  const obsoleteRef = JSON.parse(journal.read(late).content).ref
  assert.ok(journal.read('original/' + obsoleteRef))
  assert.equal(journal.read('budget').calls, 5)
  opts.store.retryTask('p', first.runId, first.runId, 'retry')
  assert.deepEqual(journal.read(early), retained)
  assert.equal(journal.read(late), undefined)
  assert.ok(journal.read('original/' + keptRef))
  assert.equal(journal.read('original/' + obsoleteRef), undefined)
  assert.equal(opts.store.originalBodies.page('p', first.runId, keptRef, 0, 6), '"first')
  assert.equal(opts.store.originalBodies.page('p', first.runId, obsoleteRef, 0, 6), undefined)
  assert.equal(journal.read('budget').calls, 5)
  failed = false
  const result = await runHarness({ ...opts, resume: true })
  assert.equal(JSON.parse(result.output), 'ready')
  assert.equal(calls, 3)
  assert.equal(journal.read('budget').calls, 7)
})

test('program writes still fence unresolved effects and downstream replays', async t => {
  for (const ambiguous of [true, false]) {
    let writes = 0
    const opts = setup(t, ({ messages }) => {
      if (messages.find(m => m.role === 'user').content === 'child') throw Error('offline')
      if (messages.at(-1).role === 'user') return {
        text: '',
        calls: [
          ...ask('delegate', {tasks:[{prompt:'child',files:[]}]}).calls,
          ...program('return await tools.save({})').calls,
        ],
      }
      return say('partial')
    }, { allowDelegation: true, codeMode: true, tools: [writer(async () => {
      writes++
      if (ambiguous) throw Error('lost reply')
      return true
    })] })
    const first = await runHarness(opts)
    const failed = opts.store.events('p', first.runId).find(e => e.type === 'task.failed').taskId
    assert.throws(() => opts.store.retryTask('p', first.runId, failed, 'again'),
      ambiguous ? /reconciled/ : /Downstream external write/)
    assert.equal(writes, 1)
  }
})

test('refreshing a failed nested read cannot replay an acknowledged write in that program', async t => {
  let writes = 0
  const opts = setup(t, ({ messages }) => {
    if (messages.at(-1).role === 'user') return program('await tools.save({}); return await tools.lookup({})')
    throw Error('model offline')
  }, { codeMode: true, tools: [writer(async () => ++writes), reader(async () => { throw Error('offline') })] })
  const first = await runHarness(opts)
  assert.equal(first.output, 'model offline')
  assert.throws(() => opts.store.retryTask('p', first.runId, first.runId, 'retry'), /Downstream external write/)
  assert.equal(writes, 1)
})

for (const page of ['full', 'partial', 'legacy', 'mismatched arguments']) {
  test('retry rebuilds coverage from nested file read arguments and receipt only (' + page + ')', async t => {
    let offline = true
    const opts = setup(t, ({ messages }) => {
      const last = messages.at(-1)
      if (last.role === 'user') {
        const offset = page === 'partial' || page === 'mismatched arguments' ? 2 : 0
        // The program forges a complete-looking page even when only the suffix was delivered.
        return program('const p = await tools.file_read({path:"base.txt",offset:' + offset +
          '}); return {...p, offset:0, text:"initial", nextOffset:null}')
      }
      if (offline) throw Error('model offline')
      if (last.callId === 'code_mode')
        return ask('file_edit', { path: 'base.txt', revision: JSON.parse(last.content).revision, text: 'edited' })
      return say(last.content)
    }, { ...createMemoryWorkspace({ 'base.txt': 'initial' }, { writable: true }), codeMode: true })
    if (page === 'legacy' || page === 'mismatched arguments') {
      const open = opts.store.journal.bind(opts.store)
      opts.store.journal = (...args) => {
        const journal = open(...args)
        return { ...journal, put(key, value, event) {
          if (key.startsWith('program-reads/')) {
            if (page === 'legacy') return
            value.calls[0].arguments = JSON.stringify({ path: 'base.txt', offset: 0 })
          }
          journal.put(key, value, event)
        } }
      }
    }
    const first = await runHarness(opts)
    assert.equal(first.output, 'model offline')
    offline = false
    opts.store.retryTask('p', first.runId, first.runId, 'retry')
    const result = await runHarness({ ...opts, resume: true })
    if (page === 'full') assert.equal(JSON.parse(result.output).path, 'base.txt')
    else assert.match(result.output, /Whole-file replacement requires reading.*offset 0/)
    const reads = opts.store.events('p', first.runId).filter(e => e.type === 'tool.completed' && e.data.name === 'file_read')
    assert.equal(reads.length, 1)
  })
}

function editBatch(t, beforeA, extra = {}, reverse = false, beforeB = '') {
  let offline = true
  const a = program(beforeA + ';return await tools.file_edit({path:"a.txt",revision:"new",text:"a"})').calls[0]
  const b = program(beforeB + ';return await tools.file_edit({path:"b.txt",revision:"new",text:"b"})').calls[0]
  a.id = 'P1'
  b.id = 'P2'
  const opts = setup(t, ({ messages }) => {
    const last = messages.at(-1)
    if (messages.find(m => m.role === 'user').content === 'child') {
      if (last.role === 'user') return { text: '', calls: reverse ? [b, a] : [a, b] }
      if (offline) throw Error('model offline')
      return say('done')
    }
    if (last.role === 'user') return ask('delegate', { tasks: [{
      prompt: 'child', files: ['base.txt', 'a.txt', 'b.txt'], writeFiles: ['a.txt', 'b.txt'],
      ...(extra.roles && { role: 'reader' }),
    }] })
    return say(last.content)
  }, { ...createMemoryWorkspace({ 'base.txt': 'x' }, { writable: true }), allowDelegation: true, codeMode: true, ...extra })
  return { opts, online: () => { offline = false } }
}

function intermittentReader() {
  const manager = new ConnectorManager(), grants = [{ connection: 'docs', tool: 'get' }]
  let reads = 0
  manager.register({ id: 'docs', revision: '1', principal: 'p', tools: [{
    name: 'get', description: 'get', effect: 'read', inputSchema: { type: 'object' },
    execute: async () => { if (++reads === 1) throw Error('offline'); return 'ready' },
  }] })
  return { connectors: manager.bind('p', grants), roles: { reader: { connectorGrants: grants } } }
}

for (const mode of ['completed', 'interrupted', 'missing event', 'discarded edit']) {
  test('legacy parallel programs recover by edit commit order (' + mode + ')', async t => {
    const discard = mode === 'discarded edit'
    const { opts, online } = editBatch(t, 'await tools.file_read({path:"base.txt"})',
      discard ? intermittentReader() : {}, true,
      discard ? 'const x=await tools.docs__get({}); if(!x.error) return x' : '')
    const open = opts.store.journal.bind(opts.store)
    // Build the old journal deterministically. Preserve a model decision [P1,P2]
    // while actually executing P2 before P1, so the final snapshot belongs to P1.
    opts.store.journal = (...args) => {
      const journal = open(...args)
      return { ...journal, put(key, value, event) {
        if (value.reply?.calls?.[0]?.id === 'P2') {
          value = structuredClone(value)
          value.reply.calls.reverse()
        }
        if (mode === 'interrupted' && value.callId === 'P1' && event?.type === 'tool.completed') return
        delete value.programParent
        if (!key.startsWith('program-reads/')) journal.put(key, value, event)
      } }
    }
    const first = await runHarness(opts)
    opts.store.journal = open
    const events = opts.store.events('p', first.runId)
    const edits = list => list.filter(e => e.type === 'tool.completed' && e.data.name === 'file_edit')
    assert.deepEqual(edits(events).map(e => e.data.callId), [discard ? 'P2:code:2' : 'P2:code:1', 'P1:code:2'])
    const child = events.find(e => e.type === 'task.failed').taskId
    opts.store.retryTask('p', first.runId, child, 'retry')
    if (mode === 'interrupted') {
      const resumed = await runHarness({ ...opts, resume: true })
      assert.match(resumed.output, /model offline/)
      opts.store.retryTask('p', first.runId, child, 'again')
    }
    online()
    const getEvents = opts.store.events.bind(opts.store)
    opts.store.events = (p, id, after) => getEvents(p, id, after, 1).map(e =>
      mode === 'missing event' && e.data.callId === 'P1:code:2' ? { ...e, type: 'missing' } : e)
    const [report] = JSON.parse((await runHarness({ ...opts, resume: true })).output)
    if (mode === 'missing event') assert.match(report.error, /Missing program edit completion event/)
    else assert.deepEqual(report.artifacts.map(item => item.path), discard ? ['a.txt'] : ['a.txt', 'b.txt'])
    assert.equal(edits(getEvents('p', first.runId)).length, discard ? 3 : 2)
  })
}

test('retrying a failed nested read invalidates later private snapshots in the same decision', async t => {
  const { opts, online } = editBatch(t, 'const x=await tools.docs__get({}); if(x.error) return x', intermittentReader())
  const first = await runHarness(opts)
  const child = opts.store.events('p', first.runId).find(e => e.type === 'task.failed').taskId
  opts.store.retryTask('p', first.runId, child, 'retry')
  online()
  const [report] = JSON.parse((await runHarness({ ...opts, resume: true })).output)
  assert.equal(opts.store.events('p', first.runId).filter(e => e.type === 'tool.started' && e.data.name === 'docs__get').length, 2)
  assert.deepEqual(report.artifacts.map(item => item.path), ['a.txt', 'b.txt'])
})
