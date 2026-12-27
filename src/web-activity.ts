import { isWebReadTool } from './connector-read-grants.ts'
import type { ToolResult } from './chat-permissions.ts'
import type { ProductConnectorReceipt } from './connector-records.ts'
import type { ExecutionCall } from './execution-activity.ts'
import type { Runtime } from './runtime.ts'
import { siteHostname } from './tool-sites.ts'
import type { WebActivity, WebTraceSource } from './tool-trace.ts'

type WebObservation = { activity: WebActivity; check?: () => Promise<void> }
const activities = new WeakMap<object, WebObservation>()
export const webReadCheck = (result: object) => activities.get(result)?.check

export function webActivityFromResult(tool: string, text: string | undefined): WebActivity | undefined {
  if (!text || (tool !== 'web_search' && tool !== 'web_read')) return
  let payload: { queries?: unknown; candidates?: unknown; pages?: unknown } | null
  try { payload = JSON.parse(text) }
  catch { return }
  const search = tool === 'web_search'
  const rows = search ? payload?.candidates : payload?.pages
  if (!Array.isArray(rows)) return
  const sources = new Map<string, WebTraceSource>()
  for (const row of rows) {
    const url = row?.url ?? (!search ? row?.source : undefined)
    if (typeof url !== 'string') continue
    const host = siteHostname(url)?.replace(/^www\./, '')
    if (host && !sources.has(host)) {
      // Search arguments, URL paths, page text and connector outcomes stay in the tool receipt.
      sources.set(host, { host, url: new URL(url.includes('://') ? url : 'https://' + url).origin })
    }
  }
  const sites = [...sources.values()]
  if (!search) return {kind: 'read', sources: sites}
  if (Array.isArray(payload?.queries)) return {kind: 'search', queryCount: payload.queries.length, sources: sites}
}

// Associate the display metadata with this invocation before the result is paginated for the model.
export function recordWebActivity(connection: string, tool: string, result: ToolResult, check?: () => Promise<void>) {
  if (connection !== 'web-search' || !result.success || result.permission) return
  const item = result.contentItems[0]
  const activity = webActivityFromResult(tool, item?.type === 'inputText' ? item.text : undefined)
  if (activity) activities.set(result, { activity, check })
}

export function resultWebActivity(result: object) {
  return activities.get(result)?.activity
}

type StoredCall = { position: number; call: ExecutionCall & { runId: string } }

/** Single-call details and icons use the same conservative legacy lookup as
 * the timeline. Keep neighbouring calls in the query to detect overlapping reads. */
export function webActivityForCall(host: Runtime, conversation: string, direct: boolean, call: StoredCall['call']) {
  if (call.permission || call.state !== 'completed') return
  if (call.trace?.webActivity) return call.trace.webActivity
  if (!direct || !(call.name === 'connector_tool_call' || call.name === 'direct_connector_read' || isWebReadTool(call.name))) return
  const rows = host.store.db.prepare(`SELECT rowid AS position,body FROM records WHERE kind='chat-call'
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.runId')=?
    AND coalesce(json_extract(body,'$.agentId'),'')=?
    AND json_extract(body,'$.name') IN ('connector_tool_call','direct_connector_read','web_search','web_read')`)
    .all(conversation,call.runId,call.agentId ?? '')
    .map(row => ({position:Number(row.position),call:JSON.parse(String(row.body)) as StoredCall['call']}))
  restoreWebActivities(host,rows,call.id)
  return rows.find(row => row.call.id === call.id)?.call.trace?.webActivity
}

/** Old connectors claimed their receipts after the activity row was inserted, before the call returned. */
export function restoreWebActivities(host: Runtime, rows: StoredCall[], target?: string) {
  const actors = new Map<string, StoredCall[]>()
  for (const row of rows) {
    const {call} = row
    if (call.name !== 'connector_tool_call' && call.name !== 'direct_connector_read' && !isWebReadTool(call.name)) continue
    const key = JSON.stringify([call.runId, call.agentId])
    const calls = actors.get(key) ?? []
    calls.push(row)
    actors.set(key, calls)
  }
  const receipts = host.store.db.prepare(`SELECT body FROM records WHERE kind='tool-receipt'
    AND json_extract(body,'$.connection')='web-search' AND json_extract(body,'$.ticketId')=?
    AND coalesce(json_extract(body,'$.agentId'),'')=? AND rowid>? AND rowid<? LIMIT 2`)
  for (const group of actors.values()) {
    group.sort((a,b) => a.position - b.position)
    // A long read can span several intervening calls. Check the whole time
    // range on both sides, even if an adjacent short call has already ended.
    const laterStart = new Array<number>(group.length)
    let earliest = Infinity, latest = -Infinity
    for (let i = group.length - 1; i >= 0; i--) {
      laterStart[i] = earliest
      earliest = Math.min(earliest, group[i]!.call.startedAt)
    }
    for (const [i, {call, position}] of group.entries()) {
      const overlaps = latest > call.startedAt || (call.endedAt ?? Infinity) > laterStart[i]!
      latest = Math.max(latest, call.endedAt ?? Infinity)
      if ((target && call.id !== target) || call.trace?.webActivity || call.state !== 'completed' || !call.endedAt || call.permission) continue
      // Parallel calls or multiple receipts in one interval cannot be attributed to a single old activity.
      if (overlaps) continue
      const next = group[i+1]
      const found = receipts.all('direct:' + call.runId, call.agentId ?? '', position, next?.position ?? Number.MAX_SAFE_INTEGER)
      if (found.length !== 1) continue
      const receipt = JSON.parse(String(found[0]!.body)) as ProductConnectorReceipt
      if (isWebReadTool(call.name) && call.name !== receipt.tool) continue
      if (receipt.state !== 'complete' || host.memory.cleanup.blocked('tool-receipt', receipt.id, receipt) ||
          host.memory.cleanup.blocked('chat-call', call.id, call)) continue
      const payload = receipt.result as { isError?: boolean; withheld?: boolean; content?: {type:string; text?:string}[] } | undefined
      const item = payload?.content?.[0]
      if (payload?.isError || payload?.withheld || item?.type !== 'text') continue
      const webActivity = webActivityFromResult(receipt.tool, item.text)
      if (webActivity) call.trace = {...call.trace,kind:'website',webActivity}
    }
  }
}
