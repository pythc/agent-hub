// Standalone runner. Accepts a callable model adapter, no database or chat writes.
// Only synthetic data prepared by reader_cases.py should be sent to a reader.
import {readFileSync, appendFileSync, existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

const [dir, adapter, limit = '2'] = process.argv.slice(2)
assert(dir && adapter && /^[1-6]$/.test(limit), 'reader.mjs DIRECTORY ADAPTER.mjs [1-6]')
const {complete, modelId} = await import(pathToFileURL(resolve(adapter)).href)
assert(typeof modelId === 'string' && modelId.length > 0)
const source = readFileSync(resolve(dir, 'inputs.json'), 'utf8')
const inputs = JSON.parse(source)
const responsePath = resolve(dir, 'responses.jsonl')
const answer = '你是问答助理。只根据给出的资料回答，辨清人物、项目和时间。没有足够证据时只答“不知道”，不猜测。只输出所问的具体值，不解释，不要用外部知识。'
const plan = '检索私人记忆。你只能用原文子串查找。结合问题和前一轮的匹配原文，提供最多三个短搜索词（考虑原文的同义表达，英文问题请给英文词）。如果已经找到依据则给 []。只输出 JSON 字符串数组，不回答问题。'
const hash = x => createHash('sha256').update(x).digest('hex')
const runId = hash([source, answer, plan, modelId, readFileSync(new URL(import.meta.url))].join('\n'))
const jobs = []
const done = new Set()
if (existsSync(responsePath)) {
  for (const line of readFileSync(responsePath, 'utf8').trim().split('\n').filter(Boolean)) {
    const r = JSON.parse(line)
    assert.equal(r.runId, runId, 'changed inputs or model, use a new directory')
    assert(!done.has(r.key), 'duplicate')
    done.add(r.key)
  }
}
for (const item of inputs) {
  for (const [i, question] of item.queries.entries()) {
    for (const method of [...Object.keys(item.selections), 'agent']) {
      const key = [item.name, i, method].join('/')
      if (!done.has(key)) jobs.push({key, method, item, question, i, order:hash(key)})
    }
  }
}
jobs.sort((a,b) => a.order.localeCompare(b.order))
console.log('pending', jobs.length)

async function run({key, method, item, question, i}) {
  let calls = 0, bytes = 0, retries = 0
  const start = Date.now(), probes = []
  async function ask(instructions, payload) {
    const input = JSON.stringify(payload)
    for (let n = 0; n < 3; n++) {
      try {
        const output = await complete(instructions, input)
        assert(typeof output === 'string' && output.trim())
        bytes += Buffer.byteLength(instructions + input)
        calls++
        return output.trim()
      } catch {
        retries++
        await delay(1000 * (n+1))
      }
    }
    throw Error('reader unavailable')
  }
  let ids
  if (method === 'agent') {
    // Only one tool. Each probe scans every note for literal substrings.
    // Bounded, chronological tool transcript. No vectors, rankers or fallback.
    ids = []
    for (let round = 0; round < 2 && ids.length < 5; round++) {
      const response = await ask(plan, {问题:question, 已查:probes, 已找到:ids.map(j=>item.docs[j])})
      let terms
      try { terms = JSON.parse(response.match(/\[[\s\S]*\]/)?.[0] || 'null') } catch {}
      if (!Array.isArray(terms)) { probes.push(null); break }
      terms = terms.filter(t=>typeof t==='string' && t.trim()).map(t=>t.trim().toLowerCase().slice(0,64)).slice(0,3)
      probes.push(terms)
      if (!terms.length) break
      for (const [j, text] of item.docs.entries()) {
        if (!ids.includes(j) && terms.some(t=>text.toLowerCase().includes(t))) ids.push(j)
        if (ids.length === 5) break
      }
    }
  } else {
    ids = item.selections[method][i]
  }
  const output = await ask(answer, {资料:ids.map(j=>item.docs[j]), 问题:question})
  appendFileSync(responsePath, JSON.stringify({key, runId, modelId, ids, probes, output, calls,
                                                bytes, retries, ms:Date.now()-start}) + '\n')
  done.add(key)
  if (done.size % 20 === 0) console.log('completed', done.size, 'remaining', jobs.length)
}
let failed = 0
async function work() {
  while (jobs.length) {
    const job = jobs.pop()
    try { await run(job) }
    catch { failed++; console.warn('incomplete', job.key) }
  }
}
await Promise.all(Array.from({length:Number(limit)},work))
console.log({completed:done.size, failed})
if (failed) process.exitCode = 1
