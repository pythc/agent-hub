import type { CallDetail } from './chat-insight-contract.ts'
import { visibleFileIssue, workspaceFileIssues } from './workspace-file-issues.ts'
import { callSubject } from './chat-insight-contract.ts'

/** Search only the projection shown in the inspector. Never index command
 * bodies, provider arguments, hidden paths or unprojected call targets. */
export type CallWindow = [start: number, endExclusive: number]
export type CallVerb = Pick<CallDetail,'name'|'action'> & {trace?: {kind:string}}
export interface CallChoices { actors: string[]; verbs: CallVerb[] }
export interface CallSearch {
  actor?: string
  windows?: CallWindow[]
  term?: string
  // Exact projected keys matching names localized on this particular client.
  actors?: string[]
  verbs?: string[]
}
export const callActor = (call: CallDetail) => call.agentId ?? (call.workerId ? 'worker:' + call.workerId : 'lead')
export const verbKey = (call: CallVerb) => JSON.stringify([call.name,call.action,call.trace?.kind])
export const searchText = (text: string) => text.normalize('NFC').toLowerCase()

export function matchesCall(search: CallSearch, display?: (row: CallDetail) => string | string[]) {
  const term = searchText(search.term?.trim() || '')
  const actors = new Set(search.actors)
  const verbs = new Set(search.verbs)
  return (call: CallDetail) => {
    const actor = callActor(call)
    if (search.actor && actor !== search.actor) return false
    if (search.windows && !search.windows.some(([from, to]) => call.startedAt >= from && call.startedAt < to)) return false
    if (!term || actors.has(actor) || (verbs.size && verbs.has(verbKey(call)))) return true
    const labels = display?.(call)
    const issue = visibleFileIssue(call)
    const problem = issue && workspaceFileIssues[issue]
    const fields = [problem?.zh, problem?.en, call.id, call.runId, call.agentId, call.workerId, call.name, call.action, callSubject(call),
      ...(call.trace?.sites ?? []), ...(Array.isArray(labels) ? labels : [labels])]
    return fields.some(value => typeof value === 'string' && searchText(value).includes(term))
  }
}
