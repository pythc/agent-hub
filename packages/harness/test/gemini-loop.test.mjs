import assert from 'node:assert/strict'
import test from 'node:test'
import { runHarness, SqliteRunStore } from '../dist/index.js'
import { GeminiLoopDetector } from '../dist/runtime/gemini-loop.js'

const call = (id, page = 1) => ({ name: 'lookup', id: String(id), arguments: JSON.stringify({ page }) })
const query = (...calls) => ({ text: '', calls })
const answer = (text = 'done') => ({ text, calls: [] })

for (const period of [1, 2, 3, 4, 5]) {
  test('Gemini CLI: five repeats of a cycle of length ' + period, () => {
    const d = new GeminiLoopDetector()
    for (let i = 0; i < 5 * period - 1; i++) assert.equal(d.observe(query(call(i, i % period))), undefined)
    assert.equal(d.observe(query(call(100, period - 1))).count, 1)
  })
}

test('Gemini CLI: changing pages and list items, fenced code, recurring prose', () => {
  const d = new GeminiLoopDetector()
  for (let i = 0; i < 50; i++) assert.equal(d.observe(query(call(i, i))), undefined)
  const list = Array.from({ length: 15 }, (_, i) => '- projects/my-google-cloud-project-12345/locations/us-central1/services/' + i).join('\n')
  assert.equal(d.observe(answer(list)), undefined)
  const code = answer('```\n' + 'a'.repeat(800) + '\n```')
  assert.equal(d.observe(code, [4, 800, 4]), undefined)
  // Gemini treats both fences in a single content event as an even count.
  assert.equal(new GeminiLoopDetector().observe(code).type, 'content')
  assert.equal(d.observe(answer('abcd'.repeat(200))).type, 'content')
})

async function run(t, step, loopDetection, maxSteps = 14) {
  let executed = 0
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const tool = { name: 'lookup', description: 'lookup', effect: 'read', inputSchema: { type: 'object' },
    execute: async () => ({ progress: ++executed }) }
  const result = await runHarness({ store, provider: { id: 'test', step }, principal: 'u',
    requestId: 'r', prompt: 'go', scopeKey: 's', tools: [tool], loopDetection, limits: { maxSteps } })
  const hits = store.events('u', result.runId).filter(e => e.type === 'task.loop_detected')
  return { result, executed, hits }
}
test('default is off, even when repeated calls return different progress', async t => {
  let n = 0
  const r = await run(t, () => ++n <= 12 ? query(call(n)) : answer())
  assert.equal(r.executed, 12)
  assert.equal(r.result.status, 'completed')
  assert.equal(r.hits.length, 0)
})
test('first match yields upstream feedback with paired receipts, does not dispatch trigger or tail', async t => {
  let step = 0, history
  const r = await run(t, ({ messages }) => {
    if (++step === 1) return query(...[1,2,3,4,5,6].map(i => call(i)))
    history = [...messages]
    return answer()
  }, 'gemini')
  assert.equal(r.result.status, 'completed')
  assert.equal(r.executed, 4)
  assert.match(history.at(-1).content, /System: Potential loop detected/)
  assert.equal(history.filter(m => m.role === 'tool').length, 6)
  assert.equal(JSON.parse(history.at(-2).content).executed, false)
  assert.equal(r.hits.length, 1)
})
test('second match stops before dispatch and does not consume all remaining steps', async t => {
  let n = 0
  const r = await run(t, () => query(call(++n)), 'gemini')
  assert.equal(n, 6)
  assert.equal(r.executed, 4)
  assert.equal(r.result.status, 'failed')
  assert.deepEqual(r.hits.map(h => h.data.count), [1,2])
})
test('no recovery inference beyond step budget', async t => {
  let n = 0
  const r = await run(t, () => query(call(++n)), 'gemini', 5)
  assert.equal(n, 5)
  assert.equal(r.executed, 4)
  assert.equal(r.result.status, 'failed')
})

test('Gemini CLI: preserve original stream boundaries for fenced text', async t => {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const chunks = ['```\n', 'a'.repeat(800), '\n```']
  const result = await runHarness({ store, principal: 'u', requestId: 'r', prompt: 'go', scopeKey: 's',
    loopDetection: 'gemini', onText() {}, onTextReset() {},
    provider: { id: 'test', async step({ onText }) {
      for (const chunk of chunks) onText(chunk)
      return answer(chunks.join(''))
    } } })
  assert.equal(result.status, 'completed')
  assert.equal(result.output, chunks.join(''))
})

test('Gemini CLI: a model-based match restarts with one fewer turn remaining', async t => {
  const store = new SqliteRunStore(':memory:')
  t.after(() => store.close())
  const rounds = []
  const result = await runHarness({ store, principal: 'u', requestId: 'r', prompt: 'go', scopeKey: 's',
    loopDetection: 'gemini', limits: { maxSteps: 2 },
    provider: { id: 'test',
      async checkForLoop(turn) { rounds.push(turn); if (turn === 1) return 'same outcome' },
      async step({ messages }) {
        assert.match(messages.at(-1).content, /Potential loop detected. Details: same outcome/)
        return answer()
      } } })
  assert.equal(result.status, 'completed')
  assert.deepEqual(rounds, [1,2])
})
