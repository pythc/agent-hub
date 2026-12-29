import { join } from 'node:path'
import { z } from 'zod'
import type { ChatConversation, ChatMessage, ChatRun } from './chat.ts'
import { checkpointForkHistory } from './chat-checkpoints.ts'
import { branchOutcome } from './chat-work-center.ts'
import { ChatError } from './chat-errors.ts'
import { visibleWorkbenchPath } from './chat-workbench-files.ts'
import { hostPrivateFiles } from './private-files.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import type { WorkspaceChange } from '../web/shared/workspace-changes.ts'

const point = z.string().min(3).max(640)
const version = z.string().regex(/^[a-f0-9]{64}$/)
const path = z.string().refine(visibleWorkbenchPath)
const pin = z.object({point,version}).strict()
const paths = z.array(path).min(1).max(100).refine(list => new Set(list).size === list.length)
export const checkpointWorkspace = pin.extend({onto:pin.optional(),paths:paths.optional()})
  .strict().refine(input => !!input.onto === !!input.paths)
export type CheckpointWorkspace = z.infer<typeof checkpointWorkspace>
type Pin = z.infer<typeof pin>
type Snapshot = Pin & {at:number;kind:'initial'|'reply'|'manual'}
type Stored = Snapshot & {
  conversationId:string; binding:string
  messageId?:string; runId?:string; digest?:string
}
const recordKind = 'chat-workspace-snapshot'
const key = (id:string,point:string) => stableDigest([recordKind,id,point])
const unavailable = () => new ChatError('snapshot_unavailable','The saved workspace version is unavailable.',404)
const busy = () => new ChatError('snapshot_busy','Wait until the workspace is idle and all terminal sessions have exited.')
const changed = () => new ChatError('snapshot_changed','The selected workspace version changed. Refresh and choose it again.')
const binding = (c:ChatConversation) => stableDigest([c.id,c.owner,c.createdAt,c.sourceId,c.actor,c.project,c.directPrepared?.sourceRoot,c.directPrepared?.cwd])
const messageDigest = (m:ChatMessage) => stableDigest([m.id,m.runId,m.conversationId,m.createdAt,m.sequence,m.text,m.status])
const finalReply = (m:ChatMessage) => m.role==='assistant' && m.status==='complete' && !!m.text.trim() &&
  !m.opening && !m.commentary && !m.planningOnly && !m.recipient
const label = (id:string,s:Snapshot) => ({point:s.point,version:stableDigest([id,s.version]),kind:s.kind,at:s.at})
const manualId = (operation:string) => 's:'+operation
const initial = 'base'

/** The version is copied from an already completed runtime checkpoint at settle.
 * Never infer an earlier file state from the newest checkpoint or from activity timestamps.
 * The small association lives outside chat messages, fork fingerprints and replay inputs. */
export class CheckpointWorkspaces {
  constructor(private host:Runtime,private conversation:(id:string,owner:string)=>ChatConversation) {
    // Preview, history and retry checks run on the request thread. Index only
    // actual branches so they never need to parse unrelated conversations.
    host.store.db.exec(`
      CREATE INDEX IF NOT EXISTS chat_workspace_snapshots ON records(json_extract(body,'$.conversationId'))
        WHERE kind='chat-workspace-snapshot';
      CREATE INDEX IF NOT EXISTS chat_workspace_branches ON records(
        json_extract(body,'$.fork.parent'),json_extract(body,'$.owner'),json_extract(body,'$.fork.point'))
        WHERE kind='chat-conversation' AND json_extract(body,'$.fork.parent') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS chat_workspace_fork_operations ON records(
        json_extract(body,'$.fork.operation'),json_extract(body,'$.owner'))
        WHERE kind='chat-conversation' AND json_extract(body,'$.fork.operation') IS NOT NULL;
    `)
  }
  remember(run:ChatRun,messageId:string,saved:{version:string;at:number}){
    const {store}=this.host
    const c=store.get<ChatConversation>('chat-conversation',run.conversationId)
    const message=store.get<ChatMessage>('chat-message',messageId)
    if(!c?.directPrepared || c.executionMode!=='direct' || c.archived || c.deletedAt!==undefined ||
      !message || message.conversationId!==c.id || message.runId!==run.id || !finalReply(message))return
    const point='m:'+messageId,id=key(c.id,point)
    if(!store.get(recordKind,id)){
      const snapshot:Stored={...saved,kind:'reply',conversationId:c.id,binding:binding(c),point,
        runId:run.id,messageId,digest:messageDigest(message)}
      store.put(recordKind,id,snapshot)
    }
  }
  private grant(id:string,owner:string) {
    const c=this.conversation(id,owner)
    const source=this.host.sources.get(c.sourceId)?.config
    if(c.archived || !source?.enabled || !source.capabilities.events || !source.allowedActors.includes(c.actor) ||
      !this.host.chat.acceptsProjectSource(c.sourceId,c.executionMode,c.directModel?.backendId,c.actor))
      throw new ChatError('project_source_unavailable','The source of this conversation is unavailable.')
    return c
  }
  private activeWorkspace(c:ChatConversation){
    if(c.executionMode!=='direct'||!c.directPrepared)return
    const record=this.host.direct.workspaces.manager.get(c.id)
    if(record && record.session===c.id && !record.parent && record.status==='active' &&
      record.source===c.directPrepared.sourceRoot && record.cwd===c.directPrepared.cwd)return record
  }
  private managed(id:string,owner:string){
    const c=this.grant(id,owner),record=this.activeWorkspace(c)
    if(!record || record.cwd!==this.host.chat.workbenchRoot(id,owner))throw unavailable()
    return {c,record,git:this.host.direct.workspaces.manager.gitFor(id)}
  }
  private usable(c:ChatConversation,s:Stored) {
    if(s.conversationId!==c.id || s.binding!==binding(c) || this.host.memory.cleanup.blocked(recordKind,key(c.id,s.point),s))return false
    if(s.kind==='manual')return true
    if(s.kind!=='reply' || !s.messageId || !s.runId || s.point!=='m:'+s.messageId)return false
    const m=this.host.store.get<ChatMessage>('chat-message',s.messageId)
    const r=this.host.store.get<ChatRun>('chat-run',s.runId)
    return !!m && m.conversationId===c.id && m.runId===s.runId && finalReply(m) &&
      !!r && r.conversationId===c.id && !this.host.memory.cleanup.blocked('chat-run',s.runId,r) &&
      !this.host.memory.cleanup.blocked('chat-message',m.id,m) && s.digest===messageDigest(m)
  }
  private saved(c:ChatConversation,point:string){
    const entry=this.host.store.get<Stored>(recordKind,key(c.id,point))
    return entry && entry.point===point && this.usable(c,entry) ? entry : undefined
  }
  private resolve(c:ChatConversation,base:string,p:Pin){
    const s:Snapshot|undefined=p.point===initial?{kind:'initial',point:initial,version:base,at:0}:this.saved(c,p.point)
    if(!s)throw unavailable()
    if(label(c.id,s).version!==p.version)throw changed()
    return s.version
  }
  private branches(c:ChatConversation,point:string){
    const rows=this.host.store.db.prepare("SELECT body FROM records WHERE kind='chat-conversation' AND json_extract(body,'$.fork.parent')=? AND json_extract(body,'$.fork.point')=? AND json_extract(body,'$.owner')=? ORDER BY rowid DESC").all(c.id,point,c.owner)
    return rows.flatMap(row=>{
      const child=JSON.parse(String(row.body)) as ChatConversation
      if(child.archived || child.deletedAt!==undefined || this.host.memory.cleanup.blocked('chat-conversation',child.id,child))return []
      return [{id:child.id,title:child.title,at:child.createdAt,seed:child.directSeed && stableDigest([c.id,child.directSeed])}]
    })
  }
  preview(id:string,owner:string,point:string){
    const c=this.grant(id,owner)
    const history=checkpointForkHistory(this.host,c,point)
    const managed=!!this.activeWorkspace(c)
    const saved=managed && this.saved(c,point)
    const branchCount=this.branches(c,point).length
    return {count:history.history.length,truncated:!!history.truncated,
      files:c.executionMode==='direct'?this.host.direct.workspaces.needsProject(c)?'current':'none':'shared',
      ...(saved && {snapshot:label(id,saved)}),comparisons:managed || branchCount>0,canSave:managed,branchCount}
  }
  outcome(id:string,owner:string){
    return branchOutcome(this.host,this.grant(id,owner))
  }
  options(id:string,owner:string,point:string,before?:string){
    const c=this.grant(id,owner)
    checkpointForkHistory(this.host,c,point)
    const branches=this.branches(c,point)
    const record=this.activeWorkspace(c)
    if(!record)return {branches,snapshots:[],canSave:false}
    if(record.cwd!==this.host.chat.workbenchRoot(id,owner))throw unavailable()
    const db=this.host.store.db
    const cursor=before?db.prepare("SELECT rowid FROM records WHERE kind='chat-workspace-snapshot' AND id=?")
      .get(key(c.id,before))?.rowid:Number.MAX_SAFE_INTEGER
    if(typeof cursor!=='number')throw unavailable()
    const rows=db.prepare("SELECT body FROM records WHERE kind='chat-workspace-snapshot' AND json_extract(body,'$.conversationId')=? AND rowid<? ORDER BY rowid DESC LIMIT 41").all(id,cursor)
    const page=rows.slice(0,40).map(row=>JSON.parse(String(row.body)) as Stored)
    const snapshots=page.filter(item=>this.usable(c,item)).map(item=>label(id,item))
    if(!before)snapshots.push(label(id,{point:initial,at:0,kind:'initial',version:record.base}))
    const current=!before && this.saved(c,point)
    return {branches,snapshots,canSave:true,...(!before && {snapshot:current?label(id,current):null}),
      ...(rows.length>40 && {before:page.at(-1)?.point})}
  }
  private captureGuard(c:ChatConversation,generation:number,authorize:()=>void,signal:AbortSignal){
    const {id,owner}=c
    return ()=>{
      signal.throwIfAborted()
      authorize()
      const {c:current,record}=this.managed(id,owner)
      if(binding(current)!==binding(c) || current.sequence!==c.sequence || record.generation!==generation ||
        record.publication || this.host.direct.workspaceInUse(id) || this.host.work.workspaceBusy(record.cwd) ||
        this.host.terminals.list(this.host.chat.terminalScope(id,owner)).sessions.some(session=>!session.exited))throw busy()
    }
  }
  async save(id:string,owner:string,operation:string,authorize:()=>void,signal:AbortSignal){
    authorize()
    const point=manualId(operation),request=key(id,point)
    const {c,record}=this.managed(id,owner)
    const saved=this.saved(c,point)
    if(saved)return label(id,saved)
    const guard=this.captureGuard(c,record.generation,authorize,signal)
    guard()
    const savedVersion=await this.host.memory.cleanup.duringWorkspaceCopy(id,
      ()=>this.host.direct.workspaces.manager.saveSnapshot(id,guard,signal)).catch(error=>{
      if(error instanceof ChatError)throw error
      guard()
      throw new ChatError('snapshot_failed','The workspace changed or could not be saved. Try again.')
    })
    guard()
    const previous=this.saved(c,point)
    if(previous)return label(id,previous)
    if(this.host.store.get(recordKind,request))throw unavailable()
    const snapshot:Stored={conversationId:id,point,kind:'manual',binding:binding(c),version:savedVersion.id,at:Date.now()}
    this.host.store.put(recordKind,request,snapshot)
    return label(id,snapshot)
  }
  /** A default fork copies current files but is not a runtime recovery event.
   * Share lazy preparation with retries, then require the same idle binding
   * through capture, copy and publication, including after a dispatch replay. */
  async inheritCurrent(id:string,owner:string,child:string,operation:string,authorize:()=>void,signal:AbortSignal){
    signal.throwIfAborted()
    authorize()
    const before=this.grant(id,owner),manager=this.host.direct.workspaces.manager
    if(this.host.direct.workspaceInUse(id,{allowPreparation:true}))throw busy()
    // A recorded cwd can outlive a missing checkout. Reuse normal preparation
    // so recovery restores the parent from its runtime version before capture.
    await this.host.chat.prepareWorkbench(id,owner,signal)
    const {c,record,git}=this.managed(id,owner)
    if(c.sequence!==before.sequence || c.createdAt!==before.createdAt || c.sourceId!==before.sourceId ||
      c.project!==before.project || c.actor!==before.actor || c.directSeed!==before.directSeed)throw busy()
    const guard=this.captureGuard(c,record.generation,authorize,signal)
    guard()
    try{
      const {id:seed}=await manager.saveSnapshot(id,guard,signal,'chat-fork/'+operation)
      const target=manager.gitFor(child)
      await git.sealed(seed)
      guard()
      await target.inherit(git,seed)
      guard()
      await target.checkedSeed(seed,signal)
      guard()
      return {seed,guard}
    }catch(error){
      if(error instanceof ChatError)throw error
      guard()
      throw new ChatError('snapshot_failed','The workspace could not be copied. Try again.')
    }
  }
  private files(c:ChatConversation){
    const blocked=new Set(hostPrivateFiles())
    return (name:string)=>visibleWorkbenchPath(name) && !blocked.has(join(c.directPrepared!.cwd,name)) &&
      !blocked.has(join(c.directPrepared!.sourceRoot,name))
  }
  private versions(id:string,owner:string,from:Pin,to?:Pin){
    const {git,record,c}=this.managed(id,owner)
    const before=this.resolve(c,record.base,from)
    const after=to && this.resolve(c,record.base,to)
    return {git,before,after,visible:this.files(c)}
  }
  async compare(id:string,owner:string,query:z.infer<typeof compareQuery>,authorize:()=>void,signal:AbortSignal){
    const {from,fromVersion,to,toVersion,path,offset,q}=query
    const check=()=>{
      authorize()
      signal.throwIfAborted()
      return this.versions(id,owner,{point:from,version:fromVersion},{point:to,version:toVersion})
    }
    const {git,before,after,visible}=check()
    if(path){
      if(!visible(path))throw unavailable()
      const result=await git.reviewFile(before,after!,path,signal).catch(()=>{throw unavailable()})
      if(!check().visible(path))throw unavailable()
      return result
    }
    const entries=await git.review(before,after!,signal).catch(()=>{throw unavailable()})
    const current=check()
    // Filtering and pagination must not hide a deletion from the full-copy
    // summary. Never count private paths or disclose their names.
    const files:WorkspaceChange[]=[],counts={A:0,M:0,D:0},term=q?.toLowerCase()
    let total=0,matched=0
    for(const {regular,status,path,needsDirectory,intentToAdd} of entries){
      if(!regular || !current.visible(path) || !visible(path) || (status!=='A' && status!=='M' && status!=='D'))continue
      total++
      counts[status]++
      if(term && !path.toLowerCase().includes(term))continue
      if(matched>=offset && files.length<100)
        files.push({path,status,...(needsDirectory && {needsDirectory}),...(intentToAdd && {intentToAdd})})
      matched++
    }
    return {files,counts,total,matched,more:matched>offset+files.length,omitted:total!==entries.length,identical:before===after}
  }
  validateSelection(id:string,owner:string,w:CheckpointWorkspace){
    const versions=this.versions(id,owner,w,w.onto)
    if(w.paths?.some(name=>!versions.visible(name)))throw unavailable()
    return versions
  }
  async inherit(id:string,owner:string,child:string,w:CheckpointWorkspace,authorize:()=>void,signal:AbortSignal) {
    const check=()=>{
      authorize()
      signal.throwIfAborted()
      return this.validateSelection(id,owner,w)
    }
    const {git,before,after}=check()
    const target=this.host.direct.workspaces.manager.gitFor(child)
    try {
      if(w.paths && after) {
        const result=await target.inheritSelection(git,after,before,w.paths,signal)
        check()
        return result.id
      }
      await git.sealed(before)
      check()
      await target.inherit(git,before)
      await target.checkedSeed(before,signal)
    } catch(error) {
      if(error instanceof ChatError)throw error
      check()
      if(w.paths)throw new ChatError('snapshot_conflict','Could not restore this selection in a new copy. Refresh or choose a full version.')
      throw unavailable()
    }
    check()
    return before
  }
}

const compareQuery = z.object({
  from:point,fromVersion:version,to:point,toVersion:version,path:path.optional(),
  q:z.string().max(500).optional(),offset:z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
}).strict()

export const snapshotRoute = /^\/api\/chat\/conversations\/([a-f0-9-]{36})\/checkpoints\/(preview|versions|comparison|outcome)$/
export async function snapshotRequest(
  snapshots:CheckpointWorkspaces,id:string,owner:string,route:string,method:string,
  query:URLSearchParams,body:()=>Promise<unknown>,authorize:()=>void,signal:AbortSignal,
) {
  authorize()
  const input=Object.fromEntries(query)
  if(method==='GET'){
    if(route==='outcome'){
      z.object({}).strict().parse(input)
      return snapshots.outcome(id,owner)
    }
    if(route==='preview')return snapshots.preview(id,owner,z.object({point}).strict().parse(input).point)
    if(route==='versions'){
      const params=z.object({point,before:point.optional()}).strict().parse(input)
      return snapshots.options(id,owner,params.point,params.before)
    }
    if(route==='comparison')return snapshots.compare(id,owner,compareQuery.parse(input),authorize,signal)
  }
  if(method==='POST' && route==='versions'){
    const {operationId}=z.object({operationId:z.string().uuid()}).strict().parse(await body())
    return snapshots.save(id,owner,operationId,authorize,signal)
  }
  throw new ChatError('method_not_allowed','Unsupported workspace operation.',405)
}
