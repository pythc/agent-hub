// Offline: check the actual synthetic answers and provider steps before aggregating.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { metering } from '../../../../tools/benchmarks/direct-web-tokens/metering.mjs'

function load(name, expected) {
  const rows = readFileSync(new URL('./runs/' + name + '.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.map(r => r.arm + r.n).sort(), expected, name)
  for (const r of rows) {
    assert.equal(r.pass, true)
    assert(!r.err && r.usage.length > 0)
    const measured = metering(r.usage)
    assert.equal(measured.missing, 0)
    assert.equal(r.total, measured.total)
    for (const s of r.usage) {
      assert.equal(s.inputTokens + s.outputTokens, s.totalTokens)
      assert(Number.isSafeInteger(s.cachedInputTokens) && s.cachedInputTokens >= 0 && s.cachedInputTokens <= s.inputTokens)
    }
    if (r.reading) {
      const { uncached, input } = summarize([r])
      assert.equal(r.reading.partial, false)
      assert.equal(r.reading.totalTokens, r.total)
      assert.equal(r.reading.uncachedInputTokens, uncached)
      assert(Math.abs(r.reading.cachePercent - 100 * (input - uncached) / input) < 1e-8)
    }
  }
  return rows
}

function summarize(rows) {
  const steps = rows.flatMap(r => r.usage)
  const input = steps.reduce((n, s) => n + s.inputTokens, 0)
  const cached = steps.reduce((n, s) => n + s.cachedInputTokens, 0)
  const todos = rows.flatMap(r => r.activations ?? []).flatMap(a => a.actions).filter(([name]) => name === 'todo_write')
  return {
    runs: rows.length, steps: steps.length, total: metering(steps).total, input,
    uncached: input - cached, hitPct: +(100 * cached / input).toFixed(2),
    todoWrites: todos.length, failedWrites: todos.filter(([, ok]) => !ok).length,
    durationMs: rows.reduce((sum, r) => sum + r.ms, 0),
  }
}

const team = load('team', ['A0', 'A1', 'A2', 'B0', 'B1', 'B2'])
for (const r of team) {
  assert.equal(r.phase, 'paired')
  assert.equal(r.state, 'done')
  const children = r.activations.filter(a => a.role === 'subagent')
  assert.deepEqual(children.map(a => a.member).sort(), ['east', 'west'])
  assert(Math.max(...children.map(a => a.start)) < Math.min(...children.map(a => a.end)))
  const answer = r.activations.find(a => a.member === 'coordinator').answer.replaceAll(',', '')
  for (const [id, city, final, old] of [['east', '东馆', 6732, 6784], ['west', '西馆', 5261, 5287]]) {
    assert(answer.includes(id + '#p22'))
    assert(answer.includes(city + '2025年度到馆人数终审为' + final + '人，原初报' + old + '人作废，终审均不含线上。'))
  }
  assert(answer.includes('11993'))
}

const ids = ['ac02', 'bd36', 'ew54', 'fx17', 'gh91', 'yz43', 'kb31', 'yu39', 'sf68', 'tu96', 'po38', 'cx72']
const figures = [351, 465, 278, 652, 756, 301, 321, 306, 342, 387, 765, 521]
function archive(name, size) {
  const rows = load(name, ['A0', 'A2', 'B0', 'B2'])
  for (const r of rows) {
    assert.equal(r.phase, r.n === '2' ? 'paired' : 'pilot')
    const [answer, followup] = r.answers.map(s => s.replaceAll(',', ''))
    const values = figures.slice(0, size)
    for (const [i, value] of values.entries()) {
      const cite = new RegExp(ids[i] + '#p1(?![0-9])')
      assert(answer.split('\n').some(line => line.includes(String(value)) && cite.test(line)))
    }
    assert(answer.includes(String(values.reduce((a, b) => a + b))))
    assert(followup.includes('903768') && followup.includes('bd36#p11'))
  }
  return rows.filter(r => r.phase === 'paired')
}

const six = archive('long', 6)
const twelve = archive('extended', 12)
const [code] = load('code', ['B0'])
assert.deepEqual(code.calls, [{ name: 'code_mode', ok: true, log: true, emit: true }])
assert.deepEqual(code.reads.slice().sort(), ['east', 'west'])
assert.deepEqual(code.answer.trim().split(/\s+/), ['QH-7731', 'LX-2947'])
const reports = load('report', ['B0', 'B1'])
for (const r of reports) {
  const lead = r.activations.find(a => a.role === 'worker')
  const child = r.activations.find(a => a.role === 'subagent')
  const delegate = lead.actions.find(([name, ok]) => name === 'direct_delegate' && ok)
  const page = lead.actions.find(([name, ok, , action]) => name === 'job_control' && ok && action === 'report')
  assert.equal(lead.answer.trim(), 'XB-39470')
  assert.equal(Array.from(child.answer).slice(page[4]).join('').split('\n')[0], '## 复核批号')
  if (r.n === '1') {
    assert.equal(delegate[5].find(s => s.title === '复核批号').offset, page[4])
    assert.equal(page[5], true)
  } else assert.equal(delegate[5], false)
}

const summary = {}
for (const [name, rows] of Object.entries({ team, six, twelve, archives: [...six, ...twelve], all: [...team, ...six, ...twelve] })) {
  const [a, b] = ['A', 'B'].map(arm => summarize(rows.filter(r => r.arm === arm)))
  const reduction = key => +(100 * (a[key] - b[key]) / a[key]).toFixed(2)
  summary[name] = { A: a, B: b, reductionPct: { total: reduction('total'), uncached: reduction('uncached') } }
}
assert.deepEqual([summary.all.A.total, summary.all.B.total], [637767, 540735])
assert.deepEqual([summary.all.A.uncached, summary.all.B.uncached], [436175, 367930])
console.log(JSON.stringify(summary, null, 2))
