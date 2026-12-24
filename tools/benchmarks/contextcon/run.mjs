// Fixed host schedule. Every answer and checkpoint comes from a Responses server.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ConnectorManager, textPage } from '#roppo-harness'
import { backendDefinition } from '../../../src/backend-config.ts'
import { ApiModel } from '../../../src/backends/api.ts'
import { withDirectToolSurface } from '../../../src/direct-tool-surface.ts'
import { Store } from '../../../src/store.ts'
import { UsageLedger } from '../../../src/usage-ledger.ts'

const arm = process.argv[2]
assert.ok(['off', 'on'].includes(arm), 'Select off or on and use a fresh local server for each arm.')
const definition = backendDefinition.parse({
  kind: 'openai-responses',
  model: 'Qwen3-0.6B',
  baseUrl: 'http://127.0.0.1:17991/v1',
  parameters: { temperature: 0, seed: 42 },
  maxOutputTokens: 384,
  maxSteps: 4,
})
const result = (text) => ({ success: true, contentItems: [{ type: 'inputText', text }] })
const content = (response) => {
  assert.equal(response.success, true, response.contentItems[0]?.text)
  return response.contentItems[0].text
}

// Two consumers with identical grants request the same register concurrently.
// Count source executions separately. Both arms hand one verified copy to the lead.
async function archive(enabled, stats) {
  const manager = new ConnectorManager()
  const branches =
    'alder birch cedar dogwood elm fir gingko hazel ivy juniper kelp larch maple nutmeg oak pine quince rose spruce tulip willow'.split(
      ' ',
    )
  const tools = branches.map((branch) => ({
    name: branch,
    description: 'Read the ' + branch + ' branch register for a given quarter.',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: { quarter: { type: 'string' } },
      required: ['quarter'],
      additionalProperties: false,
    },
    async execute({ quarter }) {
      stats.sourceReads++
      await delay(5)
      const header = branch + ' ' + quarter + ' | Final inspection code: BLUE.\n'
      return (
        header +
        Array.from(
          { length: 70 },
          (_, i) => 'Shelf ' + (i + 1) + ': all items returned, inventory reviewed.',
        ).join('\n')
      )
    },
  }))
  manager.register({ id: 'archive', principal: 'team', revision: '1', tools, shareReads: enabled })
  const grants = branches.map((tool) => ({ connection: 'archive', tool }))
  const consumers = ['lead', 'reviewer'].map(() => manager.bind('team', grants))
  const target = 'archive__alder'
  const data = new Map()
  const base = {
    tools: consumers[0].tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
      type: 'function',
    })),
    instructions: 'Answer the question from the provided evidence. Do not call tools.',
    async onTool(name, args) {
      const copies = await Promise.all(
        consumers.map(async (scope) =>
          scope.tools
            .find((t) => t.name === name)
            .execute(args, { principal: 'team', runId: 'audit', signal: AbortSignal.timeout(5000) }),
        ),
      )
      assert.equal(copies[0], copies[1])
      return result(copies[0])
    },
    retainToolResult: async (id, row) => {
      data.set('model-tool-receipt/' + id, row)
      return id
    },
    readDirectPage: async ({ resource, offset, limit }) =>
      result(JSON.stringify(textPage(content(data.get(resource)), offset, limit))),
  }
  // Discovery "off" alone still hides large catalogs. Bypass the projection
  // for the raw baseline so all schemas and the complete result are visible.
  const request = enabled ? withDirectToolSurface({ ...base, toolDiscovery: 'codex' }) : base
  const evidence = []
  if (enabled) {
    const schema = content(await request.onTool('tool_search', { query: 'alder' }, 'lookup'))
    assert.ok(JSON.parse(schema).some((t) => t.name === target && t.inputSchema))
    evidence.push(schema)
  }
  const args = { quarter: 'Q1' }
  const read = enabled
    ? await request.onTool('tool_write', { name: target, args }, 'read')
    : await request.onTool(target, args, 'read')
  evidence.push(content(read))
  if (enabled) {
    const { resource } = JSON.parse(content(read))
    evidence.push(content(await request.onTool('tool_result', { resource, offset: 0, limit: 180 }, 'page')))
  }
  stats.receipts = data.size
  stats.schemas = request.tools.length
  assert.equal(stats.sourceReads, enabled ? 1 : 2)
  assert.equal(stats.receipts, enabled ? 1 : 0)
  return {
    request,
    turns: [
      {
        input: evidence.join('\n') + '\nWhat is the final inspection code? Answer only the color.',
        expected: 'BLUE',
      },
    ],
  }
}

function handoff() {
  const turns = ['RED', 'BLUE', 'GREEN', 'WHITE', 'BLACK', 'YELLOW', 'ORANGE'].map((expected, i) => {
    const log = Array.from(
      { length: 17 },
      (_, j) => 'Batch ' + (i + 1) + ' shelf ' + (j + 1) + ' was checked and returned to storage.',
    ).join('\n')
    return {
      input: log + '\nCurrent label: ' + expected + '. What is the current label? Reply with only the color.',
      expected,
    }
  })
  return {
    request: {
      instructions:
        'Report the latest label only. Do not call tools. For a checkpoint request follow the requested Markdown summary format.',
    },
    turns,
  }
}

async function measure(task, enabled) {
  const dir = mkdtempSync(join(tmpdir(), 'roppo-contextcon-'))
  const store = new Store(join(dir, 'state.sqlite'))
  const ledger = new UsageLedger(store)
  const api = new ApiModel('local', definition, store, 180000)
  const stats = { sourceReads: 0, adopted: 0, requests: 0, keyed: 0 }
  const answers = []
  const keys = new Set()
  const original = globalThis.fetch
  let threadId
  try {
    const { request, turns } = await task(enabled, stats)
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/responses')) {
        stats.requests++
        const key = JSON.parse(init.body).prompt_cache_key
        assert.equal(new Headers(init.headers).get('session-id'), key ?? null)
        if (key) {
          stats.keyed++
          keys.add(key)
        }
      }
      return original(url, init)
    }
    for (const { input, expected } of turns) {
      const id = String(answers.length + 1)
      ledger.begin(id, 'direct')
      ledger.update(id, { backend: 'local', model: definition.model })
      const reply = await api.run({
        ...request,
        input,
        threadId,
        cwd: process.cwd(),
        directTurn: true,
        managed: true,
        role: 'worker',
        schema: {},
        promptCache: enabled ? 'codex' : 'off',
        backgroundCompaction: enabled ? 'opencode' : 'off',
        compactionWindowTokens: task === handoff ? 1900 : 16384,
        onContextCompaction: (state) => {
          if (state === 'completed') stats.adopted++
        },
        onUsage: (usage) => ledger.record(id, 0, usage),
      })
      await api.backgroundCompactions.waitForIdle()
      ledger.finish(id, 'completed')
      threadId = reply.threadId
      const answer = reply.text.trim()
      answers.push({ answer, expected, pass: answer.toUpperCase().replace(/[.!]$/, '') === expected })
      console.error(
        task.name,
        enabled,
        id,
        answer.slice(0, 48),
        ledger.summary().tokens.totalTokens,
        stats.adopted,
      )
    }
    const summary = ledger.summary()
    const steps = store
      .list('model-usage')
      .flatMap((row) =>
        Object.values(row.steps).map(({ id, ...usage }) => ({
          turn: row.id,
          summary: id.startsWith('compaction:'),
          ...usage,
        })),
      )
    assert.equal(summary.unknownCalls + summary.partialCalls, 0)
    assert.equal(summary.steps, stats.requests, 'Incomplete provider metering')
    assert.equal(stats.keyed, enabled ? stats.requests : 0)
    assert.equal(keys.size, enabled ? 1 : 0)
    const { inputTokens, outputTokens, totalTokens, cachedInputTokens } = summary.tokens
    return {
      task: task.name,
      enabled,
      stats,
      answers,
      steps,
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens: summary.fieldReported.cachedInputTokens === summary.steps ? cachedInputTokens : null,
    }
  } finally {
    await api.backgroundCompactions.close()
    globalThis.fetch = original
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const task of [archive, handoff]) {
  const row = await measure(task, arm === 'on')
  console.log(JSON.stringify(row))
  if (row.answers.some((a) => !a.pass)) process.exitCode = 1
}
