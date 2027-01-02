import { BrowserError } from './browser-contract.ts'
import { ChatError } from './chat-errors.ts'
import { chatSendImagesTool } from './chat-images.ts'
import { type ToolResult, workerRisk } from './chat-permissions.ts'
import type { DirectAssistantScheduler } from './direct-assistant-scheduler.ts'
import { noInputsHint, delegateFilesHint, boardInput, planReads } from './direct-assistant-tools.ts'
import { DirectCommandTools, type CommandToolAccess } from './direct-command-tools.ts'
import { DirectConnectorTools, type ConnectorToolAccess } from './direct-connector-tools.ts'
import { restrictedTool } from './direct-execution-policy.ts'
import { DirectFileTools, readGrantedResource, type FileToolAccess } from './direct-file-tools.ts'
import { fileIssueForError } from './direct-files.ts'
import { viewImageTool } from './direct-images.ts'
import type { StageLedger } from './direct-team-stages.ts'
import { directTodoCall } from './direct-todos.ts'
import { response, rejectionDetails, report } from './direct-tool-results.ts'
import type { DirectTurnAccess, DirectEffects, DirectToolCall } from './direct-turn-state.ts'
import { directBrowserInput, directDesktopInput } from './direct-ui-tools.ts'
import type { DirectWorkspaceIntegration } from './direct-workspace-integration.ts'
import type { MacPermissions } from './macos-permissions.ts'
import { mekoRevision, teamMemory, teamMemoryInput } from './meko-memory.ts'
import { projectTeamGrant, useProjectTeam } from './project-team.ts'
import { experienceTool } from './roppo-experience.ts'
import { methodTool } from './roppo-methods.ts'
import type { ContextManifest } from './router-memory.ts'
import type { Runtime } from './runtime.ts'
import type { WorkItem, WorkOwner } from './work.ts'
import { isWorkspaceFileTool } from './workspace-file-issues.ts'
import { ToolNotExecutedError } from '#roppo-harness'
import { isAbsolute } from 'node:path'

interface DispatchAccess extends DirectTurnAccess, Pick<DirectEffects, 'effect'> {
  scheduler: Pick<DirectAssistantScheduler, 'delegate' | 'canSpawn'>
  integration: Pick<DirectWorkspaceIntegration, 'viewJobImage'>
  systemAccess: MacPermissions
  ledger(owner: WorkOwner): StageLedger | undefined
  desktopAvailable(owner: WorkOwner): boolean
  assistantReferences(owner: WorkOwner, job: WorkItem): object
  readResource(owner: WorkOwner, args: unknown, signal: AbortSignal): Promise<ToolResult>
  reviewStage(owner: WorkOwner, args: unknown, signal: AbortSignal): Promise<ToolResult>
  messageAssistant(owner: WorkOwner, args: unknown, signal: AbortSignal, callId: string): Promise<ToolResult>
}

/** Every shared tool call runs through the same policy checks and error mapping. */
export class DirectToolDispatcher {
  private readonly files: DirectFileTools
  private readonly commands: DirectCommandTools
  private readonly connectors: DirectConnectorTools
  private readonly turn: DispatchAccess
  private desktopOwner?: Pick<WorkOwner, 'assignmentId' | 'agentId'>

  constructor(private readonly host: Runtime, access: DispatchAccess & FileToolAccess & CommandToolAccess & ConnectorToolAccess) {
    this.turn = access
    this.files = new DirectFileTools(host, access)
    this.commands = new DirectCommandTools(host, access)
    this.connectors = new DirectConnectorTools(host, access)
  }

  releaseAgent(id: string) {
    if (this.desktopOwner?.agentId === id) this.desktopOwner = undefined
  }

  releaseTurn(id: string) {
    if (this.desktopOwner?.assignmentId === id) this.desktopOwner = undefined
  }

  async call(owner: WorkOwner, name: string, args: unknown, signal: AbortSignal, callId: string, beforePatch?:()=>Promise<void>) {
    this.turn.assert(owner, signal)
    try {
      if (this.turn.context(owner.assignmentId).run.startPlan && !planReads.has(name))throw new ToolNotExecutedError('Planning permits read-only investigation only')
      if (!owner.agentId && (name === 'direct_read' || name === 'direct_list' || name === viewImageTool.name)) {
        if(name===viewImageTool.name && args && typeof args==='object' && 'job' in args)
          return await this.turn.integration.viewJobImage(owner,args,signal)
        const result = await readGrantedResource(name, args, owner.cwd, this.turn.active.get(owner.assignmentId)?.resources, signal)
        if (result) return result
      }
      const limits=this.turn.limits(owner)
      if(restrictedTool(name,limits))throw new ToolNotExecutedError('Tool excluded by the current execution policy.')
      const paths=args as {path?:unknown;to?:unknown} | undefined
      if(limits?.includes('workspace_writes') && ['file_change','file_patch','direct_edit'].includes(name) &&
          [paths?.path,paths?.to].some(path=>typeof path==='string' && isAbsolute(path)))
        throw new ToolNotExecutedError('Use a workspace-relative path. Writes outside the workspace are disabled.')
      if(['file_change','file_patch','direct_edit','apply_artifact'].includes(name))
        this.turn.active.get(owner.assignmentId)?.failures.clear(owner.agentId)
      // Await handlers inside this boundary so asynchronous failures get the same tool response.
      const call: DirectToolCall = { owner, name, args, signal, callId, limits, beforePatch }
      switch (name) {
        case 'team_memory': return await this.teamMemory(call)
        case 'roppo_method': {
          if(owner.agentId||owner.depth||!this.turn.toolAllowed(owner,name)||!this.turn.toolAllowed(owner,experienceTool.name))
            throw Error('Only the private main assistant can change methods.')
          const {conversation,run}=this.turn.context(owner.assignmentId)
          return response(await this.host.chat.roppos.memory.experience.method(conversation,run,args,signal))
        }
        case 'roppo_experience': {
          if(owner.agentId||owner.depth||!this.turn.toolAllowed(owner,name))throw Error('Only the private main assistant can review experience.')
          const {conversation,run}=this.turn.context(owner.assignmentId)
          return response(await this.host.chat.roppos.memory.experience.call(conversation,run,args,signal,()=>this.turn.toolAllowed(owner,methodTool.name)))
        }
        case 'roppo_goal': {
          if(owner.agentId||owner.depth||!this.turn.toolAllowed(owner,name))throw Error('Only the main Roppo manages commitments.')
          const {conversation,run}=this.turn.context(owner.assignmentId)
          return response(await this.host.chat.personalGoals.call(conversation,run,args,owner.cwd,name=>this.turn.toolAllowed(owner,name)))
        }
        case 'roppo_remote': {
          const remote = this.turn.active.get(owner.assignmentId)?.connectors?.remote
          if (owner.agentId || owner.depth || !remote?.enabled || !this.turn.toolAllowed(owner,name))
            throw new ToolNotExecutedError('Remote control is not available to this actor')
          return await remote.call(args, signal, (input, facts, perform) =>
            this.turn.effect(owner, name, input, facts, signal, perform))
        }
        case 'roppo_manage': {
          if(owner.agentId || owner.depth || !this.turn.toolAllowed(owner,name))throw Error('Roppo management is available to main Roppos.')
          const {conversation,run}=this.turn.context(owner.assignmentId)
          return response(await this.host.chat.roppos.call(conversation,run,args,callId,()=>{
            this.turn.assert(owner,signal)
            if(!this.turn.toolAllowed(owner,name))throw Error('Roppo management is no longer available.')
          }))
        }
        case 'direct_list': return await this.files.list(call)
        case 'direct_read': return await this.files.read(call)
        case 'direct_search': return await this.files.search(call)
        case 'read_artifact': return await this.files.readArtifact(call)
        case 'apply_artifact': return await this.files.applyArtifact(call)
        case 'direct_attachment': return await this.files.attachment(call)
        case 'router_memory': return await this.routerMemory(call)
        case 'project_team': {
          const {conversation,source}=this.turn.context(owner.assignmentId)
          const grant=this.turn.active.get(owner.assignmentId)?.projectTeam
          if(!grant || owner.agentId || owner.depth || !this.turn.toolAllowed(owner,name) ||
             projectTeamGrant(source,conversation)?.binding!==grant.binding)
            throw new ToolNotExecutedError('Project team unavailable')
          return response(useProjectTeam(this.host.store,grant,args))
        }
        case 'project_changes': {
          const changes=this.turn.active.get(owner.assignmentId)?.projectChanges
          if(owner.agentId || !changes || !this.turn.toolAllowed(owner,name))throw Error('Project changes unavailable')
          return response(await changes.manage(args))
        }
        case 'mcp_search':
        case 'mcp_manage': return await this.connectors.manage(call)
        case 'connector_tool_search': return await this.connectors.search(call)
        case 'connector_tool_call': return await this.connectors.call(call)
        case 'browser_control': return await this.browser(call)
        case 'desktop_control': return await this.desktop(call)
        case 'resource_read':
          return await this.turn.readResource(owner, args, signal)
        case 'job_control': return await this.commands.job(call)
        case 'file_change': return await this.files.change(call)
        case 'todo_read':
        case 'todo_write': {
          if (!this.turn.toolAllowed(owner,name)) throw new ToolNotExecutedError('Todo access ended')
          const delegate = !owner.agentId && !!this.turn.context(owner.assignmentId).run.allowSubagents && this.turn.scheduler.canSpawn(owner)
          const head=this.turn.active.get(owner.assignmentId)?.todoHeads?.get(owner.agentId ?? owner.assignmentId)
          const result = directTodoCall(this.host.store,owner,name,args,callId,delegate,head)
          if (name==='todo_write' && (head || !owner.agentId)) this.host.chat.assistantTimelineChanged(owner.assignmentId)
          return response(result)
        }
        case 'team_review': return await this.turn.reviewStage(owner,args,signal)
        case 'team_status': return await this.teamStatus(call)
        case 'assistant_message': return await this.turn.messageAssistant(owner,args,signal,callId)
        case 'direct_delegate':
          return await this.turn.scheduler.delegate(owner, args, signal, callId)
        case 'direct_deliver': return await this.files.deliver(call)
        case chatSendImagesTool.name:
          if(owner.agentId || !this.turn.toolAllowed(owner,name))throw new ToolNotExecutedError('Image sharing is unavailable for this turn')
          return this.host.chat.sendImages({triggerId:owner.assignmentId},owner.cwd,args)
        case 'workspace_terminal': return await this.commands.terminal(call)
        case 'latex_build': return await this.commands.latex(call)
        case 'workspace_shell': return await this.commands.shell(call)
        case 'file_patch':
        case 'direct_edit': return await this.files.edit(call)
        default:
          throw Error('Tool is unavailable for this direct turn')
      }
    } catch (error) {
      signal.throwIfAborted()
      const observation = isWorkspaceFileTool(name) && this.host.activity.currentObservation()
      if (observation && observation.name === name) {
        const issue = fileIssueForError(error)
        if (issue) observation.fileIssue = issue
      }
      if (name === 'direct_delegate' && error instanceof ChatError && error.code === 'workbench_file_missing')
        return response(`${error.message} ${this.turn.context(owner.assignmentId).run.delegationGrant?.scope==='files' || owner.agentId && !this.turn.actors.get(owner.agentId)?.input.project ? delegateFilesHint : noInputsHint}`, false)
      return response(error instanceof ToolNotExecutedError && error.details ? rejectionDetails(name,error) :
        error instanceof BrowserError ? {code:error.code,error:error.message} : report(error), false)
    }
  }

  private async teamMemory({ owner, name, args, signal }: DirectToolCall) {
    const {conversation,run}=this.turn.context(owner.assignmentId)
    const active=this.turn.active.get(run.id)!
    const config=this.host.config.execution.direct?.meko
    const path=owner.agentId ? this.turn.actors.get(owner.agentId)?.input.teamPath : []
    if(!config || !path || !active.mekoRevision)throw Error('Team memory unavailable')
    const guard=()=>{
      this.turn.assert(owner,signal)
      if(!this.host.config.work.network || !this.turn.toolAllowed(owner,name) ||
          mekoRevision(this.host.config.execution.direct?.meko)!==active.mekoRevision)
        throw Error('Team memory grant expired')
    }
    guard()
    const input=teamMemoryInput.parse(args)
    const perform=async()=>response(await teamMemory(config,conversation.id,JSON.stringify(path),input,signal,guard))
    if(input.action==='search')return await perform()
    return await this.turn.effect(owner,name,{...input,connection:'meko',revision:active.mekoRevision},
      {connection:'Meko',target:config.endpoint,datapack:config.datapackId,text:input.text},signal,perform)
  }

  private async routerMemory({ owner, args, signal }: DirectToolCall) {
    const { conversation } = this.turn.context(owner.assignmentId),
      trigger = this.host.store.triggers.get(owner.assignmentId)!
    const scoped = this.host.scopes.context(trigger, conversation.discussion)
    if (!scoped || !this.host.agentMemory.enabled(scoped))
      throw Error('Memory is unavailable for this entry')
    const result = await this.host.agentMemory.tool(scoped, args)
    if (
      result &&
      typeof result === 'object' &&
      'items' in result &&
      Array.isArray(result.items) &&
      conversation.directSession?.contextId
    ) {
      const manifest = this.host.store.get<ContextManifest>(
        'context-manifest',
        conversation.directSession.contextId
      )!
      for (const fact of result.items)
        if (!manifest.facts.some((f) => f.id === fact.id))
          manifest.facts.push({ id: fact.id, revision: fact.revision })
      this.host.store.put('context-manifest', manifest.id, manifest)
    }
    this.turn.assert(owner, signal)
    return response(result)
  }

  private async browser({ owner, name, args, signal }: DirectToolCall) {
    this.host.direct.browserPrincipal(owner)
    const input = directBrowserInput.parse(args)
    const perform = async (id: string) => {
      this.turn.assert(owner, signal)
      return response(await this.host.browser.tool(owner, { ...input, requestId: id },signal))
    }
    const risk = workerRisk(name, input)
    return risk
      ? await this.turn.effect(owner, name, input, risk, signal, perform)
      : await perform(input.requestId)
  }

  private async desktop({ owner, name, args, signal }: DirectToolCall) {
    if(!this.turn.desktopAvailable(owner))throw new ToolNotExecutedError('Cua Driver requires a local ordinary Chat.')
    const input=directDesktopInput.parse(args)
    const check=()=>{
      this.turn.assert(owner,signal)
      if(!this.turn.desktopAvailable(owner))throw new ToolNotExecutedError('Desktop access ended.')
      const current = this.desktopOwner
      if (current && (current.assignmentId !== owner.assignmentId || current.agentId !== owner.agentId))
        throw new ToolNotExecutedError('Another agent is controlling the desktop.',{status:'desktop_busy',retryable:false})
    }
    check()
    if (input.action==='check_permissions' && process.platform==='darwin') {
      const access=await this.host.desktop.runtime.access()
      check()
      return response({provider:'cua-driver',state:access.state,accessibility:access.accessibility,
        screen_recording:access.screenRecording})
    }
    const perform=async(id:string)=>{
      const {conversation,run}=this.turn.context(owner.assignmentId)
      try {
        await this.turn.systemAccess.beforeDesktop({conversationId:conversation.id,runId:run.id,agentId:owner.agentId,signal,check},input.action,input.arguments)
        check()
      } catch (error) {
        if (error instanceof ToolNotExecutedError) throw error
        throw new ToolNotExecutedError('Desktop access check stopped before execution.')
      }
      this.desktopOwner = { assignmentId: owner.assignmentId, agentId: owner.agentId }
      return this.host.desktop.call(owner,{...input,requestId:id},check,signal)
    }
    const risk=workerRisk(name,input)
    return risk?await this.turn.effect(owner,name,input,risk,signal,perform):await perform(input.requestId)
  }

  private async teamStatus({ owner, name, args }: DirectToolCall) {
    if(owner.agentId || !this.turn.toolAllowed(owner,name))throw Error('Team board access ended')
    const {since}=boardInput.parse(args)
    const room=this.turn.active.get(owner.assignmentId)!.peers
    const board=room.board(since)
    for (const member of board.members) {
      const jobId=room.member(member.id)?.activation
      if (!jobId) continue
      const job=this.host.store.get<WorkItem>('work',jobId)
      if (!job || job.assignmentId!==owner.assignmentId || job.agentId!==owner.agentId) continue
      Object.assign(member,{jobId},this.turn.assistantReferences(owner,job))
    }
    const stages = this.turn.ledger(owner)?.status()
    const runFacts=this.host.direct.runFacts(owner.assignmentId)
    return response({...board,...(stages && {stages}),...(runFacts && {runFacts})})
  }
}
