import { ToolNotExecutedError, ToolOutcomeUnknownError } from '#roppo-harness'
import type { ToolResult } from './chat-permissions.ts'
import { z } from 'zod'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { ConnectorAccess } from './direct-mcp.ts'

export const report = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const response = (value: unknown, success = true): ToolResult => ({
  success,
  contentItems: [{ type: 'inputText', text: typeof value === 'string' ? value : JSON.stringify(value) }]
})

export function rejectionDetails(name:string,error:ToolNotExecutedError) {
  const terminal = name==='direct_delegate' && error.details?.retryable===false
  return {
    error:error.message,
    ...(terminal && {executed:false,nextAction:'Do not retry or redelegate to gain access. Use another granted capability or report the blocker and partial results.'}),
    ...error.details,
  }
}

const access = new AsyncLocalStorage<Map<string, ConnectorAccess>>()
export const directAccess = () => [...(access.getStore()?.values() ?? [])]
export function observeDirectAccess({ connection, tool, revision, resource }: ConnectorAccess) {
  access.getStore()?.set(JSON.stringify([connection, tool, revision, resource]), { connection, tool, revision, ...(resource!==undefined && {resource}) })
}

/** A retained program depends on every nested source; siblings keep their individual grants. */
export async function collectDirectAccess<T>(run: () => Promise<T>): Promise<T> {
  const parent = access.getStore()
  const current = new Map<string, ConnectorAccess>()
  try {
    return await access.run(current, run)
  } finally {
    if (parent) for (const [key, proof] of current) parent.set(key, proof)
  }
}

const invocation = new AsyncLocalStorage<{ signal?: AbortSignal; mcpRead?: true | string }>()
export const withDirectSignal = <T>(signal: AbortSignal | undefined, call: () => Promise<T>) =>
  signal ? invocation.run({ ...invocation.getStore(), signal }, call) : call()
export const withDirectMcpRead = <T>(call: () => T, revision?: string) =>
  invocation.run({ ...invocation.getStore(), mcpRead: revision ?? invocation.getStore()?.mcpRead ?? true }, call)
export function checkDirectMcpRead(readOnly: boolean, revision?: string) {
  const required = invocation.getStore()?.mcpRead
  if (required && (!readOnly || (typeof required === 'string' && required !== revision)))
    throw new ToolNotExecutedError('The queued read grant changed')
}

/** An admitted job owns its cancellation and evidence, independently of the dispatching tool. */
export function runDetachedDirectWork<T>(run: () => Promise<T>) {
  const mcpRead = invocation.getStore()?.mcpRead
  return access.exit(() => invocation.run({ mcpRead }, run))
}
const interruptedPrograms = new WeakSet<AbortSignal>()
export function checkDirectProgram(receipt?: ToolResult) {
  const signal = invocation.getStore()?.signal
  if (!signal) return
  signal.throwIfAborted()
  if (receipt?.permission === 'uncertain') interruptedPrograms.add(signal)
  if (interruptedPrograms.has(signal)) throw new ToolOutcomeUnknownError()
}

export function directCallSignal(turn: AbortSignal) {
  const nested = invocation.getStore()?.signal
  return nested ? AbortSignal.any([turn, nested]) : turn
}

export const receiptInput = z
  .object({
    resource: z.string().startsWith('model-tool-receipt/').max(1000),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(16000).default(4000),
  })
  .strict()

export const directResourceInput = receiptInput.extend({
  resource: z.union([receiptInput.shape.resource, z.literal('work/reports'), z.templateLiteral(['job/', z.uuid(), '/report'])]),
})
