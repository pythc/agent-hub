import { storedToolIdentity, currentToolName } from './tool-names.ts'
import { HostedApprovalGate, type HostedApproval } from '#roppo-harness'
import { stableDigest } from './sources.ts'
import { terminalFacts, terminalInput } from './terminal-contract.ts'
import type { ToolConnection } from './connector-config.ts'
import type { PeerReceipt, PeerWrite } from './roppo-peers/contract.ts'
import { consentFor, recoverPeerLedger, dispatchedReceipt } from './roppo-peers/journal.ts'
import type { Store } from './store.ts'
import type { ToolContent } from './model.ts'
import type { ApprovalOrigin } from './approvals.ts'
import { desktopNeedsApproval } from './cua-desktop.ts'

export type ApprovalMode = 'ask' | 'full'
export type PermissionActor = ApprovalOrigin & {
  triggerId: string
  ticketId?: string
  agentId?: string
  mode: ApprovalMode
}
export type ToolResult = {
  success: boolean
  permission?: 'pending' | 'denied' | 'uncertain' | 'cancelled'
  contentItems: ToolContent[]
}
type Phase = 'pending' | 'approved' | 'denied' | 'executing' | 'complete' | 'uncertain' | 'cancelled'
export interface PermissionAction {
  id: string
  actor: PermissionActor
  tool: string
  args: Record<string, unknown>
  facts: Record<string, string>
  phase: Phase
  createdAt: number
  decidedAt?: number
  notice?: string
  jobId?: string
  automatic: boolean
  approved?: boolean
  receipt?: ToolResult
  retryTrigger?: string
  supersededByInput?: string
  /** Latest authorized local invocation with these exact arguments, including the first one. */
  latestShellAction?: string
  /** Logical Direct team operation, independent of which assistant holds permission. */
  effectId?:string
  effectTarget?:string
  connectorReceiptId?:string
  /** Explicit absence of dispatch is known only for approvals claimed by a peer-aware controller. */
  remoteDispatch?: 'reserved' | 'started'
  /** Local activity IDs only. A deferred approval can resume in a different invocation. */
  remoteRequestCallId?: string
  remoteExecutionCallId?: string
  /** Optional host tool invocation. Never used for decisions, retries or effect identity. */
  publicationCallId?:string
}
export const permissionInstructions =
  'The host enforces the permission mode. A pending approval defers only that operation. Continue independent steps within your role while the action awaits a decision. Return waiting only when the remaining work depends on a decision. Never poll or resubmit a pending operation. After denial do not perform the operation another way. For Chat tools with pendingNotice, author the notice with the operation before requesting it; the host displays it only if a decision is needed. For native requests give a concise user-facing reason or question in their language and use the appropriate word for approval or answer in that sentence. Do not repeat the notice in a second message. On your next user-facing reply after an approval decision, mention its observed outcome once, in one natural sentence in the user’s language. Approval alone does not establish execution success. If denied, failed, pending or unconfirmed, accurately state that result. Use the actual execution receipt. Explicit requests to review a file or make a user choice still apply.'
export const nativePermissionInstructions =
  'Native permission requests defer the current attempt while the request is in Pending items; the provider withholds that attempt. On a native_permission_decision input, repeat the exact native operation once if approved, or leave it undone if declined.'
const kind = 'chat-permission'
export const unconfirmedEffectMessage = 'An external operation is awaiting confirmation. Verify its saved receipt before completing or retrying this task.'
const result = (state: Phase, id: string, extra?: string): ToolResult => ({
  permission:
    state === 'pending' || state === 'denied' || state === 'uncertain' || state === 'cancelled'
      ? state
      : undefined,
  success: !['denied', 'uncertain', 'cancelled'].includes(state),
  contentItems: [
    {
      type: 'inputText',
      text: JSON.stringify({ permission: state, id, ...(extra ? { message: extra } : {}) }),
    },
  ],
})

/** Expose an operation's outcome while keeping the host's decision and deduplication receipt private. */
export function operationResult(value: ToolResult): ToolResult {
  const {permission,...operation}=value
  const [item]=operation.contentItems
  if(operation.contentItems.length===1&&item?.type==='inputText'){
    const decision=/^\{"permission":"(pending|approved|denied|executing|complete|uncertain|cancelled)","id":"permission:[a-f0-9]{64}"/.exec(item.text??'')?.[1]
    if(decision){
      const text=decision==='complete'?(value.success?'Operation completed.':'Operation failed.'):
        decision==='executing'?'Operation is in progress.':
        decision==='uncertain'?'Operation outcome is uncertain. Check the actual result before retrying.':
        'Operation is unavailable for this request.'
      return {success:(decision==='complete'||decision==='executing')&&value.success,contentItems:[{type:'inputText',text}]}
    }
  }
  // Preserve the host-owned connector mark on an already public read result.
  return 'permission' in value ? operation : value
}

type TeamClaim = {scope:string; previousEffects:ReadonlySet<string>; writePartitions?:ToolConnection['writePartitions']}

function independentTargets(prior:PermissionAction, tool:string, args:Record<string,unknown>,
  facts:Record<string,string>, rules:TeamClaim['writePartitions']) {
  if(!rules || tool!=='connector_tool_call' || prior.tool!==tool || prior.args.connection!==args.connection ||
      prior.args.tool!==args.tool || !facts.version || facts.version!==prior.facts.version)return false
  const rule=rules.find(r=>r.tool===args.tool)
  if(!rule)return false
  const partition=(input:unknown)=>{
    if(!input || typeof input!=='object' || Array.isArray(input) || !Object.hasOwn(input,rule.argument))return
    const key=(input as Record<string,unknown>)[rule.argument]
    if(typeof key==='string' && rule.values.includes(key))return key
  }
  const first=partition(prior.args.arguments),second=partition(args.arguments)
  return first!==undefined && second!==undefined && first!==second
}

// This attempt did not dispatch. Keep the other operation's uncertainty
// separate, including in full-access mode where approval receipts are hidden.
function notSent(prior:PermissionAction,same:boolean):ToolResult {
  return {success:false,...(same && {permission:'uncertain' as const}),contentItems:[{type:'inputText',
    text:JSON.stringify({status:'not_sent',executed:false,priorOperation:prior.effectId,priorState:prior.phase,
      sameOperation:same,message:'This attempt was not sent. Only the prior operation is unresolved. Continue independent work.'})}]}
}

/** Retry IDs and display-only facts are excluded from the durable identity of a Chat operation. */
export function permissionActionId(actor: PermissionActor, tool: string, args: Record<string,unknown>, facts: Record<string,string>) {
  const {requestId, operationId, yieldMs, ...effect} = args
  const {change, ...boundFacts} = facts
  return 'permission:' + stableDigest([
    actor.conversationId, actor.runId, actor.triggerId, actor.ticketId, actor.workerId, actor.agentId, storedToolIdentity(tool), effect, boundFacts,
  ])
}

export function chatShellCallKey(actor: PermissionActor, callId: string) {
  return stableDigest([actor.conversationId, actor.runId, actor.triggerId, actor.ticketId, actor.workerId, actor.agentId, callId])
}

/** A decision authorizes one immutable operation at a particular task origin. No effect runs on the HTTP response path. */
export class ChatPermissions {
  constructor(private store: Store, private currentToolId?: () => string | undefined) {
    recoverPeerLedger(store)
    for (const action of store.list<PermissionAction>(kind)) {
      if (action.phase !== 'executing' && action.phase !== 'uncertain') continue
      if (action.tool === 'roppo_remote' && action.remoteDispatch === 'reserved') {
        this.cancelUnsent(action)
        continue
      }
      if (action.phase === 'executing') this.save({ ...action, phase: 'uncertain' })
      if (action.tool === 'roppo_remote') this.recoverRemoteEffect(action)
    }
  }
  private cancelUnsent(action: PermissionAction) {
    this.save({ ...action, phase: 'cancelled', receipt: result('cancelled', action.id, 'The operation was not sent.') })
  }
  // The caller holds the same transaction that marks the outgoing write as dispatched.
  startRemoteEffect(owner: string, peerId: string, revision: string, fromRunId: string, command: PeerWrite) {
    const rows = this.store.db.prepare(`SELECT body FROM records WHERE kind='chat-permission'
      AND json_extract(body,'$.tool')='roppo_remote' AND json_extract(body,'$.args.operationId')=?`).all(command.operationId)
    if (rows.length !== 1) return false
    const action = JSON.parse(String(rows[0]!.body)) as PermissionAction
    if (action.phase !== 'executing' || action.remoteDispatch !== 'reserved' || action.automatic || !action.approved ||
        action.actor.runId !== fromRunId || stableDigest(action.args) !== stableDigest({ ...command, peerId, revision }) ||
        this.store.get<{ owner: string }>('chat-conversation', action.actor.conversationId)?.owner !== owner) return false
    this.save({ ...action, remoteDispatch: 'started' })
    return consentFor(action, owner, peerId, revision, command, stableDigest([command, true]))
  }
  private recoverRemoteEffect(action: PermissionAction) {
    // Incomplete records stay unresolved. Only the ledger can settle a fenced
    // deletion without the original arguments.
    if (action.remoteDispatch !== 'started' || typeof action.args?.revision !== 'string' ||
        typeof action.actor?.conversationId !== 'string') return
    const owner = this.store.get<{ owner: string }>('chat-conversation', action.actor.conversationId)?.owner
    if (!owner) return
    const saved = dispatchedReceipt(this.store, owner, action)
    if (saved) this.confirmRemoteEffect(owner, action.args.revision, saved)
  }
  bindConnectorReceipt(id:string,connectorReceiptId:string) {
    this.store.atomic(()=>{
      const action=this.get(id)
      if(!action?.effectId || action.phase!=='executing' || action.tool!=='connector_tool_call' ||
          action.connectorReceiptId && action.connectorReceiptId!==connectorReceiptId)
        throw Error('Connector intent is no longer current')
      this.save({...action,connectorReceiptId})
    })
  }
  teamEffects(runId:string) {
    return this.store.db.prepare("SELECT body FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.runId')=? AND json_type(body,'$.effectId')='text'")
      .all(runId).map(row=>JSON.parse(String(row.body)) as PermissionAction)
  }
  private save(action: PermissionAction) {
    this.store.put(kind, action.id, action)
    return action
  }
  get(id: string) {
    return this.store.get<PermissionAction>(kind, id)
  }
  forChat(id: string) {
    return this.store.db
      .prepare(
        "SELECT body FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.conversationId')=? ORDER BY rowid"
      )
      .all(id)
      .map((r) => JSON.parse(String(r.body)) as PermissionAction)
  }
  forWorker(ticketId: string) {
    return this.store.db
      .prepare(
        "SELECT body FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.ticketId')=? AND json_extract(body,'$.phase') IN ('pending','approved')"
      )
      .all(ticketId)
      .map((r) => JSON.parse(String(r.body)) as PermissionAction)
  }
  effectStates(ticketId: string): Phase[] {
    return this.store.db.prepare(
      "SELECT json_extract(body,'$.phase') AS phase FROM records WHERE kind='chat-permission' AND json_extract(body,'$.actor.ticketId')=? AND json_extract(body,'$.phase') IN ('executing','uncertain','complete')"
    ).all(ticketId).map(row => row.phase as Phase)
  }
  hasUnconfirmedEffect(ticketId: string): boolean {
    return this.effectStates(ticketId).some(phase => phase !== 'complete')
  }
  /** Only a fresh authorized resume can retry a provider's explicit refusal.
   * Keep the original receipt immutable and follow the same successor on replay. */
  retryRejectedGitHubEffects(ticketId:string,triggerId:string) {
    const rows=this.store.db.prepare(`SELECT body FROM records WHERE kind='chat-permission'
      AND json_extract(body,'$.actor.ticketId')=? AND json_extract(body,'$.phase')='complete'
      AND json_extract(body,'$.tool') IN ('github_git','github_write')`).all(ticketId)
    for(const row of rows){
      const action=JSON.parse(String(row.body)) as PermissionAction
      const item=action.receipt?.contentItems[0]
      if(action.receipt?.success!==false||action.retryTrigger===triggerId||item?.type!=='inputText'||
        this.store.get('github-refusal-retry',action.id))continue
      let failure
      try{failure=JSON.parse(item.text??'')}catch{continue}
      if(failure?.source==='github'&&failure.status==='access_denied'&&failure.httpStatus===403)
        this.store.put('github-refusal-retry',action.id,{triggerId})
    }
  }
  confirmEffect(id: string, receipt: ToolResult): boolean {
    return this.store.atomic(() => {
      const action = this.get(id)
      if (action?.phase !== 'uncertain' || !receipt.success || receipt.permission) return false
      this.save({ ...action, phase: 'complete', receipt })
      this.store.audit({type:'permission.reconciled',id,ticketId:action.actor.ticketId,tool:action.tool})
      return true
    })
  }
  /** Called only for a verified outgoing receipt. A refusal is also a final outcome. */
  confirmRemoteEffect(owner: string, revision: string, receipt: PeerReceipt): boolean {
    if (!receipt.agent || receipt.state === 'unknown') return false
    return this.store.atomic(() => {
      const rows = this.store.db.prepare(`SELECT body FROM records WHERE kind='chat-permission'
        AND json_extract(body,'$.tool')='roppo_remote' AND json_extract(body,'$.phase')='uncertain'
        AND json_extract(body,'$.args.operationId')=?`).all(receipt.operationId)
      if (rows.length !== 1) return false
      const action = JSON.parse(String(rows[0]!.body)) as PermissionAction
      if (action.args?.revision !== revision || !action.actor?.conversationId ||
          this.store.get<{ owner: string }>('chat-conversation', action.actor.conversationId)?.owner !== owner) return false
      const saved = dispatchedReceipt(this.store, owner, action)
      if (!saved || stableDigest(saved) !== stableDigest(receipt)) return false
      this.save({ ...action, phase: 'complete', receipt: {
        success: receipt.state !== 'rejected', contentItems: [{ type: 'inputText', text: JSON.stringify(receipt) }],
      } })
      this.store.audit({type:'permission.reconciled',id:action.id,tool:action.tool})
      return true
    })
  }
  decide(id: string, accept: boolean, wake: (action: PermissionAction) => void) {
    return this.store.atomic(() => {
      const action = this.get(id)
      if (!action || action.phase === 'cancelled') throw Error('Approval is no longer active')
      if (action.phase !== 'pending') {
        if (action.approved === accept) return
        throw Error('This operation already has a different decision')
      }
      const next = this.save({ ...action, phase: accept ? 'approved' : 'denied', approved: accept, decidedAt: Date.now() })
      wake(next)
    })
  }
  private shellAction(actor: PermissionActor, baseId: string, callId: string, local: boolean, expectedId?: string) {
    const key = chatShellCallKey(actor, callId)
    const prior = this.store.get<{ baseId: string; id: string }>('chat-shell-call', key)
    if (prior) {
      if (prior.baseId !== baseId) throw Error('Shell call identity was reused with different arguments')
      return prior.id
    }
    const first = this.get(baseId)
    let id = first?.latestShellAction ?? baseId
    const last = id === baseId ? first : this.get(id)
    // Old Worker receipts retain their stable request ID. Older Direct receipts
    // lack one, so conservatively bind the first redelivery to the saved effect.
    const legacy = first && !first.latestShellAction && !first.args.requestId
    const originalRequest = first?.args.requestId === callId
    // Only a recorded process exit frees a local command for a new invocation.
    // External effects and unresolved decisions remain bound to their original receipt.
    if (legacy || originalRequest) {
      id = baseId
    } else if (local && first && last?.phase === 'complete' && last.jobId) {
      const job = this.store.get<ShellOutcome>('work', last.jobId)
      if (job?.ticketId === (actor.ticketId ?? 'direct:' + actor.runId)
        && (job.state === 'completed' || job.state === 'failed') && Number.isInteger(job.exitCode)) {
        id = 'permission:' + stableDigest([baseId, key])
      }
    }
    if (expectedId && expectedId !== id) return id
    if (first && (!first.latestShellAction || !originalRequest && first.latestShellAction !== id))
      this.save({ ...first, latestShellAction: id })
    this.store.put('chat-shell-call', key, { baseId, id, conversationId: actor.conversationId, runId: actor.runId, ticketId: actor.ticketId })
    return id
  }
  async run(
    actor: PermissionActor,
    tool: string,
    args: Record<string, unknown>,
    facts: Record<string, string>,
    perform: (id: string) => Promise<ToolResult>,
    expectedId?: string,
    notice?: string,
    shellCallId?: string,
    readShell?: (id: string) => ToolResult | Promise<ToolResult>
  ): Promise<ToolResult> {
    return this.approvalGate.run(this.action(() => actor, tool, args, facts, perform, expectedId, notice, shellCallId, readShell))
  }
  private readonly approvalGate = new HostedApprovalGate()
  action(
    currentActor: () => PermissionActor,
    tool: string,
    args: Record<string, unknown>,
    facts: Record<string, string>,
    perform: (id: string) => Promise<ToolResult>,
    expectedId?: string,
    notice?: string,
    shellCallId?: string,
    readShell?: (id: string) => ToolResult | Promise<ToolResult>,
    team?:TeamClaim
  ): HostedApproval<ToolResult> {
    // Capture the host invocation here. The gate may call claimAction later
    // from the user's approval event, outside the original async context.
    const remoteCallId = tool === 'roppo_remote' ? this.currentToolId?.() : undefined
    const claimAction = () => {
      const actor = currentActor()
      const baseId = permissionActionId(actor, tool, args, facts)
      // The immutable call binding, decision and claim reach SQLite together.
      const claim = this.store.atomic(() => {
        let id = baseId
        if (tool === 'workspace_shell' && shellCallId)
          id = this.shellAction(actor, id, shellCallId, !facts.target && facts.access !== 'network' && !args.network && !args.writePaths && args.access !== 'network', expectedId)
        let action = this.get(id)
        // A revised Router may propose the same unexecuted action again. Older approval jobs stay bound to their own decision.
        while (action?.phase === 'cancelled' && action.supersededByInput) {
          id = 'permission:' + stableDigest([id,action.supersededByInput])
          action = this.get(id)
        }
        let retryTrigger:string|undefined
        while(action?.phase==='complete'&&action.receipt?.success===false){
          const retry=this.store.get<{triggerId:string}>('github-refusal-retry',id)
          if(!retry)break
          retryTrigger=retry.triggerId
          id='permission:'+stableDigest([id,retryTrigger])
          action=this.get(id)
        }
        if (expectedId && expectedId !== id) {
          this.cancel(expectedId)
          return { reply: result('cancelled', expectedId, 'The target or revision changed; request a new decision.') }
        }
        // A local full-access preference never authorizes another Roppo's operations.
        const automatic=actor.mode==='full' && tool!=='roppo_remote'
        // Permission is still actor-bound. This separate key only fences an outstanding
        // effect. Never hand another assistant the previous actor's private receipt.
        let identity:Pick<PermissionAction,'effectId'|'effectTarget'>|undefined
        if(team){
          const {requestId,operationId,yieldMs,...effect}=args
          const target=typeof args.connection==='string'?args.connection:'workspace'
          const effectTarget=stableDigest([team.scope,target])
          // Retry-specific log paths must not turn the same logged task into a new submission.
          const logical=tool==='workspace_shell' && facts.taskId && facts.command
            ? {taskId:facts.taskId,command:facts.command,cwd:facts.cwd} : effect
          const effectId=stableDigest([effectTarget,storedToolIdentity(tool),logical])
          identity={effectId,effectTarget}
          const conflict=this.teamEffects(actor.runId).find(prior=>{
            if(prior.id===id)return false
            const same=prior.effectId===effectId
            if(prior.phase==='uncertain'){
              if(same || target==='workspace' || prior.effectTarget===stableDigest([team.scope,'workspace']))return true
              return prior.effectTarget===effectTarget && !independentTargets(prior,tool,args,facts,team.writePartitions)
            }
            if(!same)return false
            return prior.phase==='executing' || prior.phase==='denied' || prior.phase==='pending' ||
              (team.previousEffects.has(prior.id) && prior.phase==='complete' && prior.receipt?.success)
          })
          if(conflict?.phase==='complete')return {reply:{success:false,contentItems:[{type:'inputText' as const,
            text:'This operation already completed before restart. Use the original receipt. Nothing was repeated.'}]}}
          if(conflict)return {reply:conflict.phase==='denied' ? result('denied',conflict.id)
            : notSent(conflict,conflict.effectId===effectId)}
          if(action?.phase==='uncertain')return {reply:notSent(action,true)}
        }
        if (!action) {
          action = this.save({
            id,
            actor,
            tool,
            args,
            facts,
            ...identity,
            ...(notice&&!automatic ? {notice} : {}),
            ...(remoteCallId && { remoteRequestCallId: remoteCallId }),
            phase: automatic ? 'approved' : 'pending',
            ...(retryTrigger?{retryTrigger}:{}),
            ...(id === baseId && shellCallId ? { latestShellAction: id } : {}),
            automatic,
            approved: automatic ? true : undefined,
            createdAt: Date.now(),
          })
        }else if(automatic&&action.phase==='pending'){
          action=this.save({...action,actor,notice:undefined,automatic:true,phase:'approved',approved:true})
        }
        if (action.phase !== 'approved') {
          if (action.phase === 'complete' && action.jobId && readShell) {
            const shell = shellReceipt(action)
            if (typeof shell?.output !== 'string' || shell.state === 'starting' || shell.state === 'running')
              return { readId: action.jobId }
          }
          return { reply: action.receipt ?? result(action.phase, id), pendingId: action.phase === 'pending' ? id : undefined }
        }
        // Only the invocation that actually claimed an approved publication
        // can be its source. Pending and replayed calls never replace this ID.
        const publicationCallId = (tool === 'github_git' && args.action === 'push' || tool === 'draft_pr_publish')
          ? this.currentToolId?.() : undefined
        return { action: this.save({ ...action, phase: 'executing',
          ...(tool === 'roppo_remote' && { remoteDispatch: 'reserved' as const }),
          ...(remoteCallId && { remoteExecutionCallId: remoteCallId }), ...(publicationCallId && { publicationCallId }) }) }
      })
      if (claim.reply) return claim.pendingId
        ? { state: 'pending' as const, id: claim.pendingId, result: claim.reply }
        : { state: 'resolved' as const, result: claim.reply }
      if (claim.readId) return { state: 'resolved' as const, result: readShell!(claim.readId) }
      return { state: 'approved' as const, id: claim.action!.id }
    }
    const interrupted = (id: string) => {
      const action = this.get(id)!
      if (tool === 'roppo_remote') {
        // A late transport failure cannot override a verified receipt. Only
        // the durable reservation proves we never crossed the send boundary.
        if (action.phase === 'complete' || action.phase === 'cancelled') return
        if (action.remoteDispatch === 'reserved') return this.cancelUnsent(action)
      }
      this.save({ ...action, phase: 'uncertain' })
      if (tool === 'roppo_remote') this.recoverRemoteEffect(action)
    }
    return {
      claim: claimAction, pending: id => this.get(id)?.phase === 'pending', execute: perform,
      complete: (id, receipt) => {
        const action = this.get(id)!
        if (tool === 'roppo_remote' && (action.phase === 'complete' || action.phase === 'cancelled')) return
        // Retain the outcome, not a second copy of images or full external documents.
        const shell = shellReceipt({...action, receipt})
        const short =
          JSON.stringify(receipt).length <= 12000 &&
          receipt.contentItems.every((item) => item.type === 'inputText')
            ? receipt
            : shell?.id
              ? { success: receipt.success, contentItems: [{type:'inputText' as const,text:JSON.stringify({
                  id:shell.id,state:shell.state,exitCode:shell.exitCode,nextOffset:0
                })}] }
              : { ...result('complete', id), success: receipt.success }
        this.save({ ...action, phase: receipt.permission==='uncertain'?'uncertain':'complete', receipt: short, ...(shell?.id ? {jobId:shell.id} : {}) })
        if (tool === 'roppo_remote' && receipt.permission === 'uncertain') this.recoverRemoteEffect(action)
      },
      notExecuted: tool === 'roppo_remote' ? interrupted : id => this.cancelUnsent(this.get(id)!),
      uncertain: interrupted,
    }
  }
  cancel(id: string) {
    const a = this.get(id)
    if (a && ['pending', 'approved'].includes(a.phase)) this.save({ ...a, phase: 'cancelled' })
  }
  supersedeRouterProposals(conversationId:string,runId:string,inputId:string){
    for(const action of this.forChat(conversationId)){
      if(action.actor.runId===runId&&!action.actor.ticketId&&!action.actor.agentId&&['pending','approved'].includes(action.phase)){
        this.save({...action,phase:'cancelled',supersededByInput:inputId})
      }
    }
  }
}

type ShellOutcome = {id?:string; kind?:string; ticketId?:string; state?:string; exitCode?:number; output?:string}
function shellReceipt(a: PermissionAction): ShellOutcome | undefined {
  if (currentToolName(a.tool) !== 'workspace_shell') return
  try { return JSON.parse(a.receipt?.contentItems[0]?.text ?? 'null') ?? undefined } catch { return }
}
function cloneReceipt(a:PermissionAction){
  if(a.phase!=='complete'||a.tool!=='github_git'||a.args.action!=='clone')return
  try{
    const outcome=JSON.parse(a.receipt?.contentItems[0]?.text??'null')
    if(!outcome||!Number.isSafeInteger(outcome.attempts)||outcome.attempts<1)return
    return {attempts:Number(outcome.attempts),status:String(outcome.status).slice(0,40)}
  }catch{return}
}
function fragmentLineCount(text: string) {
  return String(text ? text.replace(/\n$/, '').split('\n').length : 0)
}

export function permissionCard(a: PermissionAction, store?:Store) {
  const facts: Record<string,string> = { tool: currentToolName(a.tool), ...a.facts }
  // The approval identity includes persisted facts. Derive the preview from the original request on read.
  if (a.tool === 'direct_edit' && typeof a.args.oldText === 'string' && typeof a.args.newText === 'string') {
    facts.oldLines = fragmentLineCount(a.args.oldText)
    facts.newLines = fragmentLineCount(a.args.newText)
  }
  let executionRecorded = true
  let executionState: Phase | 'failed' | 'not_sent' =
    a.phase === 'complete' && a.receipt?.success === false ? 'failed' : a.phase
  if (a.phase === 'cancelled' && a.tool === 'roppo_remote' && a.approved === true &&
      !a.automatic && a.remoteDispatch === 'reserved') executionState = 'not_sent'
  if (store && a.tool === 'roppo_remote' && (a.phase === 'complete' || a.phase === 'uncertain') &&
      (a.remoteDispatch === 'started' || a.receipt?.success)) {
    // The saved model result cannot prove delivery if the original binding is lost.
    const owner = store.get<{owner: string}>('chat-conversation', a.actor.conversationId)?.owner
    const receipt = owner ? dispatchedReceipt(store, owner, a) : undefined
    executionState = !receipt || receipt.state === 'unknown' ? 'uncertain'
      : receipt.state === 'rejected' ? 'failed' : 'complete'
  }
  if (a.phase === 'complete' && currentToolName(a.tool) === 'workspace_shell') {
    const receipt = shellReceipt(a)
    const jobId = a.jobId ?? receipt?.id
    const job = jobId && store?.get<ShellOutcome>('work',jobId)
    const shell = job && (job.kind === undefined || job.kind === 'shell') && (job.id === undefined || job.id === jobId) &&
      job.ticketId === (a.actor.ticketId ?? 'direct:' + a.actor.runId) ? job : receipt
    if (shell?.state === 'interrupted') executionState = 'uncertain'
    else if (shell?.state === 'cancelled') executionState = 'cancelled'
    else if (shell?.state === 'failed' || (typeof shell?.exitCode === 'number' && shell.exitCode !== 0)) executionState = 'failed'
    else if (shell?.state === 'running' || shell?.state === 'starting') executionState = 'executing'
    // On older approvals 'complete' can mean only that the grant was consumed.
    // Preserve the historical phase without reporting a successful command.
    else if (executionState === 'complete' && shell?.state !== 'completed' &&
        shell?.state !== 'succeeded' && shell?.exitCode !== 0) executionRecorded = false
  }
  const state =
    a.phase === 'pending'
      ? 'pending'
      : a.phase === 'denied'
        ? 'denied'
        : a.phase === 'cancelled' && executionState !== 'not_sent'
          ? 'expired'
          : 'approved'
  return {
    id: a.id,
    ticketId: a.actor.ticketId ?? a.actor.runId,
    runId: a.actor.runId,
    workerId: a.actor.workerId,
    createdAt: a.createdAt,
    executionState,
    ...(!executionRecorded && {executionRecorded:false as const}),
    clone:cloneReceipt(a),
    automatic:a.automatic,
    notice: a.notice,
    state: state as 'pending' | 'approved' | 'denied' | 'expired',
    method: 'roppo/tool',
    facts,
    questions: [],
    expiresAt: null,
  }
}

const interactiveBrowser = new Set(['click', 'fill', 'press', 'login'])
const routerActions: Readonly<Record<string, ReadonlySet<string>>> = {
  workspace_browser: interactiveBrowser,
  workspace_terminal: new Set(['open', 'run', 'interrupt', 'close']),
  worker_manage: new Set(['destroy', 'cancel', 'retire', 'rebuild']),
  router_knowledge: new Set(['delete', 'restore']),
  router_manage: new Set(['run.cancel']),
  router_goal: new Set(['cancel']),
}
export function routerRisk(tool: string, args: Record<string, unknown>) {
  if (tool==='workspace_terminal' && routerActions.workspace_terminal!.has(String(args.action)))
    return terminalFacts(terminalInput.parse(args))
  if (routerActions[tool]?.has(String(args.action))) return actionFacts(tool, args)
}
export function actionFacts(tool: string, args: Record<string, unknown>): Record<string, string> {
  const { requestId, operationId, yieldMs, ...argsToShow } = args
  const facts: Record<string, string> = { tool }
  if (typeof args.action === 'string') facts.action = args.action
  if (tool === 'workspace_browser' || tool === 'browser_control') {
    for (const field of ['sessionId', 'tabId', 'ref', 'revision', 'key'])
      if (args[field] != null) facts[field] = String(args[field])
  } else if (tool === 'desktop_control') {
    const target = args.arguments as Record<string,unknown> | undefined
    for (const field of ['app','pid','window_id'])
      if (typeof target?.[field] === 'string' || typeof target?.[field] === 'number') facts[field] = String(target[field])
    if(args.action==='start_recording')facts.target='Primary display'
  } else {
    facts.change = JSON.stringify(argsToShow, (key, value) =>
      /^(password|token|api[_-]?key|authorization|secret|cookie|headers)$/i.test(key) ? '•••' : value
    )
  }
  return facts
}
export function workerRisk(tool: string, args: Record<string, unknown>) {
  if (
    ['draft_pr_publish', 'pr_review_respond'].includes(tool) ||
    (tool === 'desktop_control' && desktopNeedsApproval(args.action)) ||
    (tool === 'browser_control' && interactiveBrowser.has(String(args.action)))
  )
    return actionFacts(tool, args)
}
