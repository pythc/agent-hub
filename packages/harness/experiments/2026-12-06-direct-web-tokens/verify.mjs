// Offline. Read only the frozen synthetic records, with no access to a live host.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { metering } from '../../../../tools/benchmarks/direct-web-tokens/metering.mjs'

const data = new URL('./runs/', import.meta.url)
const target = new URL('../../../../tools/benchmarks/direct-web-tokens/results.json', import.meta.url)
const load = (name) =>
  readFileSync(new URL(name + '.jsonl', data), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const research = load('research'),
  team = load('team'),
  long = load('long'),
  release = load('release'),
  other = load('other')
const number = (r) => Number(r.run ?? r.n)
const arm = (rs, key) => rs.filter((r) => r.arm === key)
const sum = (xs, fn) => xs.reduce((total, v) => total + fn(v), 0)
const round = (n) => Number(n.toFixed(3))
const delta = (a, b) => (a && b != null ? round((100 * (a - b)) / a) : null)
function checkReport(r) {
  if (r.family === 'research') {
    const n = number(r) % 12,
      val = 3912 + n * 83,
      slug = 's' + (100 + n),
      cite = slug + '-C#p7'
    const [answer, followup] = r.answers.map((s) => JSON.parse(s.match(/\{[^{}]*\}/su)[0]))
    assert.equal(answer.final, val)
    assert.equal(answer.old, val + 27)
    assert.equal(answer.online, false)
    assert.equal(answer.source, n < 3 ? 'https://stats.example/' + slug + '/correction' : cite)
    assert.match(answer.reason, /勘误|终审|更新|订正/)
    assert.match(answer.reason, /作废|替代|撤|初报|取代|失效/)
    if (n >= 9) {
      assert.equal(followup.previous, val - 96)
      assert.equal(followup.change, 96)
      assert.equal(followup.source, cite)
    }
  } else if (r.family === 'long') {
    const [first, second] = r.answers.map((s) => s.replaceAll(',', ''))
    const ids = ['ac02', 'bd36', 'ew54', 'fx17', 'gh91', 'yz43']
    for (const [i, v] of [351, 465, 278, 652, 756, 301].entries())
      assert(
        first
          .split('\n')
          .some((line) => line.includes(String(v)) && new RegExp(ids[i] + '#p1(?![0-9])').test(line)),
      )
    assert(first.includes('2803') && second.includes('903768') && second.includes('bd36#p11'))
    if (r.arm === 'B') assert.equal(Math.max(...r.steps.map((s) => s.indexes)), number(r) === 0 ? 4 : 6)
  } else {
    assert.equal(r.state, 'done')
    const lead = r.activations.filter((a) => a.role === 'worker').at(-1)
    const answer = lead.answer.replaceAll(',', '')
    for (const ref of ['6732', '6784', '5261', '5287', '11993', 'east#p22', 'west#p22'])
      assert(answer.includes(ref))
    assert.match(answer, /(不含|不包括|不计|未计|剔除|不纳入|排除).{0,6}线上/)
    const workers = r.activations.filter((a) => a.role === 'subagent')
    assert.equal(workers.length, 2)
    assert(Math.max(...workers.map((a) => a.start)) < Math.min(...workers.map((a) => a.end)))
    if (r.arm === 'B') assert.deepEqual(workers.map((a) => a.member).sort(), ['east', 'west'])
  }
}
for (const [rs, n, start] of [
  [research, 36, 0],
  [team, 3, 0],
  [long, 2, 0],
  [release, 1, 3],
]) {
  assert.equal(rs.length, 2 * n)
  for (const k of ['A', 'B'])
    assert.deepEqual(
      arm(rs, k).map(number),
      Array.from({ length: n }, (_, i) => start + i),
    )
  for (const r of rs) {
    assert.equal(r.missing, 0)
    assert.equal(r.pass, true)
    assert(!r.excluded && !r.err)
    checkReport(r)
  }
}
assert.equal(other.length, 11)
assert(other.every((r) => r.excluded))
for (const r of [...research, ...team, ...long, ...release, ...other]) {
  const measured = metering(r.usage)
  for (const key of ['observedTotal', 'total', 'missing']) assert.equal(r[key], measured[key])
  for (const step of r.usage)
    if (step.totalTokens != null) {
      assert.equal(step.inputTokens + step.outputTokens, step.totalTokens)
      assert(step.cachedInputTokens >= 0 && step.cachedInputTokens <= step.inputTokens)
    }
}
function summarize(rs, role) {
  const steps = rs.flatMap((x) => x.usage).filter((u) => !role || u.role === role)
  const full = steps.filter((u) => u.totalTokens != null)
  const input = sum(full, (u) => u.inputTokens),
    cached = sum(full, (u) => u.cachedInputTokens)
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b)
  return {
    runs: rs.length,
    passed: rs.filter((r) => r.pass).length,
    steps: full.length,
    ...metering(steps),
    input,
    cached,
    uncached: input - cached,
    output: sum(full, (u) => u.outputTokens),
    hit: round((100 * cached) / input),
    zeroHit: full.filter((u) => u.cachedInputTokens === 0).length,
    ...(!role && {
      medianMs: (ms[(ms.length - 1) >> 1] + ms[ms.length >> 1]) / 2,
      readbacks: sum(rs, (r) =>
        r.activations
          ? r.activations.flatMap((a) => a.actions).filter((x) => x[0] === 'resource_read').length
          : r.actions.filter((x) => x === 'resource_read').length,
      ),
    }),
  }
}
const metrics = ['total', 'uncached', 'cached', 'output', 'steps', 'passed']
function compare(rs, role, pairs = false) {
  const sets = ['A', 'B'].map((k) => arm(rs, k))
  const [A, B] = sets.map((xs) => summarize(xs, role))
  const reductionsPct = Object.fromEntries(
    ['total', 'observedTotal', 'steps', 'input', 'uncached', 'output'].map((k) => [k, delta(A[k], B[k])]),
  )
  const result = { A, B, reductionsPct, hitChangePP: round(B.hit - A.hit) }
  if (pairs)
    result.pairs = sets[0].map((x, i) => {
      assert.equal(number(x), number(sets[1][i]))
      return [
        number(x),
        ...sets.flatMap((xs) => {
          const m = summarize([xs[i]])
          return metrics.map((key) => m[key])
        }),
      ]
    })
  return result
}
const failed = other.filter((v) => v.excluded === 'transport-failure')
const partial = other.filter((v) => v.excluded === 'incomplete-metering')
assert.equal(failed.length, 1)
assert.equal(partial.length, 1)
const initial = [...research, ...team, ...long]
const updatedTeam = [...team, ...release]
const result = {
  model: 'gpt-6.2-sol',
  base: '2009716681befdbc5a96fc3a302ce6e4e57dca1a',
  implementation: '0e431739fc3f0ba26313d7fc4a267c77625b5179',
  pairColumns: ['sample', ...['A', 'B'].flatMap((k) => metrics.map((m) => k + '_' + m))],
  research: compare(research, undefined, true),
  team: compare(team, undefined, true),
  long: compare(long, undefined, true),
  all: compare(initial),
  release: compare(release, undefined, true),
  updatedTeam: compare(updatedTeam),
  updatedAll: compare([...initial, ...release]),
  teamLead: compare(team, 'worker'),
  teamMembers: compare(team, 'subagent'),
  failedAttempt: summarize(failed),
  researchWithRetry: compare([...research, ...failed]),
  teamOriginalAttempt: compare([
    ...team.filter((r) => !(r.arm === partial[0].arm && number(r) === number(partial[0]))),
    ...partial,
  ]),
}
const json =
  JSON.stringify(result, null, 2).replace(/\[\n(\s+\d+,\n){12}\s+\d+\n\s*\]/g, (s) =>
    JSON.stringify(JSON.parse(s)),
  ) + '\n'
if (process.argv[2] === '--write') writeFileSync(target, json)
else assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), result)
for (const label of ['research', 'team', 'long', 'release', 'updatedTeam', 'updatedAll']) {
  const { A, B, reductionsPct } = result[label]
  console.log(
    label,
    A.passed + '/' + A.runs,
    B.passed + '/' + B.runs,
    A.total,
    '->',
    B.total,
    'reduction',
    reductionsPct.total + '%',
    'uncached reduction',
    reductionsPct.uncached + '%',
  )
}
