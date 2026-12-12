import { createHash } from 'node:crypto'
import type { RunOriginals } from './result-store.js'
import type { ConnectorScope } from '../connectors/manager.js'
import type { Json, JsonObject, RunStore, ToolCall, ToolContext } from '../contracts/index.js'
import { runToolProgram } from '../tools/code-mode.js'
import { stableId, type ExecutionLog } from './journal.js'

interface ProgramHost {
  log: ExecutionLog
  originals: RunOriginals
  names: string[]
  isWrite(name: string): boolean
  isPageRead(name: string): boolean
  connected(name: string): boolean
  charge(child: string): void
  call(call: ToolCall, child: string, signal: AbortSignal): Promise<{ content: string }>
  observe(name: string, content: string): void
}

/** Only dispatched file reads can establish coverage. The script may synthesize
 * a page or omit the offset, so never use the outer result as evidence. */
export function replayProgramReads(log: ExecutionLog, op: string, taskId: string, observe: (args: string, content: string) => void) {
  for (const entry of (log.read('program-reads/' + op)?.calls ?? []) as JsonObject[]) {
    const receipt = log.read('tool/' + entry.child)
    if (receipt?.phase === 'done' && receipt.outcome === 'tool.completed' &&
        receipt.programParent === op && receipt.taskId === taskId && receipt.operationId === entry.child &&
        typeof entry.arguments === 'string' && typeof receipt.content === 'string' &&
        createHash('sha256').update(entry.arguments).digest('hex') === receipt.inputDigest)
      observe(entry.arguments, receipt.content)
  }
}

/** Older programs could overlap within a tool batch. Their private snapshots are
 * cumulative in commit order, which need not match either model or submission order. */
export function programReplay(log: ExecutionLog, store: RunStore, principal: string, runId: string) {
  const committed = new Map<string, number>()
  const restored = new Map<string, number>()
  let cursor = 0
  function sequence(receipt: JsonObject) {
    const key = JSON.stringify([receipt.taskId, receipt.attemptId, receipt.operationId])
    while (!committed.has(key)) {
      const events = store.events(principal, runId, cursor, 100)
      if (!events.length) throw new Error('Missing program edit completion event')
      for (const event of events) {
        if (!Number.isSafeInteger(event.sequence) || event.sequence <= cursor)
          throw new Error('Cannot establish program edit order')
        cursor = event.sequence
        const { name, attemptId, operationId } = event.data
        if (event.type === 'tool.completed' && (name === 'file_edit' || name === 'file_patch'))
          committed.set(JSON.stringify([event.taskId, attemptId, operationId]), cursor)
      }
    }
    return committed.get(key)!
  }
  return (op: string, taskId: string, nested = false) => {
    const writes = nested ? [{ child: op }] : (log.read('program-writes/' + op)?.calls ?? []) as JsonObject[]
    let changes: JsonObject[] | undefined
    for (const write of writes) {
      const receipt = log.read('tool/' + write.child)
      if (receipt?.phase !== 'done' || receipt.outcome !== 'tool.completed') continue
      if (receipt.taskId !== taskId || receipt.operationId !== write.child || !Array.isArray(receipt.changes))
        throw new Error('Invalid program edit checkpoint')
      const at = sequence(receipt)
      if (at <= (restored.get(taskId) ?? 0)) continue
      restored.set(taskId, at)
      changes = receipt.changes as JsonObject[]
    }
    return changes
  }
}

/** A composed result can contain several connectors' data. Recheck every source before replay or paging. */
export async function checkProgramGrants(
  log: ExecutionLog,
  op: string,
  scope: ConnectorScope | undefined,
  ctx: ToolContext,
) {
  for (const entry of (log.read('program-grants/' + op)?.calls ?? []) as JsonObject[]) {
    if (!scope) throw new Error('Connector grant ended')
    await scope.check(String(entry.name), entry.args as JsonObject, ctx)
  }
}

export async function runJournaledProgram(
  source: string,
  ctx: ToolContext,
  host: ProgramHost,
): Promise<Json> {
  const { log } = host
  const writeKey = 'program-writes/' + ctx.operationId
  const submitted = (log.read(writeKey)?.calls ?? []) as JsonObject[]
  if (submitted.length) {
    // Resuming ephemeral JS could take a different branch. Recover each submitted write's authoritative receipt.
    const writes: JsonObject[] = []
    for (const entry of submitted) {
      const child = String(entry.child)
      if (!log.read('tool/' + child)) {
        writes.push({ name: entry.name!, executed: false })
        continue
      }
      const call = { id: String(entry.id), name: String(entry.name), arguments: String(entry.arguments) }
      const receipt = await host.call(call, child, ctx.signal)
      writes.push({ name: call.name, result: JSON.parse(receipt.content) })
    }
    return { interrupted: true, writes }
  }
  const grantKey = 'program-grants/' + ctx.operationId
  const sources = (log.read(grantKey)?.calls ?? []) as JsonObject[]
  const readKey = 'program-reads/' + ctx.operationId
  const pages = (log.read(readKey)?.calls ?? []) as JsonObject[]
  let dispatchFailure: unknown
  try {
    return await runToolProgram(source, {
      names: host.names,
      signal: ctx.signal,
      outputBytes: 128 * 1024,
      receipts: true,
      invoke: async (name, args, index, signal, wantReceipt) => {
        const child = stableId('program', ctx.operationId, index)
        host.charge(child)
        const call = { id: ctx.callId + ':code:' + index, name, arguments: JSON.stringify(args) }
        if (host.isWrite(name)) {
          submitted.push({ child, ...call })
          log.commit(writeKey, { calls: submitted })
        }
        if (host.isPageRead(name)) {
          const prior = pages.find(page => page.child === child)
          if (prior) prior.arguments = call.arguments
          else pages.push({ child, arguments: call.arguments })
          log.commit(readKey, { calls: pages })
        }
        if (host.connected(name)) {
          sources.push({ name, args })
          log.commit(grantKey, { calls: sources })
        }
        const receipt = await host.call(call, child, signal).catch((error) => {
          dispatchFailure ??= error
          throw error
        })
        host.observe(name, receipt.content)
        return wantReceipt ? JSON.parse(receipt.content) : host.originals.programResult(child, receipt.content, 128 * 1024)
      },
    })
  } catch (error) {
    throw dispatchFailure ?? error
  }
}
