import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { backendIssueSchema, type BackendIssue } from './backends/plugin-contract.ts'
import { visibleFileIssue, workspaceFileIssues } from './workspace-file-issues.ts'
import { searchText } from './chat-call-search.ts'
import { visibleCallReader, visibleRun, type StoredCall } from './chat-calls.ts'
import { commandSearchReader } from './chat-job-evidence.ts'
import { commitsForCall } from './chat-commit-evidence.ts'
import { deliveryMessage, deliveryRun, visibleDelivery } from './chat-delivery-links.ts'
import { ChatError } from './chat-errors.ts'
import { callOutcome, type CallOutcome } from './chat-insight-contract.ts'
import { sidebarPreviewText } from './chat-sidebar.ts'
import { requestJobStates } from './chat-work-center.ts'
import { chatUploadLimits } from './execution-limits.ts'
import { stableDigest } from './sources.ts'
import { toolTrace } from './tool-trace.ts'
import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import type { Runtime } from './runtime.ts'
import { workSearchIssues, type WorkSearchCommand, type WorkSearchHit, type WorkSearchPage, type WorkSearchView } from '../web/shared/work-search.ts'

const views = ['all', 'files', 'issues', 'deliveries', 'calls'] as const satisfies readonly WorkSearchView[]
export const workSearchQuery = z.strictObject({
  view: z.enum(views).default('all'),
  q: z.string().trim().max(120).optional(),
  conversation: z.string().uuid().optional(),
  before: z.string().min(1).max(4096).optional(),
})
export type WorkSearchQuery = z.infer<typeof workSearchQuery>
const pageSize = 20
const salt = randomUUID()
const marker = z.tuple([z.number().int().min(0).max(8_640_000_000_000_000),
  z.enum(['chat-call', 'chat-message', 'chat-run']), z.string().min(1).max(1024), z.number().int().nonnegative()])
type Position = z.infer<typeof marker>
function readCursor(value: string, key: string) {
  let decoded: [Position, string]
  try {
    const raw = Buffer.from(value, 'base64url')
    if (raw.toString('base64url') !== value) throw Error()
    decoded = z.tuple([marker,z.string().regex(/^[a-f0-9]{64}$/)]).parse(JSON.parse(raw.toString('utf8')))
  } catch { throw new ChatError('work_search_cursor', 'Invalid search cursor.', 400) }
  const [position,signature] = decoded
  if (signature !== stableDigest([key,position]))
    throw new ChatError('work_search_changed', 'Refresh the search before loading older matches.', 409)
  return position
}

// Search only the display projection. Error aliases describe recorded classes,
// never inferred causes, provider errors, prompts, shell text or tool payloads.
const labels: Record<CallOutcome, string> = {
  completed: '完成 成功 success', failed: '失败 出错 错误 failure error', running: '执行中 运行中',
  interrupted: '中断', partial: '部分完成', denied: '拒绝 拒绝审批 declined',
  uncertain: '结果未知 未确认 不确定 未核实 unknown unconfirmed', pending: '等待审批 待批准', cancelled: '取消 canceled',
}
const aliases: Partial<Record<BackendIssue['code'],string>> = {
  auth_required:'身份验证 认证', quota_exhausted:'配额 额度不足',
  rate_limited:'限流 频率限制 请求过多', transient:'暂时不可用 暂时故障',
  invalid_output:'格式错误', configuration_invalid:'配置错误', context_budget_exceeded:'上下文超限 上下文预算',
}
const toolLabels: Record<string,string> = {
  direct_read:'读取项目文件', direct_search:'搜索项目文件', direct_list:'列出项目文件', direct_edit:'编辑文件',
  direct_deliver:'交付文件', direct_propose:'提出文件修改', direct_attachment:'读取附件', view_image:'查看图片',
  workspace_shell:'运行命令', workspace_terminal:'运行终端命令', roppo_remote:'远程设备',
  browser_control:'浏览器', workspace_browser:'浏览器', desktop_control:'桌面', worker_manage:'管理助理',
}
const text = (v: unknown, limit = 256): v is string => typeof v === 'string' && v.length > 0 &&
  v.length <= limit && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(v)
const abnormal = (value: CallOutcome) => value !== 'completed' && value !== 'running' && value !== 'pending'
const commandIssue = (job?: WorkSearchCommand) => !!job && job.state !== 'starting' && abnormal(job.state)
const commandLabels: Record<WorkSearchCommand['state'],string> = {
  starting:'正在启动', running:'进行中 ' + labels.running, completed:'已完成 ' + labels.completed,
  failed:labels.failed, interrupted:'已中断', cancelled:'已取消 ' + labels.cancelled,
}
function commandTerms({state,background,exitCode}: WorkSearchCommand) {
  return [background ? '后台命令 background command' : '命令任务 command',state,commandLabels[state],
    exitCode !== undefined ? 'exit code '+exitCode+' exitCode'+exitCode+' 退出码'+exitCode : undefined]
}
function state(call: StoredCall) {
  const items = call.webBatch?.items
  return callOutcome({ state:call.state, permission:call.permission, nativeBatch:Array.isArray(items) ? {
    completed:items.filter(i => i?.status === 'completed').length,
    failed:items.filter(i => i?.status === 'failed').length,
    skipped:items.filter(i => i?.status === 'skipped').length,
  } : undefined })
}
function subject(call: StoredCall) {
  const trace = call.trace
  if (text(trace?.label)) {
    // Older rows must still conform to the safe command-label projection.
    if (trace.kind === 'command') {
      const projected = toolTrace('workspace_shell',{command:trace.label})
      if (projected?.kind === 'command' && projected.label === trace.label) return trace.label
    } else if (trace.kind === 'read' || trace.kind === 'search' || trace.kind === 'resource') return trace.label
  }
  if (['worker_manage','tool_describe','connector_tool_search'].includes(call.name) &&
      text(call.target,100) && /^[\w.:/-]+$/.test(call.target))
    return call.target
}

function conversationScope(host: Runtime, conversation: ChatConversation) {
  const id = conversation.id
  const title = sidebarPreviewText([...new Set([conversation.roppoProfile?.name,conversation.title].filter(Boolean))].join(' · '))
  const runs = new Map<string, ChatRun | undefined>()
  const run = (key: string) => {
    if (!runs.has(key)) {
      const item = visibleRun(host,id,key)
      runs.set(key,item?.roppoDelivery ? undefined : item)
    }
    return runs.get(key)
  }
  const read = visibleCallReader(host,conversation)
  function call(key:string, body: StoredCall) {
    if (!text(key) || !text(body?.name,100) || !text(body.runId,600) || !['direct','router','worker','subagent','tool'].includes(body.kind) ||
        !['completed','running','failed','interrupted'].includes(body.state) ||
        (body.permission !== undefined && !['pending','denied','uncertain','cancelled'].includes(body.permission))) return
    // The original inspector counts the status of every batch item. Older
    // rows can lack timing data, but must still be readable there.
    if (body.webBatch && (!Array.isArray(body.webBatch.items) ||
        body.webBatch.items.some(item => !item || !['completed','failed','skipped'].includes(item.status)))) return
    if (read(key,body) && run(body.runId)) return body
  }
  return {conversationId:id,conversation:title,run,call,command:commandSearchReader(host,conversation)}
}
type Scope = ReturnType<typeof conversationScope>

// A primary-key lookup only narrows the issue candidates. A job can never
// contribute a hit or suppress a run failure before the normal owner checks.
const issueCandidate = `json_extract(body,'$.state') IN ('failed','interrupted') OR json_type(body,'$.permission')='text'
  OR json_type(body,'$.webBatch')='object' OR (json_extract(body,'$.name')='workspace_shell'
    AND json_extract(body,'$.receipt.kind')='shell' AND EXISTS (
      SELECT 1 FROM records job WHERE job.kind='work' AND job.id=json_extract(records.body,'$.receipt.jobId')
        AND json_extract(job.body,'$.ticketId') IN ('direct:'||json_extract(records.body,'$.runId'),json_extract(records.body,'$.ticketId'))
        AND (json_extract(job.body,'$.state') IN ('failed','interrupted','cancelled')
          OR (json_extract(job.body,'$.state')='completed' AND json_extract(job.body,'$.exitCode')!=0))))`

// Sort narrow keys only. A single assistant message can contain many patches,
// including multiple revisions under the same name. Its original array positions
// break ties even if a preceding entry is hidden by a later cleanup plan.
function candidates(host: Runtime, ids:string[], view:WorkSearchView, runs:string[], before?:Position) {
  const parts:string[] = [], params:(number|string)[] = [JSON.stringify(ids)]
  const owned = "json_extract(body,'$.conversationId') IN (SELECT value FROM chats)"
  if (view !== 'deliveries') {
    const tool = "json_extract(body,'$.kind')='tool'"
    const models = "json_extract(body,'$.state') IN ('failed','interrupted')"
    const match = view === 'calls' ? tool
      : view === 'files' ? tool + " AND json_type(body,'$.trace.label')='text'"
      : view === 'issues' ? issueCandidate
      : tool + ' OR ' + models
    parts.push("SELECT kind,id,json_extract(body,'$.startedAt') AS stamp FROM records WHERE kind='chat-call' AND " +
      owned + ' AND (' + match + ')')
  }
  if (view === 'all' || view === 'deliveries' || view === 'files') {
    const fields = view === 'deliveries' ? ['deliveries'] : ['fileChanges','attachments','deliveries']
    parts.push("SELECT kind,id,json_extract(body,'$.createdAt') AS stamp FROM records WHERE kind='chat-message' AND " +
      owned + " AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*' AND ("+
      fields.map(field=>"json_array_length(body,'$."+field+"')>0").join(' OR ')+')')
  }
  if (runs.length) {
    parts.push("SELECT kind,id,json_extract(body,'$.createdAt') AS stamp FROM records WHERE kind='chat-run' AND " +
      owned + ' AND id IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(runs))
  }
  const cutoff = before ? ' WHERE (stamp,kind,id)<=(?,?,?)' : ''
  if (before) params.push(before[0],before[1],before[2])
  return host.store.db.prepare('WITH chats AS (SELECT value FROM json_each(?)) SELECT kind,id,stamp FROM (' +
    parts.join(' UNION ALL ') + ')' + cutoff + ' ORDER BY stamp DESC,kind DESC,id DESC').iterate(...params)
}

type Match = (...fields:(string | undefined)[]) => boolean
function filter(q:string): Match {
  if (!q) return () => true
  const words = [...new Set(q.split(/\s+/))]
  return (...fields) => {
    const value = searchText(fields.join('\n'))
    return words.every(word => value.includes(word))
  }
}

function callHit(host:Runtime,scope:Scope,call:StoredCall,view:WorkSearchView,match:Match,q:string): WorkSearchHit | undefined {
  const {conversationId,conversation} = scope
  const {id:callId,runId,startedAt:at} = call
  const source = {conversationId,conversation,runId,at,callId}
  if (call.kind !== 'tool') {
    if (call.state !== 'failed' && call.state !== 'interrupted') return
    const issue = backendIssueSchema.safeParse(call.backendIssue).data
    const label = issue && workSearchIssues[issue.code]
    const name = text(call.model) ? call.model : call.kind
    if (match('模型 model',name,call.state,labels[call.state],issue?.code,label?.zh,label?.en,
        issue && aliases[issue.code],issue?.httpStatus?.toString()))
      return {...source,kind:'model',name,outcome:call.state,...(issue && {issue})}
    return
  }
  const outcome = state(call)
  const name = call.name
  if (view === 'issues' && name !== 'workspace_shell' && !abnormal(outcome)) return
  const action = text(call.action,100) && /^[\w.:-]+$/.test(call.action) ? call.action : undefined
  const shown = subject(call)
  const file = shown && (call.trace?.kind === 'read' ||
    (call.trace?.kind === 'resource' && ['direct_edit','direct_propose','direct_deliver'].includes(name)) ||
    (call.trace?.kind === 'search' && (name === 'workspace_shell' || name === 'workspace_terminal')))
  if (view === 'files' && !file) return
  const display = Object.hasOwn(toolLabels,name) ? toolLabels[name] : undefined
  const fileIssue = visibleFileIssue(call)
  const problem = fileIssue && workspaceFileIssues[fileIssue]
  const fileTerms = file ? (call.trace?.kind === 'read' ? '读取文件 read file' : '文件 file') : undefined
  let command: WorkSearchCommand | undefined
  if (name === 'workspace_shell') {
    const returned = outcome === 'completed'
    const fields = ['工具调用 tool',name,action,display,shown,fileTerms,
      returned ? '调用已返回 tool returned' : outcome,returned ? undefined : labels[outcome]]
    // An explicit exit code must match the job, not a substring of a filename or another code.
    const exit = /(?:^|\s)(?:退出码|exit\s*code)\s*(-?\d+)(?=\s|$)/u.exec(q)
    const matches = !exit && match(...fields)
    const matchesJob = (status:WorkSearchCommand) => (!exit || status.exitCode === Number(exit[1])) &&
      match(...fields,...commandTerms(status))
    const job = scope.command(call,matches ? undefined : matchesJob)
    if (view === 'issues' && !abnormal(outcome) && !commandIssue(job)) return
    if (!matches && (!job || !matchesJob(job))) return
    if (job) command = {state:job.state,...(job.background && {background:job.background}),
      ...(job.exitCode !== undefined && {exitCode:job.exitCode})}
  } else if (!match('工具调用 tool',name,action,display,shown,outcome,labels[outcome],problem?.zh,problem?.en,fileTerms)) {
    if (!/^[a-f0-9]{7,64}$/.test(q) || (name !== 'github_git' && name !== 'draft_pr_publish') ||
        !commitsForCall(host,conversationId,runId,callId).some(commit => commit.sha.startsWith(q))) return
  }
  return {...source,kind:'call',name,outcome,...(command && {command}),...(fileIssue && {fileIssue}),
    ...(action && {action}),...(shown && {subject:shown})}
}

// Keep the potentially large patch bodies in SQLite. Fetch a full record only
// when cleanup needs to check the ancestry of a matching revision.
function patchReader(host: Runtime) {
  const query = host.store.db.prepare("SELECT json_extract(body,'$.conversationId') AS chat," +
    "json_extract(body,'$.messageId') AS message,json_extract(body,'$.path') AS path FROM records WHERE kind='chat-worker-patch' AND id=?")
  const checking = host.store.historyFence.current().roots.size > 0
  return (id: string, chat: string, message: string, path: string) => {
    const row = query.get(id)
    return row?.chat === chat && row.message === message && row.path === path &&
      !host.memory.cleanup.blocked('chat-worker-patch',id,checking ? host.store.get('chat-worker-patch',id) : undefined)
  }
}

const count = (n: unknown, limit = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= limit
// Keep the first source index of an immutable file ID even across pages.
// Distinct versions can share a name, timestamps and even byte counts.
const uuid = z.string().uuid()
function* references<T extends {id?: string}>(rows: T[], start: number) {
  const seen = new Set<string>()
  for (const [i,ref] of rows.entries()) {
    const id = ref?.id
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (i >= start && uuid.safeParse(id).success) yield [i,ref,id] as const
  }
}

function* messageHits(host:Runtime, owner:string, scope:Scope, message:ChatMessage,
    view:WorkSearchView, match:Match, start:number, patch: ReturnType<typeof patchReader>): Generator<[number,WorkSearchHit]> {
  const {conversationId,conversation} = scope
  const {id:messageId,runId,createdAt:at} = message
  const source = {conversationId,conversation,runId,at,messageId}
  if (!text(runId,600) || !Number.isSafeInteger(message.sequence) || message.planningOnly ||
      host.memory.cleanup.blocked('chat-message',messageId,message)) return
  const scheduled = runId.startsWith('scheduled:')
  if (!scheduled && !scope.run(runId)) return
  if (message.role === 'user') {
    if (view === 'deliveries' || scheduled || !Array.isArray(message.attachments)) return
    for (const [i,ref,id] of references(message.attachments,start)) {
      if (!text(ref.name) || !match('上传 附件 文件 upload attachment file',ref.name)) continue
      // A draft, task copy or an attachment mentioned by another turn is not an upload here.
      let row
      try { row = host.chat.uploads.download(conversationId,owner,id) }
      catch (error) { if (error instanceof ChatError) continue; throw error }
      if (row.id === id && row.triggerId === runId && row.name === ref.name)
        yield [i,{...source,kind:'upload',attachmentId:id,name:ref.name,
          ...(count(row.bytes,chatUploadLimits.maxBytes) && {size:row.bytes})}]
    }
    return
  }
  if (message.role !== 'assistant' || message.status !== 'complete') return
  const changes = Array.isArray(message.fileChanges) ? message.fileChanges : []
  if (!scheduled && view !== 'deliveries' && changes.length) {
    for (const [i,ref,id] of references(changes,start)) {
      if (!text(ref.path,4096)) continue
      const previousPath = text(ref.previousPath,4096) ? ref.previousPath : undefined
      if (!match('文件改动 修改 补丁 file patch diff',ref.path,previousPath)) continue
      if (!patch(id,conversationId,messageId,ref.path)) continue
      yield [i,{...source,kind:'patch',patchId:id,path:ref.path,...(previousPath && {previousPath}),
        ...(!ref.binary && count(ref.added) && {added:ref.added}),
        ...(!ref.binary && count(ref.removed) && {removed:ref.removed})}]
    }
  }
  if (!Array.isArray(message.deliveries)) return
  for (const [i,ref,id] of references(message.deliveries,start-changes.length)) {
    if (!text(ref.name) || !match('文件 交付 产物 成果 file delivery artifact',ref.name)) continue
    const file = visibleDelivery(host,conversationId,id)
    if (!file || file.runId !== runId || file.name !== ref.name || !deliveryRun(host,conversationId,runId)) continue
    try {
      if (deliveryMessage(host,file)?.id !== messageId) continue
    } catch (error) {
      // The original lookup extracts each reference with json_each. A legacy
      // text entry can make that one origin unreadable. Keep unrelated errors.
      if (error instanceof Error && 'code' in error && error.code === 'ERR_SQLITE_ERROR' && error.message === 'malformed JSON') continue
      throw error
    }
    if (file.retained && (!file.reference || file.reference.sha256 !== (file.provenance?.sha256 ?? file.sha256) ||
        !host.chat.retained.canDescribe(runId,file.reference))) continue
    yield [changes.length+i,{...source,kind:'delivery',deliveryId:file.id,name:file.name,size:file.size}]
  }
}

function runFailures(host: Runtime, ids:string[], view:WorkSearchView, match:Match) {
  const outcomes = new Map<string,'failed'|'uncertain'>()
  if (view !== 'all' && view !== 'issues') return outcomes
  const accepted = (value:'failed'|'uncertain') => match('任务 run',value,labels[value])
  if (!accepted('failed') && !accepted('uncertain')) return outcomes
  for (const [id,states] of requestJobStates(host,ids)) {
    if (states.has('uncertain')) {
      if (accepted('uncertain')) outcomes.set(id,'uncertain')
    } else if (states.has('failed') && accepted('failed') &&
        !['running','pending','background','blocked','paused'].some(s=>states.has(s))) outcomes.set(id,'failed')
  }
  return outcomes
}

function hasIssue(host: Runtime, scope: Scope, runId:string) {
  const rows = host.store.db.prepare("SELECT id,body FROM records WHERE kind='chat-call' AND json_extract(body,'$.conversationId')=? " +
    "AND json_extract(body,'$.runId')=? AND ("+issueCandidate+")").iterate(scope.conversationId,runId)
  for (const row of rows) {
    const call = scope.call(String(row.id),JSON.parse(String(row.body)))
    if (call && (abnormal(state(call)) || commandIssue(scope.command(call)))) return true
  }
  return false
}

// The host supplies only listedConversations for the authenticated owner. Re-read
// the selections (including revocations) for each page. No authority survives
// this synchronous request, including when the client holds a valid cursor.
export function workSearchPage(host: Runtime, conversations: ChatConversation[], input: WorkSearchQuery): WorkSearchPage {
  return host.scopes.readOnly(() => host.memory.readOnly(() => page(host,conversations,input)))
}

function page(host: Runtime, conversations: ChatConversation[], input: WorkSearchQuery): WorkSearchPage {
  const owner = conversations[0]?.owner
  const scopes = new Map<string,Scope>()
  for (const supplied of conversations) {
    if (supplied.owner !== owner || (input.conversation && supplied.id !== input.conversation)) continue
    const c = host.store.get<ChatConversation>('chat-conversation',supplied.id)
    if (c?.id === supplied.id && c.owner === owner && c.archived === false && c.deletedAt === undefined &&
        !c.roppoDelivery && !host.memory.cleanup.blocked('chat-conversation',c.id,c)) scopes.set(c.id,conversationScope(host,c))
  }
  if (input.conversation && !scopes.size) throw new ChatError('conversation_missing','Conversation not found.',404)
  const q = searchText(input.q ?? '')
  const match = filter(q)
  const key = stableDigest([salt,owner,input.view,input.conversation,q])
  const before = input.before ? readCursor(input.before,key) : undefined
  if (!owner || !scopes.size) return {items:[]}
  const ids = [...scopes.keys()]
  const failures = runFailures(host,ids,input.view,match)
  const items: WorkSearchHit[] = []
  let last: Position | undefined
  let patch: ReturnType<typeof patchReader> | undefined
  const get = host.store.db.prepare('SELECT body FROM records WHERE kind=? AND id=?')
  for (const row of candidates(host,ids,input.view,[...failures.keys()],before)) {
    const {kind,id,stamp} = row
    if (!text(id,1024) || typeof stamp !== 'number' || !Number.isSafeInteger(stamp) || stamp < 0 || stamp > 8_640_000_000_000_000 ||
        (kind !== 'chat-call' && kind !== 'chat-message' && kind !== 'chat-run')) continue
    const start = before && stamp === before[0] && kind === before[1] && id === before[2] ? before[3]+1 : 0
    if (start && kind !== 'chat-message') continue
    const record = get.get(kind,id)
    if (!record) continue
    const body = JSON.parse(String(record.body))
    if (body?.id !== id || (kind === 'chat-call' ? body.startedAt : body.createdAt) !== stamp) continue
    const scope = scopes.get(body.conversationId)
    if (!scope) continue
    let hits: Iterable<[number,WorkSearchHit]>
    if (kind === 'chat-call') {
      const call = scope.call(id,body)
      const hit = call && callHit(host,scope,call,input.view,match,q)
      if (!hit) continue
      hits = [[0,hit]]
    } else if (kind === 'chat-message') hits = messageHits(host,owner,scope,body,input.view,match,start,patch ??= patchReader(host))
    else {
      const outcome = failures.get(id), run = scope.run(id)
      if (!run || !outcome || (outcome === 'failed' && (run.cancelled || run.cancelRequested || run.recovery?.state === 'held' ||
          run.recovery?.state === 'rebuilding')) || hasIssue(host,scope,id)) continue
      const userMessage = 'user:'+id
      if (host.memory.cleanup.blocked('chat-message',userMessage,host.store.get('chat-message',userMessage))) continue
      hits = [[0,{kind:'run',conversationId:scope.conversationId,conversation:scope.conversation,runId:id,at:stamp,outcome}]]
    }
    for (const [index,hit] of hits) {
      if (items.length === pageSize && last)
        return {items,next:Buffer.from(JSON.stringify([last,stableDigest([key,last])])).toString('base64url')}
      items.push(hit)
      last = [stamp,kind,id,index]
    }
  }
  return {items}
}
