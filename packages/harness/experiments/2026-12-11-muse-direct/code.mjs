// Copy next to the Muse benchmark adapter as described in README.md.
import { appendFileSync } from 'node:fs'
import { model, src } from './model.mjs'
import { metering } from './metering.mjs'

const { withDirectToolSurface } = await src('direct-tool-surface')
const { api, store, principal } = model()
const [arm, n, out] = process.argv.slice(2)
const usage = new Map()
const reads = []
const run = await api.run(withDirectToolSurface({
  principal, directTurn: true, managed: true, role: 'subagent', directCodeMode: true, schema: {}, cwd: process.cwd(),
  instructions: 'You are verifying two independent local records. Obtain the observations using code_mode with the read_record tool. Follow the user output contract.',
  tools: [{
    name: 'read_record', type: 'function', description: 'Read a local record. Choose east or west.',
    inputSchema: {
      type: 'object', required: ['key'], properties: { key: { type: 'string', enum: ['east', 'west'] } },
      additionalProperties: false,
    },
  }],
  input: '请只调用一次 code_mode，用 Promise.all 并发查询 east、west，分别对两个结果使用 console.log(...) 与 text(...)，不写 return，验证两个输出通道。最后只列两条记录的核验号，保留全部字符。',
  onTool: async (name, args) => {
    reads.push(args.key)
    const ref = args.key === 'east' ? 'QH-7731' : 'LX-2947'
    return { success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ ref }) }] }
  },
  onUsage: step => usage.set(step.id, { ...usage.get(step.id), ...step }),
}))
const thread = store.get('backend-thread', run.threadId)
const calls = Object.values(thread.effects).map(e => ({
  name: e.call.name, ok: e.result.success,
  log: e.call.arguments.includes('console.log'), emit: e.call.arguments.includes('text('),
}))
const pass = reads.length === 2 && reads.includes('east') && reads.includes('west') &&
  run.text.includes('QH-7731') && run.text.includes('LX-2947') &&
  calls.length === 1 && calls.every(c => c.ok && c.name === 'code_mode' && c.log && c.emit)
const steps = [...usage.values()].map(({ id, ...step }) => step)
const record = { arm, n, pass, calls, reads, answer: run.text, usage: steps, ...metering(steps) }
appendFileSync(out, JSON.stringify(record) + '\n')
console.log(arm, n, pass, record.total)
