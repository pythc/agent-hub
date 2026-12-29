import { directConnectionEnabled, type ToolConnection } from './connector-config.ts'
import type { Config } from './config.ts'
import type { TeamTemplate } from './direct-team-template.ts'

type Scope = { owner: string; sourceId: string; project?: string }

// Called by the catalog and again at dispatch. Direct already verifies the
// source's live canonical workspace against conversation.project.
export function directGrants(config: Pick<Config,'execution'|'toolConnections'>,
  granted: readonly string[], chat: Scope, team?: TeamTemplate) {
  const result: string[] = []
  const matches = new Map<string,string[]>()
  for (const id of new Set(granted)) {
    if (!directConnectionEnabled(config,id)) continue
    const scope = config.toolConnections[id]!.directProject
    if (!scope) { result.push(id); continue }
    if (chat.project !== scope.cwd || chat.sourceId !== scope.sourceId || chat.owner !== scope.owner ||
        team?.id !== scope.template || !team.projectConnections?.some(x=>x.capability===scope.capability)) continue
    const ids = matches.get(scope.capability) ?? []
    ids.push(id)
    matches.set(scope.capability,ids)
  }
  // Never pick a project database by declaration order.
  for (const ids of matches.values()) if (ids.length===1) result.push(ids[0]!)
  return result
}

export function projectConnectionGuide(config: {toolConnections:Record<string,ToolConnection>},
  connections: readonly string[], team: TeamTemplate|undefined, offered: readonly {name:string}[]) {
  const bindings = team?.projectConnections
  if (!bindings ||
      !['connector_tool_search','connector_tool_call'].every(name=>offered.some(t=>t.name===name))) return
  const entries = connections.flatMap(connection=>{
    const grant = config.toolConnections[connection]
    const scope = grant?.directProject
    if (!grant?.enabled || !scope || scope.template!==team.id) return []
    const entry = bindings.find(x=>x.capability===scope.capability)
    if (!entry) return []
    const tools = Object.entries(entry.descriptions).filter(([name])=>grant.allowedTools.includes(name))
    return tools.length ? [{connection,tools:Object.fromEntries(tools)}] : []
  })
  if (!entries.length) return
  return 'Optional project MCP tools (template descriptions). Choose whether to use them. ' +
    'For an exact schema use connector_tool_search with connection and tool, then connector_tool_call if needed. ' +
    JSON.stringify(entries)
}
