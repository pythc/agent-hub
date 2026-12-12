import { z } from 'zod'

export const readArguments = z.record(z.string(), z.json())
// The wire envelope does not need to enumerate recursive JSON. The selected
// connector validates the full payload under its pinned schema before dispatch.
export const modelReadArguments = z.looseObject({})
export const webReadTools = ['web_search', 'web_read'] as const
export type WebReadTool = typeof webReadTools[number]
export const isWebReadTool = (name: string): name is WebReadTool => name === 'web_search' || name === 'web_read'
export const delegatedRead = z
  .object({
    connection: z.string().min(1),
    tool: z.string().min(1),
    arguments: readArguments,
  })
  .strict()
export const directDelegatedRead = delegatedRead.extend({
  arguments: z.union([readArguments, z.literal('assistant')]),
})

export type AssignedRead = z.infer<typeof delegatedRead>
export type DirectAssignedRead = z.infer<typeof directDelegatedRead>
export type PinnedRead = DirectAssignedRead & { revision: string }

export const namedWebRead = (read: DirectAssignedRead) =>
  read.connection === 'web-search' && read.arguments === 'assistant' && isWebReadTool(read.tool) ? read.tool : undefined

export function allowedConnectorRead(toolLimit: readonly string[] | undefined, read: DirectAssignedRead) {
  const named = namedWebRead(read)
  return !toolLimit || toolLimit.includes('direct_connector_read') || !!named && toolLimit.includes(named)
}
