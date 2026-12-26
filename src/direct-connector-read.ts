import type { HarnessTool } from '#roppo-harness'
import { connectionCallInput } from './connector-tool-contract.ts'
import type { ModelRequest, ToolSpec } from './model.ts'

/** The Direct surface adds this one display option outside the connector contract. */
export function splitWebView(args: unknown): { args: unknown; view?: 'compact' | 'full' } {
  if (args && typeof args === 'object' && 'webView' in args &&
      (args.webView === 'compact' || args.webView === 'full')) {
    const { webView, ...input } = args
    return { args: input, view: webView }
  }
  return { args }
}

export function connectorReadPlan(request: ModelRequest, spec: ToolSpec): HarnessTool['planParallelRead'] {
  const { connectorReadRevision, isReadOnlyTool } = request
  if (!request.directTurn || !connectorReadRevision || !isReadOnlyTool) return
  if (spec.name !== 'connector_tool_call' || spec.effect === 'write') return
  return args => {
    const input = connectionCallInput.safeParse(splitWebView(args).args)
    if (!input.success || input.data.arguments.watch === true || isReadOnlyTool(spec.name, input.data) !== true) return
    const { connection, tool: action, requestId } = input.data
    const revision = connectorReadRevision(connection, action)
    // The host's request ID is scoped to this owner, even across different connections.
    if (revision) return { key: requestId, revision }
  }
}
