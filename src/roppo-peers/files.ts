import { pathSchema, validRetainedPath, workspaceReadDefinitions } from '#roppo-harness'
import { anchoredPatch } from '../read-anchors.ts'

const patch = anchoredPatch.extend({ path: pathSchema })

/** Direct's local tools additionally allow absolute paths. Validate against
 * the narrower file contracts before dispatching to their shared handlers. */
export function peerFileArguments(name: string, args: unknown) {
  if (name === 'file_patch') return patch.safeParse(args).success
  if (name === 'direct_read') return workspaceReadDefinitions.read.validator.safeParse(args).success
  const schema = name === 'direct_list' ? workspaceReadDefinitions.list.validator
    : name === 'direct_search' ? workspaceReadDefinitions.search.validator : undefined
  const result = schema?.safeParse(args)
  return !!result?.success && (!result.data.directory || validRetainedPath(result.data.directory) || result.data.directory === '.')
}
