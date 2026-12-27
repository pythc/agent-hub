import type {Store} from './store.ts'
import type {Approval} from './approvals.ts'
import {publicApproval,type ChatDecision} from './chat-workflow.ts'
import type {BusinessDecisionView} from './business-decisions.ts'
import {permissionCard, type PermissionAction} from './chat-permissions.ts'
import type {ChatMessage} from './chat.ts'
import type {Runtime} from './runtime.ts'
import type {WorkItem} from './work.ts'
import {currentToolName} from './tool-names.ts'
import {visibleRun} from './chat-calls.ts'
import {ChatError} from './chat-errors.ts'

export type HistoryCursor = {at:number; id:string}
export type HistoryResult = 'approved'|'denied'|'answered'|'closed'
export type HistoryFilter = {query?:string; result?:HistoryResult}
const pageSize = 20
const nativeSource = "json_extract(body,'$.chat.conversationId')"
const managedSource = "json_extract(body,'$.actor.conversationId')"
const native = (match:string) => "kind='approval' AND " + nativeSource + match
const managed = (match:string) => "kind='chat-permission' AND " + managedSource + match
const nativeScope = native('=?')
const managedScope = managed('=?')
const human = "coalesce(json_extract(body,'$.automatic'),0)=0"
const created = "json_extract(body,'$.createdAt')"
const completed = (match:string) => `((${native(match)} AND json_extract(body,'$.status')!='pending' AND ${human}) OR
  (${managed(match)} AND json_extract(body,'$.phase')!='pending' AND ${human}))`
const completedPermissions = completed('=?')

export function pendingChatApprovals(store:Store, conversation:string) {
  const records = store.db.prepare(`SELECT kind,body FROM records WHERE
    (${nativeScope} AND ${human} AND json_extract(body,'$.status')='pending') OR
    (${managedScope} AND ${human} AND json_extract(body,'$.phase')='pending')`).all(conversation,conversation)
  const native:Approval[] = [], managed:PermissionAction[] = []
  for(const row of records){
    const body=JSON.parse(String(row.body))
    if(row.kind==='approval')native.push(body)
    else managed.push(body)
  }
  return {native,managed}
}

export function transcriptApprovals(store:Store, conversation:string, window:{from:number;until:number;worker?:string;run?:string}) {
  // The message page's time window determines which approval notices belong in the transcript.
  const rows=store.db.prepare(`SELECT kind,body FROM records WHERE ${completedPermissions}
    AND ${created} BETWEEN ? AND ?
    AND (? IS NULL OR coalesce(json_extract(body,'$.chat.workerId'),json_extract(body,'$.actor.workerId'))=?)
    AND (? IS NULL OR coalesce(json_extract(body,'$.chat.runId'),json_extract(body,'$.actor.runId'))=?)
    ORDER BY ${created} DESC,id DESC`).iterate(conversation,conversation,window.from,window.until,
      window.worker??null,window.worker??null,window.run??null,window.run??null)
  return Array.from(rows,row=>{
    const request=row.kind==='approval'?publicApproval(JSON.parse(String(row.body))):permissionCard(JSON.parse(String(row.body)),store)
    // The transcript only needs the sentence. Full command text is fetched on opening an archive item.
    const facts:Record<string,string>={}
    if(request.facts.tool==='workspace_terminal') {
      if(request.facts.action)facts.action=request.facts.action
      if(request.facts.access==='network')facts.access='network'
      if(request.facts.label)facts.label=request.facts.label.slice(0,48)
    }
    if(request.facts.tool==='direct_edit') {
      for(const key of ['path','revision','oldLines','newLines'])if(request.facts[key])facts[key]=request.facts[key]!
    }
    for(const key of ['tool','reason','target'])if(request.facts[key])facts[key]=request.facts[key]!.slice(0,360)
    if(request.facts.command)facts.command='…'
    return {...request,facts}
  })
}

function recorded(at:number|undefined, since:number):at is number {
  return typeof at==='number' && Number.isSafeInteger(at) && Number.isSafeInteger(since) && since>0 && at>=since && at<=8.64e15
}

// Choices have no answer timestamp. Only the original, visible reply that
// quotes this question can establish when the user answered it.
function replyTime(host:Runtime, conversation:string, message:ChatMessage, decision:ChatDecision) {
  const run=decision.replyRunId
  if(typeof run!=='string' || !run || !visibleRun(host,conversation,run))return
  const id='user:'+run
  const reply=host.store.get<ChatMessage>('chat-message',id)
  if(reply?.id===id && reply.runId===run && reply.conversationId===conversation && reply.role==='user' &&
    reply.quote?.messageId===message.id && reply.text===decision.answer && recorded(reply.createdAt,message.createdAt) &&
    !host.memory.cleanup.blocked('chat-message',id,reply))return reply.createdAt
}

// A completed grant can mean only that the command was dispatched. Neither
// permission completion nor restart detection dates the command's actual end.
function shellEnd(host:Runtime, action:PermissionAction) {
  if(action.phase!=='complete' || action.approved!==true || !action.jobId || currentToolName(action.tool)!=='workspace_shell')return
  const job=host.store.get<WorkItem>('work',action.jobId)
  const receipt=job?.result as {id?:string;endedAt?:number}|undefined
  if(job?.id===action.jobId && job.kind==='shell' && job.ticketId===(action.actor.ticketId??'direct:'+action.actor.runId) &&
    (job.state==='completed'||job.state==='failed') && receipt?.id===job.id && receipt.endedAt===job.endedAt &&
    recorded(job.createdAt,action.createdAt) && recorded(job.endedAt,job.createdAt) &&
    (action.decidedAt===undefined || recorded(action.decidedAt,action.createdAt) && job.createdAt>=action.decidedAt) &&
    !host.memory.cleanup.blocked('work',job.id,job))return job.endedAt
}

function entry(host:Runtime,conversation:string,kind:string,body:string) {
  if(kind==='chat-message'){
    const message:ChatMessage=JSON.parse(body)
    if(message.decision?.answer)return {kind:'choice' as const,id:message.id,createdAt:message.createdAt,decision:message.decision,
      answeredAt:replyTime(host,conversation,message,message.decision)}
    return {kind:'file' as const,id:message.id,name:message.text,createdAt:message.createdAt,review:message.fileReview!}
  }
  if(kind==='business-decision'){
    const {id,createdAt}:Pick<BusinessDecisionView,'id'|'createdAt'>=JSON.parse(body)
    return {kind:'question' as const,id,createdAt}
  }
  const action:PermissionAction|undefined=kind==='chat-permission'?JSON.parse(body):undefined
  const native:Approval|undefined=kind==='approval'?JSON.parse(body):undefined
  const request=action?permissionCard(action,host.store):publicApproval(native!)
  // A grant may subsequently have been closed without execution.
  const state=native?.status==='resolved'?native.outcome
    : action?.approved===true && action.phase!=='denied'?'approved'
    : action?.approved===false && action.phase==='denied'?'denied':undefined
  const at=action?.decidedAt??native?.decidedAt
  const decision=(state==='approved'||state==='denied'||state==='answered') && recorded(at,request.createdAt)
    ?{state,at}:undefined
  return {kind:'approval' as const,id:request.id,createdAt:request.createdAt,request,decision,
    executionEndedAt:action && shellEnd(host,action)}
}

const decisionSource = (match:string) => `SELECT json_extract(run.body,'$.conversationId') FROM records action JOIN records run
      ON run.kind='chat-run' AND run.id=json_extract(action.body,'$.triggerId')
      WHERE action.kind='business-decision-action' AND json_extract(action.body,'$.decisionId')=records.id
        AND json_extract(run.body,'$.conversationId')${match}
        AND json_extract(run.body,'$.decisionTicketId')=json_extract(records.body,'$.ticketId')`
const archiveFor = (match:string) => `(
  (${completed(match)} AND
    (coalesce(json_extract(body,'$.native.method'),'')!='item/tool/requestUserInput' OR json_extract(body,'$.outcome')='answered'))
  OR (kind='chat-message' AND json_extract(body,'$.conversationId')${match} AND id NOT GLOB 'card-preview:*'
    AND (json_extract(body,'$.fileReview.state') IN ('approved','denied','superseded','cancelled')
      OR length(json_extract(body,'$.decision.answer'))>0))
  OR (kind='business-decision' AND json_extract(body,'$.status')='answered'
    AND EXISTS(${decisionSource(match)}))
)`
const archiveScope = archiveFor('=?')
const state = `coalesce(json_extract(body,'$.phase'),json_extract(body,'$.outcome'),
  json_extract(body,'$.fileReview.state'),CASE WHEN length(json_extract(body,'$.decision.answer'))>0 THEN 'answered' END,
  json_extract(body,'$.status'))`
const label = `coalesce(json_extract(body,'$.notice'),json_extract(body,'$.native.params.reason'),
  json_extract(body,'$.native.params.questions[0].question'),json_extract(body,'$.fileReview.notice'),
  json_extract(body,'$.decision.question'),json_extract(body,'$.question'),
  CASE WHEN kind='chat-message' THEN json_extract(body,'$.text') END,'')`
// A crash after local consent but before dispatch cancels execution only.
// Match permissionCard without changing the saved phase or making it pending again.
const unsent = `kind='chat-permission' AND json_extract(body,'$.tool')='roppo_remote'
  AND json_type(body,'$.approved')='true' AND json_extract(body,'$.remoteDispatch')='reserved'`
const result = `CASE WHEN state='cancelled' AND unsent THEN 'approved'
  WHEN state IN ('denied','answered') THEN state
  WHEN state IN ('cancelled','expired','superseded','resolved') THEN 'closed' ELSE 'approved' END`

// Use the immutable creation time and ID so simultaneous requests and concurrent decisions cannot shift offsets.
export function approvalHistory(store:Store, conversation:string, cursor?:HistoryCursor, filter:HistoryFilter={}) {
  const page=approvalHistoryPage(store,conversation,cursor,filter)
  return {...page,items:page.items.map(({conversationId:_,...item})=>item)}
}

// A single filtered pass for the work center, with the same archive predicate,
// stable cursor and projection as the original per-conversation history.
export function approvalHistoryPage(store:Store, conversation:string|string[], cursor?:HistoryCursor, filter:HistoryFilter={}) {
  const single=typeof conversation==='string'
  const match=' IN (SELECT value FROM visible_chats)'
  const context=single?'':'visible_chats AS (SELECT value FROM json_each(?)),'
  const scope=single?archiveScope:archiveFor(match)
  const source=single?'NULL':`CASE kind WHEN 'approval' THEN ${nativeSource} WHEN 'chat-permission' THEN ${managedSource}
    WHEN 'chat-message' THEN json_extract(body,'$.conversationId') ELSE (${decisionSource(match)} LIMIT 1) END`
  // Only host-projected subjects are searchable. Keep directories, operation
  // IDs, message bodies, raw arguments and change text out of the overview.
  const destination = "json_extract(body,'$.facts.target')"
  const device = "json_extract(body,'$.facts.peer')"
  const display = single ? label : `CASE WHEN kind='chat-permission' AND json_extract(body,'$.tool')='roppo_remote'
    AND json_type(body,'$.facts.peer')='text'
    THEN ${device} || CASE WHEN json_type(body,'$.facts.target')='text' AND length(${destination})>0
      AND ${destination} IS NOT json_extract(body,'$.facts.conversation')
      THEN ' · ' || ${destination} ELSE '' END ELSE ${label} END`
  const reviewedPath=single?'NULL':`CASE WHEN kind='chat-permission'
    AND json_extract(body,'$.tool') IN ('direct_edit','file_patch','file_change')
    AND json_type(body,'$.facts.path')='text' THEN json_extract(body,'$.facts.path') END`
  // The work list distinguishes repeated file proposals without projecting
  // paths, text, revision hashes or the number of lines that actually changed.
  const editCount=single?'NULL':`CASE WHEN kind='chat-permission'
    AND json_extract(body,'$.tool') IN ('direct_edit','file_patch','file_change')
    AND json_extract(body,'$.args.path')=json_extract(body,'$.facts.path')
    AND json_extract(body,'$.args.revision')=json_extract(body,'$.facts.revision')
    THEN CASE WHEN json_type(body,'$.args.edits')='array' THEN json_array_length(body,'$.args.edits')
      WHEN json_type(body,'$.args.oldText')='text' AND json_type(body,'$.args.newText')='text' THEN 1 END END`
  const args=single?[conversation,conversation,conversation,conversation]:[JSON.stringify(conversation)]
  const rows=store.db.prepare(`WITH ${context} archive AS (
    SELECT kind,id,${source} AS conversation,${created} AS at,${display} AS label,${state} AS state,${reviewedPath} AS subject,
      ${unsent} AS unsent, ${editCount} AS editCount,
      CASE WHEN json_extract(body,'$.fileReview.state') IS NOT NULL THEN json_extract(body,'$.text') END AS name,
      coalesce(json_extract(body,'$.tool'),json_extract(body,'$.native.method'),'') AS tool
    FROM records WHERE ${scope} AND (${created},id)<(?,?)
  ) SELECT *,${result} AS result FROM archive
    WHERE (? IS NULL OR ${result}=?)
      AND instr(lower(label||' '||coalesce(name,subject,'')||' '||tool),lower(?))>0
    ORDER BY at DESC,id DESC LIMIT ?`).all(
      ...args,cursor?.at??Number.MAX_SAFE_INTEGER,cursor?.id??'',filter.result??null,filter.result??null,filter.query??'',pageSize+1)
  const items=rows.slice(0,pageSize).map(row=>({
    conversationId:String(row.conversation??conversation),id:String(row.id),createdAt:Number(row.at),kind:String(row.kind),state:String(row.state),result:row.result as HistoryResult,
    ...(typeof row.editCount==='number' && row.editCount>0 && row.editCount<=48 && {proposedEdits:row.editCount}),
    label:String(row.name||row.label||String(row.subject??'').split('/').at(-1)||'').slice(0,360),tool:String(row.tool||''),
  }))
  const last=items.at(-1)
  return {items,next:rows.length>pageSize && last ? {at:last.createdAt,id:last.id} : null}
}

export function approvalHistoryItem(host:Runtime, conversation:string, id:string) {
  const row=host.store.db.prepare(`SELECT kind,body FROM records WHERE id=? AND ${archiveScope}`).get(id,conversation,conversation,conversation,conversation)
  if(!row)throw new ChatError('approval_missing','Approval record not found.',404)
  return entry(host,conversation,String(row.kind),String(row.body))
}
