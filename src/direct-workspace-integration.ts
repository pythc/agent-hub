import type { ChatRun } from './chat.ts'
import { textPage } from './context-budget.ts'
import { assistantIdentity } from './direct-assistant-sessions.ts'
import { checkCommand } from './direct-execution-policy.ts'
import { fileDigest, patchInput, fileBytes, listPage, listInput, readInput, readPage, sourceText, newFileSnapshot } from './direct-files.ts'
import { inspectImage, viewImageTool } from './direct-images.ts'
import { assistantJobInput, jobImageInput, receivedFile } from './direct-job-tools.ts'
import { response } from './direct-tool-results.ts'
import { directTicket as ticket } from './direct-turn-recovery.ts'
import type { ChildInput, DirectTurnAccess, DirectEffects } from './direct-turn-state.ts'
import type { DirectWorkspaces } from './direct-workspaces.ts'
import { executionProfile } from './execution-profile.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import { directHostCommandsAllowed, type WorkItem, type WorkOwner } from './work.ts'
import { type PeerTeam, type PeerLetter, verificationSummary, type VerificationAttempt } from '#roppo-harness'
import { realpathSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

type VerificationLog=VerificationAttempt & {attempts?:VerificationAttempt[]}

interface WorkspaceAccess extends DirectTurnAccess, DirectEffects {
  checkPeerGrant(owner: WorkOwner, room: PeerTeam, letter: Pick<PeerLetter, 'from' | 'to' | 'sourceActivation' | 'question'>, signal: AbortSignal): Promise<void>
}

/** Snapshot grants, verified publication and recovery for a single runtime. */
export class DirectWorkspaceIntegration {
  private readonly publishing = new Set<string>()

  constructor(
    private readonly host: Pick<Runtime, 'chat' | 'config' | 'memory' | 'store' | 'terminals' | 'work'>,
    private readonly workspaces: DirectWorkspaces,
    private readonly turn: WorkspaceAccess,
  ) {}

  fenced(session: string) {
    return this.publishing.has(session) || !!this.workspaces.manager.get(session)?.publication
  }

  async readWorkspace(owner: WorkOwner, args: unknown, signal: AbortSignal) {
    const {id,path,offset,limit,cursor,snapshot}=assistantJobInput.parse(args)
    if(snapshot){
      const shared=await this.readableSnapshot(owner,id,snapshot,signal)
      if(!path)return response({snapshot,files:shared.files})
      const file=shared.files.find(f=>f.path===path)
      if(!file)throw Error('File not shared in this snapshot')
      const session=this.turn.context(owner.assignmentId).conversation.id
      const root=await this.workspaces.manager.readSnapshot(session,shared.version,signal)
      const page=await readPage(root,readInput.parse({path,offset,limit:Math.max(4,Math.min(limit,20000))}),signal)
      const actual='revision' in page ? page.revision : fileDigest(await fileBytes(root,path,file.bytes))
      if(actual!==file.revision)throw Error('Snapshot file does not match the published revision')
      await this.readableSnapshot(owner,id,snapshot,signal)
      this.turn.assert(owner,signal)
      return response({...page,snapshot,revision:file.revision})
    }
    if(!this.turn.toolAllowed(owner,path?'direct_read':'direct_list'))throw Error('Workspace access ended')
    const root=await this.resultWorkspace(owner,id,signal)
    return response(path ? await readPage(root,readInput.parse({path,offset,limit:Math.max(4,Math.min(limit,20000))}),signal)
      : await listPage(root,listInput.parse({offset,limit:Math.min(limit,100),cursor}),signal))
  }

  async freezeReport(owner:WorkOwner,paths:string[],signal:AbortSignal){
    const {run,conversation}=this.turn.context(owner.assignmentId)
    const id=owner.agentId,m=this.workspaces.manager
    const check=()=>{
      this.turn.assert(owner,signal)
      if(!id || run.startPlan || run.delegationGrant?.scope==='files' || !this.turn.toolAllowed(owner,'direct_read') ||
        !this.turn.toolAllowed(owner,'report_checkpoint') || m.child(conversation.id,id).parent!==conversation.id ||
        this.turn.childMounts.get(id)?.mount.cwd!==owner.cwd || m.checkedPath(id,true)!==owner.cwd)
        throw Error('No active private project workspace for this snapshot')
    }
    check()
    const files=[]
    let remaining=16*1024*1024
    for(const path of paths){
      const bytes=await fileBytes(owner.cwd,path,remaining)
      remaining-=bytes.length
      files.push({path,bytes})
    }
    // Recheck the set after the last read. Each individual open uses the same
    // regular-file, path and identity checks as ordinary project reads.
    for(const file of files){
      if(!file.bytes.equals(await fileBytes(owner.cwd,file.path,file.bytes.length)))throw Error('Shared files changed while reading. Retry when ready.')
    }
    check()
    const frozen=await m.freezeFiles(conversation.id,id!,files,signal)
    check()
    return frozen
  }

  // A note or peer offer grants access only to this recipient activation. Resolve the
  // original publisher on every read, without granting live workspace or report access.
  async attachmentAccess(parent:WorkOwner,target:string,ref:{id:string;snapshot:number},signal:AbortSignal){
    const active=this.turn.active.get(parent.assignmentId)
    const verify=()=>{
      const receiver=this.host.work.agentItem(parent,target)
      const source=this.host.work.agentItem(parent,ref.id)
      const actor=this.turn.actors.get(target)
      if(parent.agentId || !active?.template?.artifactReports || target===ref.id ||
        receiver.state!=='running' || source.userStopped || receiver.userStopped ||
        !actor?.input.project || actor.owner.assignmentId!==parent.assignmentId ||
        !this.turn.toolAllowed(parent,'assistant_message') ||
        !['assistant_message','job_control','direct_read'].every(name=>actor.tools.includes(name) && this.turn.toolAllowed(actor.owner,name)))
        throw Error('Snapshot attachment requires an active project sibling with matching read access')
      return {from:assistantIdentity(source),to:assistantIdentity(receiver)}
    }
    const ids=verify()
    const snapshot=await this.sharedSnapshot(parent,ref.id,ref.snapshot)
    await this.turn.checkPeerGrant(parent,active!.peers,ids,signal)
    const current=verify()
    if(current.from!==ids.from || current.to!==ids.to ||
      active!.peers.member(ids.from)?.activation!==ref.id || active!.peers.member(ids.to)?.activation!==target)
      throw Error('Snapshot attachment activation changed')
    return snapshot
  }

  private async readableSnapshot(owner:WorkOwner,id:string,snapshot:number,signal:AbortSignal){
    if(!owner.agentId)return this.sharedSnapshot(owner,id,snapshot)
    const parent=this.turn.active.get(owner.assignmentId)?.owner
    if(!parent)throw Error('Parent assignment is unavailable')
    const job=this.host.work.agentItem(parent,owner.agentId)
    const receipt=Object.values(job.messageReceipts??{}).find(r=>r.state==='sent' &&
      r.attachment?.id===id && r.attachment.snapshot===snapshot)
    const active=this.turn.active.get(owner.assignmentId)
    const offered=()=>active?.template?.peerFileOffers ? active.peers.receivedFileVersion(id,job.id,snapshot) : undefined
    const version=receipt?.attachment?.version ?? offered()
    if(!version)throw Error('Only explicitly shared snapshots are available')
    const ref=await this.attachmentAccess(parent,job.id,{id,snapshot},signal)
    this.turn.assert(owner,signal)
    if(version!==ref.version || (!receipt?.attachment && offered()!==version))throw Error('Snapshot attachment changed')
    return ref
  }

  // Resolve the recipient's immutable attachment and use the normal new-file path,
  // including approval, patch limits and conflict checks. Never write in the sender's workspace.
  async receivedFilePatch(owner:WorkOwner,input:z.infer<typeof receivedFile>,signal:AbortSignal){
    const {fromSnapshot:source,path,revision}=input
    const access=async()=>{
      this.turn.assert(owner,signal)
      if(!owner.agentId || owner.sandbox!=='workspace-write' || !this.turn.toolAllowed(owner,'file_patch') ||
        !this.turn.active.get(owner.assignmentId)?.template?.peerFileOffers)
        throw Error('A writable project and file sharing are required')
      return this.readableSnapshot(owner,source.id,source.snapshot,signal)
    }
    const shared=await access()
    const file=shared.files.find(f=>f.path===source.path)
    if(!file)throw Error('File not shared in this snapshot')
    if(file.bytes>3*48000)throw Error('Shared file exceeds the text patch limit')
    const {conversation}=this.turn.context(owner.assignmentId)
    const root=await this.workspaces.manager.readSnapshot(conversation.id,shared.version,signal)
    const bytes=await fileBytes(root,source.path,file.bytes)
    if(bytes.length!==file.bytes || fileDigest(bytes)!==file.revision)
      throw Error('Snapshot file does not match the published revision')
    const newText=bytes.toString('utf8')
    if(!bytes.equals(Buffer.from(newText)) || newText.includes('\0') || newText.length>48000)
      throw Error('Copy requires UTF-8 text without NUL, up to 48000 characters')
    const change=patchInput.parse({path,revision,edits:[{oldText:'',newText}]})
    const check=async()=>{
      if((await access()).version!==shared.version)throw Error('Snapshot attachment changed')
      this.turn.assert(owner,signal)
    }
    await check()
    return {change,check,source}
  }

  async sharedSnapshot(owner:WorkOwner,id:string,number:number){
    const {run,conversation}=this.turn.context(owner.assignmentId)
    if(owner.agentId || run.startPlan || run.delegationGrant?.scope==='files' ||
        !this.turn.toolAllowed(owner,'direct_read') || !this.turn.toolAllowed(owner,'job_control'))
      throw Error('Snapshot requires parent project read access')
    const item=await this.workspaceJob(owner,id)
    const snapshot=item.reportCheckpoints?.[number-1]?.snapshot
    const record=this.workspaces.manager.child(conversation.id,id)
    if(!snapshot || item.agentId || record.parent!==conversation.id || !record.shared?.includes(snapshot.version))
      throw Error('Unknown shared snapshot. Use the publishing job id and its snapshot number.')
    return snapshot
  }

  private async workspaceJob(owner:WorkOwner,id:string){
    const {run,conversation}=this.turn.context(owner.assignmentId)
    const item=this.host.store.get<WorkItem>('work',id)
    const origin=item && this.host.store.get<ChatRun>('chat-run',item.assignmentId)
    if(!run.allowSubagents || !item || item.kind!=='agent' || !origin ||
        owner.agentId && item.agentId!==owner.agentId ||
        origin.conversationId!==conversation.id || item.ticketId!==ticket(origin.id) || (!owner.agentId && !item.agentId && item.cwd!==owner.cwd) ||
        this.host.memory.cleanup.blocked('work',id,item) || this.host.memory.cleanup.blocked('chat-run',origin.id,origin) ||
        run.delegationGrant?.scope==='files' && origin.id!==run.id)throw Error('Unknown assistant workspace')
    await this.turn.authorizeAssistantOutput(owner,item)
    return item
  }

  async workspaceAction(owner:WorkOwner,args:unknown,signal:AbortSignal,callId:string){
    const {id,action,testCommand,keepCurrent,path,to,snapshot,sourceRevision:requested,targetRevision,offset,limit}=assistantJobInput.parse(args)
    const frozen=snapshot && await this.sharedSnapshot(owner,id,snapshot)
    const entry=frozen ? frozen.files.find(f=>f.path===path) : undefined
    if(frozen && (!entry || (requested && entry.revision!==requested)))throw Error('File or revision not in the shared snapshot')
    const sourceRevision=requested??entry?.revision
    const selective=[path,to,sourceRevision,targetRevision,snapshot].some(v=>v!==undefined)
    if(selective && (action!=='integrate' || !path || !sourceRevision || !targetRevision || owner.agentId))
      throw Error('Single file integration requires path, sourceRevision and targetRevision in the parent workspace.')
    const {conversation,workspace,run}=this.turn.context(owner.assignmentId)
    const m=this.workspaces.manager
    const item=await this.workspaceJob(owner,id)
    const record=m.child(conversation.id,id)
    if((JSON.parse(item.executionPrompt??item.prompt!) as ChildInput).workspaceTask!=='execute' || run.delegationGrant?.scope==='files' || !this.turn.toolAllowed(owner,'job_control'))throw Error('Project workspace grant expired')
    const recoveringSnapshot=action==='recover' && m.get(record.parent!)?.publication?.target===id && m.get(record.parent!)?.publication?.selection?.snapshot
    if(!frozen && !recoveringSnapshot && (this.host.work.mayStillWriteHistory(item) || this.host.work.workspaceBusy(record.cwd)))
      throw Error('Assistant is still using its workspace')
    const verification=()=>this.host.store.get<VerificationLog>('workspace-verification',id)
    const attempts=()=>{const log=verification();return log?.attempts ?? (log?[log]:[])}
    if(action==='recover'){
      const recover=async()=>{
        await this.workspaceJob(owner,id)
        const result=await m.recover(conversation.id,id,signal,keepCurrent,this.workspaces.environment(workspace.settings,owner.cwd))
        const saved=m.child(conversation.id,id)
        const test=verification()
        return response({id,status:result.status,...('selection' in result && result.selection && {selection:result.selection,scope:'file'}),checkpoint:saved.checkpoint,...(saved.checkpointError && {checkpointWarning:saved.checkpointError}),
          ...(test && {verification:{...verificationSummary(attempts()),...textPage(test.output??'',offset,limit)}}),
          ...(saved.conflicts?.length && {conflictCount:saved.conflicts.length,conflicts:saved.conflicts.slice(offset,offset+Math.min(50,limit))})})
      }
      if(!keepCurrent)return recover()
      if(!this.turn.toolAllowed(owner,'file_patch') || owner.sandbox!=='workspace-write')throw Error('Recovery requires edit access')
      const facts={action:'retain current session files and retry integration',task:id}
      return this.turn.effect(owner,'job_control',{...facts,callId},facts,signal,recover)
    }
    if(!directHostCommandsAllowed(this.host.config.work,workspace.sandbox) || owner.sandbox!=='workspace-write' || !this.turn.toolAllowed(owner,'file_patch') || !this.turn.toolAllowed(owner,'workspace_shell'))
      throw Error('Integration requires workspace edit and command access')
    if(selective && (!frozen && item.state!=='completed' || record.status==='integrated' || !this.turn.toolAllowed(owner,'direct_read')))
      throw Error('Select a completed, unmerged workspace with file read access.')
    if(record.status==='integrated' && !m.get(record.parent!)?.publication)return response({id,status:'integrated',verification:verificationSummary(attempts())})
    const configuredTest=workspace.settings?.project?.testCommand
    const command=configuredTest??testCommand
    if(command)checkCommand(command,this.turn.limits(owner))
    if(!command)throw Error('Supply a verification testCommand for this project')
    const pinned=(frozen ? frozen.version : record.submitted)??(await m.submit(conversation.id,id,signal)).submitted!
    const targetId=owner.agentId ?? conversation.id
    const target=await m.checkpoint(targetId,signal)
    const selection=path && sourceRevision && targetRevision
      ? {path,to:to??path,sourceRevision,targetRevision,submitted:pinned,...(frozen && {snapshot:true as const})} : undefined
    if(selection){
      // Frozen inputs can include figures and other non-text files. The Git
      // driver re-hashes the pinned blob before merging the single path.
      if(!frozen){
        const source=await sourceText(await m.readSnapshot(conversation.id,pinned,signal),selection.path)
        if(source.revision!==selection.sourceRevision)throw Error('Source revision changed. Read the submitted file again.')
      }
      const dest=selection.targetRevision==='new' ? await newFileSnapshot(owner.cwd,selection.to) : await sourceText(owner.cwd,selection.to)
      if(dest.revision!==selection.targetRevision)throw Error('Destination revision changed. Read the current file again.')
    }
    const facts={action:'integrate',task:id,changeSet:pinned,target:target.id,...(selection && {selection:JSON.stringify(selection)}),testCommand:command,execution:'same command access as the primary agent'}
    return this.turn.effect(owner,'job_control',{...facts,callId},facts,signal,async approvalId=>{
      if(this.publishing.has(conversation.id))throw Error('Another integration is in progress')
      const guard=async()=>{
        if(snapshot){
          const current=await this.sharedSnapshot(owner,id,snapshot)
          if(current.version!==pinned)throw Error('Snapshot changed')
        }else await this.workspaceJob(owner,id)
        this.turn.assert(owner,signal)
        const current=this.turn.context(owner.assignmentId).workspace
        if(!directHostCommandsAllowed(this.host.config.work,current.sandbox) ||
          !this.turn.toolAllowed(owner,'file_patch') || !this.turn.toolAllowed(owner,'workspace_shell') ||
          (selection && !this.turn.toolAllowed(owner,'direct_read')) ||
          current.settings?.project?.testCommand!==configuredTest)throw Error('Integration grant expired')
        if(this.host.work.workspaceBusy(owner.cwd) || this.host.terminals.list(this.host.chat.terminalScope(conversation.id,conversation.owner)).sessions.some(s=>!s.exited))
          throw Error('Close the session terminal or wait for workspace commands before integrating')
      }
      this.publishing.add(conversation.id)
      try{
        await guard()
        let currentJob:string|undefined
        const result=await m.integrate(conversation.id,id,async(cwd,testSignal)=>{
          await this.workspaces.environment(workspace.settings,owner.cwd)?.(cwd,testSignal)
          const active=this.turn.active.get(owner.assignmentId)!
          const testOwner={...owner,cwd,network:true}
          active.verificationCwd=cwd
          active.verificationAgent=owner.agentId
          try{
            await guard()
            const job=await this.host.work.shell(testOwner,command,approvalId+'/verify',0)
            const receipt=await this.turn.collect(testOwner,job,testSignal,'full')
            await this.workspaceJob(owner,id)
            const exit=receipt.exitCode??-1
            // Even exit 0 is provisional until the workspace driver checks the tested tree.
            currentJob=job.id
            const attempt:VerificationAttempt={exit,output:receipt.output,jobId:job.id,command,target:target.id,change:selection?stableDigest(selection):pinned,
              passed:false,reason:receipt.state==='completed' && exit===0?'pending_integrity':'command_failed',
              profile:executionProfile(command,'observed')?.version}
            const history=attempts().filter(entry=>entry.jobId!==job.id)
            this.host.store.put('workspace-verification',id,{...attempt,conversationId:conversation.id,runId:run.id,taskId:id,
              attempts:[...history,attempt]})
            return receipt.state==='completed' && exit===0
          }finally{
            await this.host.work.cancelOwned(owner.ticketId,owner.assignmentId,owner.agentId,'Workspace verification ended',cwd)
            delete active.verificationCwd
            delete active.verificationAgent
          }
        },guard,signal,target.id,targetId,selection)
        const test=verification()
        if(test && currentJob && test.jobId===currentJob){
          const passed=result.status==='integrated'
          const outcome={passed,reason:passed?undefined:result.verificationFailure ?? result.status}
          this.host.store.put('workspace-verification',id,{...test,...outcome,
            attempts:attempts().map(v=>v.jobId===currentJob?{...v,...outcome}:v)})
        }
        return response({id,status:result.status,...(selection && {selection,scope:'file'}),verification:verificationSummary(attempts()),
          ...(result.status==='verification_failed' && test && {diagnostic:test.output?.slice(-640)}),...(result.files && {conflictCount:result.files.length,files:result.files.slice(0,12)})},result.status==='integrated')
      }finally{this.publishing.delete(conversation.id)}
    })
  }

  async viewJobImage(owner:WorkOwner,args:unknown,signal:AbortSignal){
    const {job:{id,snapshot},path}=jobImageInput.parse(args)
    const access=()=>{
      this.turn.assert(owner,signal)
      const {run}=this.turn.context(owner.assignmentId)
      if(!this.turn.active.get(owner.assignmentId)?.template?.artifactReports || !run.allowSubagents ||
        run.startPlan || run.delegationGrant?.scope==='files' ||
        ![viewImageTool.name,'job_control','direct_read'].every(name=>this.turn.toolAllowed(owner,name)))
        throw Error('Assistant image preview requires project read access')
    }
    access()
    if(snapshot){
      const ref=await this.readableSnapshot(owner,id,snapshot,signal)
      const file=ref.files.find(f=>f.path===path)
      if(!file)throw Error('File not shared in this snapshot')
      const root=await this.workspaces.manager.readSnapshot(this.turn.context(owner.assignmentId).conversation.id,ref.version,signal)
      const result=await inspectImage(root,path,signal,{id,snapshot,expected:file.revision})
      if((await this.readableSnapshot(owner,id,snapshot,signal)).version!==ref.version)
        throw Error('Snapshot changed')
      access()
      return result
    }
    const root=await this.resultWorkspace(owner,id,signal)
    const result=await inspectImage(root,path,signal,{id})
    if(await this.resultWorkspace(owner,id,signal)!==root)throw Error('Assistant workspace changed')
    access()
    return result
  }

  async resultWorkspace(owner:WorkOwner,id:string,signal:AbortSignal){
    if(owner.agentId || !z.string().uuid().safeParse(id).success)throw Error('Unknown assistant workspace')
    const item=await this.workspaceJob(owner,id)
    const record=this.workspaces.manager.get(id)
    if(record?.parent===this.turn.context(owner.assignmentId).conversation.id && !this.host.work.mayStillWriteHistory(item)){
      if(record.submitted)return this.workspaces.manager.readSnapshot(record.session,record.submitted,signal)
      return this.workspaces.manager.checkedPath(id,true)
    }
    if(item.state!=='completed' || !(item.result && typeof item.result==='object' && 'workspace' in item.result))
      throw Error('Assistant workspace is unavailable')
    await this.turn.authorizeAssistantOutput(owner,item)
    const root=join(realpathSync(this.host.config.stateDir),'assistant-workspaces',id)
    if(!lstatSync(root).isDirectory() || realpathSync(root)!==root)throw Error('Assistant workspace changed')
    return root
  }
}
