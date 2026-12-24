// Recompute the table from the recorded UsageLedger snapshots without a model.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const file = process.argv[2] ?? new URL('results.jsonl', import.meta.url)
const rows = readFileSync(file, 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
assert.equal(rows.length, 4, 'A complete pair requires both tasks in both arms')
const sum = (items, field) =>
  items.reduce((total, item) => {
    assert.ok(Number.isSafeInteger(item[field]) && item[field] >= 0, 'Missing or invalid ' + field)
    return total + item[field]
  }, 0)
for (const row of rows) {
  assert.equal(row.stats.requests, row.steps.length)
  assert.equal(row.stats.keyed, row.enabled ? row.steps.length : 0)
  assert.equal(row.answers.length, row.task === 'archive' ? 1 : 7)
  for (const [index, a] of row.answers.entries()) {
    assert.equal(a.answer.trim().toUpperCase().replace(/[.!]$/, ''), a.expected, 'Answer mismatch')
    assert.ok(row.steps.some((s) => !s.summary && s.turn === String(index + 1)))
  }
  for (const step of row.steps) assert.equal(step.totalTokens, step.inputTokens + step.outputTokens)
  for (const field of ['inputTokens', 'outputTokens', 'totalTokens'])
    assert.equal(sum(row.steps, field), row[field])
  if (row.cachedInputTokens !== null) assert.equal(sum(row.steps, 'cachedInputTokens'), row.cachedInputTokens)
}
const combine = (items) => {
  const fields = ['inputTokens', 'outputTokens', 'totalTokens']
  return {
    ...Object.fromEntries(fields.map((field) => [field, sum(items, field)])),
    cachedInputTokens: items.some((row) => row.cachedInputTokens === null)
      ? null
      : sum(items, 'cachedInputTokens'),
  }
}
console.log('| Task | Input | Cached input | Output | Total | Change |')
console.log('|---|---:|---:|---:|---:|---:|')
for (const task of ['archive', 'handoff', 'combined']) {
  const filter = rows.filter((row) => task === 'combined' || row.task === task)
  const [before, after] = [false, true].map((enabled) => {
    const group = filter.filter((row) => row.enabled === enabled)
    assert.equal(group.length, task === 'combined' ? 2 : 1)
    return combine(group)
  })
  const change = ((after.totalTokens - before.totalTokens) / before.totalTokens) * 100
  const pair = (key) => (before[key] ?? 'unknown') + ' → ' + (after[key] ?? 'unknown')
  console.log(
    '| ' +
      [
        task,
        ...['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens'].map(pair),
        (change > 0 ? '+' : '') + change.toFixed(2) + '%',
      ].join(' | ') +
      ' |',
  )
}
