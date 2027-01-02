import { isOpenRouter } from './agent-options.ts'
import { shortAssistantTitle } from './assistant-timeline.ts'
import { isApiBackend } from './backend-config.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import { sharedWord } from './connected-apps/shared-word.ts'
import { allowedConnectorRead, namedWebRead, type PinnedRead } from './connector-read-grants.ts'
import { textPage } from './context-budget.ts'
import { type DirectAssistantSessions, assistantIdentity, intersectTools, teamNode, type AssistantRole } from './direct-assistant-sessions.ts'
import { delegateInput } from './direct-assistant-tools.ts'
import { readAssigned } from './direct-connectors.ts'
import { assignmentSource, isAssistantResult } from './direct-coordination.ts'
import { combineLimits, restrictedTool } from './direct-execution-policy.ts'
import { sourceText, newFileSnapshot } from './direct-files.ts'
import { shellTool } from './direct-job-tools.ts'
import type { DirectObjectives } from './direct-objectives.ts'
import { proposalLookup } from './direct-proposals.ts'
import type { DirectRunFacts } from './direct-run-facts.ts'
import type { TeamCheckpoint } from './direct-team-recovery.ts'
import type { StageLedger } from './direct-team-stages.ts'
import type { TeamNode } from './direct-team-template.ts'
import { linkDirectTodos } from './direct-todos.ts'
import { collectDirectAccess, directAccess, runDetachedDirectWork, response } from './direct-tool-results.ts'
import { type ChildInput, type Materials, type Active, type DirectTurnAccess, delivery } from './direct-turn-state.ts'
import { directBrowserTool } from './direct-ui-tools.ts'
import type { DirectWorkspaceIntegration } from './direct-workspace-integration.ts'
import type { DirectWorkspaces } from './direct-workspaces.ts'
import { defaultSubagentDepth } from './execution-limits.ts'
import { preferredTeamEffort } from './model-capabilities.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import { directHostCommandsAllowed, type WorkItem, type WorkOwner } from './work.ts'
import type { TemplateEntry } from './worker-templates.ts'
import {
  parseDelegation,
  scheduleDelegation,
  withDependencyProposals,
  type JsonObject,
  applyTextReplacements,
  ToolNotExecutedError
} from '#roppo-harness'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

interface ReservedBatch {
  reserved: ReturnType<Runtime['work']['reserveAgents']>
  plans: ReturnType<typeof parseDelegation>
  captured: ChildInput[]
  background: boolean
  wakeOnCompletion?: true
  yieldMs?: number
}

interface SchedulerAccess extends Omit<DirectTurnAccess, 'childMounts'> {
  workspaces: DirectWorkspaces
  integration: Pick<DirectWorkspaceIntegration, 'sharedSnapshot'>
  sessions: DirectAssistantSessions
  objectives: DirectObjectives
  observations: ReadonlyMap<string, DirectRunFacts>
  ledger(owner: Pick<WorkOwner, 'assignmentId' | 'agentId'>): StageLedger | undefined
  browserAvailable(owner: WorkOwner): boolean
  bindAssistantWorkspace(owner: WorkOwner, signal: AbortSignal): Promise<void>
  role(conversation: ChatConversation, id: string, entry: TemplateEntry | TeamNode): Promise<AssistantRole>
  teamChange<T>(active: Active, change: (next?: TeamCheckpoint) => T): T
  collectAssistants(owner: WorkOwner, batches: string[][], signal: AbortSignal, active: Active,
    wake: boolean, interrupt?: () => boolean): Promise<{ id: string }[]>
  takeDecisions(owner: WorkOwner, signal: AbortSignal): Promise<unknown[]>
}

/** Prepare a complete batch before reserving work. Only committed reservations may launch. */
export class DirectAssistantScheduler {
  constructor(private readonly host: Runtime, private readonly turn: SchedulerAccess) {}

  admitBackgroundWake(owner:WorkOwner,background:boolean,enabled:boolean|undefined) {
    if(!enabled)return
    if(!background || owner.agentId || this.turn.context(owner.assignmentId).run.startPlan)
      throw Error('wakeOnCompletion requires background=true in the main conversation turn. To wait here, remove only wakeOnCompletion and keep the tasks unchanged.')
    const own=this.turn.active.get(owner.assignmentId)!
    if(!own.wakeJobs.size && [...this.turn.active.values()].filter(turn=>turn.wakeJobs.size).length>=this.host.config.work.maxAgents)
      throw Error('The host already has the maximum number of wakeable background turns.')
  }

  partialVersion(owner:WorkOwner,id:string) {
    const job=this.host.store.get<WorkItem>('work',id)
    if(!job || job.kind!=='agent' || job.assignmentId!==owner.assignmentId || job.agentId!==owner.agentId ||
      job.ticketId!==owner.ticketId || job.state!=='running' || job.userStopped ||
      this.host.memory.cleanup.blocked('work',id,job))return 0
    return job.reportCheckpoints?.length??0
  }

  reserve(owner:WorkOwner,requests:Parameters<Runtime['work']['reserveAgents']>[1]) {
    const entries=this.host.work.reserveAgents(owner,requests)
    const limit=this.host.config.execution.direct?.assistantMaxTasks ?? 64
    if(entries.some(entry=>entry.fresh) && this.host.work.countAgents(owner.ticketId)>limit)
      throw Error('The shared assistant task budget for this turn is exhausted')
    return entries
  }

  canSpawn(owner: WorkOwner) {
    const limit=Math.min(this.host.config.execution.direct?.assistantMaxDepth ?? defaultSubagentDepth,this.host.config.work.maxDepth)
    return owner.depth < limit && this.turn.toolAllowed(owner,'direct_delegate')
  }

  assistantBinding(owner:WorkOwner) {
    const {run,conversation,workspace}=this.turn.context(owner.assignmentId)
    return stableDigest([conversation.owner,conversation.sourceId,conversation.project,workspace.sandbox,
      run.permissionEpoch,run.delegationGrant,run.router?.options?.tools,this.host.config.execution.direct?.tools,
      this.host.config.work.network])
  }

  async delegate(owner: WorkOwner, args: unknown, signal: AbortSignal, callId: string, standbyId?: string) {
    const batch = this.plan(owner, args)
    await this.turn.bindAssistantWorkspace(owner, signal)
    const captured = await this.capture(owner, batch, signal, callId)
    const reserved = this.reserveBatch(owner, batch, captured, signal, callId, standbyId)
    const { plans, background, wakeOnCompletion, yieldMs } = batch
    return this.launch(owner, signal, { reserved, plans, captured, background, wakeOnCompletion, yieldMs })
  }

  private plan(owner: WorkOwner, args: unknown) {
    const { run,conversation } = this.turn.context(owner.assignmentId)
    const actor = owner.agentId ? this.turn.actors.get(owner.agentId) : undefined
    if (!run.allowSubagents || !this.canSpawn(owner) || owner.agentId && !actor)
      throw Error('Delegation is unavailable for this agent or turn')
    const input=delegateInput.parse(args)
    const {wait,readers}=input,active=this.turn.active.get(owner.assignmentId)!
    if(wait!==undefined && (input.background!==undefined || input.yieldMs!==undefined || input.wakeOnCompletion!==undefined)
      || input.yieldMs && input.background)
      throw new ToolNotExecutedError('Use wait alone. Omit it to join, set "background" to return now or give 1-300 seconds.')
    const background=wait==='background' || wait==='wake' || input.background===true
    const wakeOnCompletion=wait==='wake' ? true : input.wakeOnCompletion
    const yieldMs=typeof wait==='number' ? wait*1000 : input.yieldMs
    const ledger = this.turn.ledger(owner)
    if (actor && active.ledgers.size) {
      const current = this.host.store.get<WorkItem>('work',owner.agentId!)
      const missing = current && this.turn.ledger(current)?.missingInput(current.id)
      if (missing) throw new ToolNotExecutedError(missing)
    }
    ledger?.bindBatch(input.tasks,readers)
    for (const task of input.tasks) {
      // Additional collaborators can research, check and propose files. Run
      // commands through the logged runner so helpers cannot skip its budget.
      if (active.template?.commandLogs==='task-plan' && (task.commands ||
          task.connectorReads?.some(r=>r.connection.startsWith('ssh:') || r.connection.startsWith('app:ssh:'))))
        throw new ToolNotExecutedError('Run experiment commands through the lead with a logged task ID.')
    }
    this.admitBackgroundWake(owner,background,wakeOnCompletion)
    const legacyFiles = actor && !actor.input.project ? actor.input.materials.map(file=>file.path) :
      run.delegationGrant?.scope === 'files' ? run.delegationGrant.paths : undefined
    const parentReads = actor?.reads ?? []
    let tasks = input.tasks.map(task => {
      if(task.inputs!==undefined || task.snapshotOnly!==undefined) {
        if(task.files!==undefined || task.startingPaths!==undefined || legacyFiles)
          throw new ToolNotExecutedError('Use inputs alone with optional snapshotOnly, or the assigned files on snapshot tasks.',{
            status:'conflicting_workspace_scope',executed:false,retryable:false})
        if(task.snapshotOnly)task.files=task.inputs ?? []
        else task.startingPaths=task.inputs ?? []
      }
      const restrictions=combineLimits(this.turn.limits(owner),task.restrictions)
      const remote=!restrictedTool('connector_tool_call',restrictions)
      if (!remote && (task.connectorReads?.length || task.requires?.length || task.browser))
        throw new ToolNotExecutedError('Remote access is disabled for this task.',{status:'remote_access_denied',retryable:false})
      if(task.browser&&!this.turn.browserAvailable(owner))
        throw new ToolNotExecutedError('Ego Lite is unavailable to this parent.',{status:'browser_grant_missing',retryable:false})
      if (run.startPlan && task.requires?.length)
        throw new ToolNotExecutedError('Planning assistants can only investigate read-only project material.')
      // Only an omitted grant inherits. Nested calls stay inside their actual
      // pinned reads, even when the root has more tools available.
      const required = new Set(task.requires)
      const implicitWeb = task.connectorReads === undefined && !required.size
      const reads = !remote ? [] : task.connectorReads ?? (actor
        ? parentReads.filter(read=>!required.size || required.has(namedWebRead(read)!))
        : implicitWeb ? active.readDefaults ?? [] : [...required]
          .map(tool=>({connection:'web-search',tool,arguments:'assistant' as const})))
      if (task.requires?.some(tool => !reads.some(read=>namedWebRead(read)===tool)))
        throw new ToolNotExecutedError('The parent did not grant the required web tools.',{status:'connector_grant_missing',retryable:false})
      const pinnedReads = actor ? reads.map(read => {
        const grant = parentReads.find(candidate => candidate.connection === read.connection &&
          candidate.tool === read.tool && stableDigest(candidate.arguments) === stableDigest(read.arguments))
        if (!grant) throw Error('Connector read exceeds the parent grant')
        return grant
      }) : undefined
      if (task.startingPaths !== undefined && (task.files !== undefined || legacyFiles))
        throw new ToolNotExecutedError('Project startingPaths cannot be used with a file snapshot grant.',{
          status:'conflicting_workspace_scope',executed:false,retryable:false,
          nextAction:legacyFiles ? 'Use only assigned files. Report any need for project access to the parent.'
            : 'Choose startingPaths for project inputs or files for exact snapshots, never both.',
        })
      if (run.startPlan && (task.proposeEdits||task.commands||task.createFiles?.length||task.localFileAccess||task.connectorReads?.length||task.sharedWord))
        throw new ToolNotExecutedError('Planning assistants can only investigate read-only project material.')
      if (task.sharedWord) {
        if (actor || !this.host.config.officeCliPath || run.delegationGrant?.scope === 'files' ||
            !this.turn.toolAllowed(owner,'connector_tool_call') || !sharedWord(this.host,conversation.id,task.sharedWord))
          throw new ToolNotExecutedError('Use a shared Word copy created in this conversation by the primary agent.')
      }
      if (actor && task.localFileAccess && !actor.input.localFileAccess) throw Error('Local file access exceeds the parent grant')
      if (actor && task.proposeEdits && !actor.input.proposeEdits && !actor.input.workspaceTask) throw Error('Parent cannot propose edits')
      if (task.fork && (actor?.input.forkThread || task.template)) throw Error('Fork uses its parent role and cannot fork again')
      if(task.localFileAccess && (legacyFiles || task.files!==undefined))
        throw new ToolNotExecutedError('Local file access cannot be combined with a fixed file snapshot.')
      // Ambient web tools must not turn a project or file task into a connector-only task.
      const connectorOnly = ((reads.length && (!implicitWeb || readers)) || task.sharedWord) && task.startingPaths === undefined &&
        !task.commands && !task.proposeEdits
      const project = task.files === undefined && !legacyFiles && !connectorOnly
      if(task.fromSnapshot && (!project || actor || readers || task.after?.length || run.startPlan ||
        !active.template?.artifactReports || owner.sandbox!=='workspace-write' || !this.turn.toolAllowed(owner,'job_control') ||
        !this.turn.toolAllowed(owner,'direct_read')))
        throw new ToolNotExecutedError('fromSnapshot requires a project task in the parent with snapshot access. Use it without after or snapshotOnly.')
      const legacyCommandAlias = project && task.commands === true && !task.proposeEdits
      const files = task.files ?? (connectorOnly ? [] : (legacyFiles ?? []).filter(path => !task.createFiles?.includes(path)))
      const localFileAccess=project && !run.startPlan && (task.localFileAccess ?? (!actor || !!actor.input.localFileAccess))
      const browser=task.browser ?? (project && !run.startPlan && remote && this.turn.browserAvailable(owner))
      return {...task, restrictions, localFileAccess, browser, requireBrowser:task.browser===true, connectorReads: reads, explicitConnectorReads: !!task.connectorReads?.length, implicitWeb, pinnedReads, project, files, legacyCommandAlias}
    })
    if(readers){
      const [task]=tasks
      if(tasks.length!==1 || !task?.connectorReads?.length || task.browser || task.project || task.files.length || task.proposeEdits || task.commands || task.localFileAccess || task.sharedWord || task.after?.length || task.createFiles?.length || task.key)
        throw new ToolNotExecutedError('For readers=N supply one connector-only read task to repeat N times. For different tasks omit readers.',{
          status:'invalid_reader_batch',executed:false,retryable:false,nextAction:'Omit readers for distinct assignments. It cannot supply missing permissions.',
        })
      tasks=Array.from({length:readers},()=>task)
    }
    if (tasks.length > this.host.config.work.maxAgents)
      throw Error('Too many concurrent assistants for this host')
    const plans = parseDelegation({ tasks: tasks.map(task => ({
      prompt: task.task, files: task.files, key: task.key, after: task.after
    })) } as JsonObject)
    return { run, conversation, actor, active, ledger, readers, legacyFiles, tasks, plans, background, wakeOnCompletion, yieldMs } as const
  }

  private workerModel(batch: ReturnType<typeof this.plan>, template?: AssistantRole, fork?: boolean) {
    const { actor, conversation, run } = batch
    const parentBackend=actor?.input.backendId ?? conversation.directSession?.backendId ?? run.router?.backendId
    // Explicit role bindings and forks must keep their own model/provider pairing.
    const useDefault = !fork && !template?.backendId && !template?.model && !!(this.host.config.execution.roles?.subagent || this.host.config.models?.subagent)
    const defaultBackend = useDefault ? this.host.config.execution.roles.subagent : undefined
    const backendId=template?.backendId ?? defaultBackend ?? parentBackend
    const parentModel=actor?.input.model ?? conversation.directSession?.model ?? run.router?.model
    const model=template?.model ?? (useDefault ? this.host.config.models.subagent : undefined) ?? (backendId && backendId!==parentBackend
      ? this.host.config.backends[backendId]?.model ?? this.host.config.model : parentModel)
    const sameModel = backendId === parentBackend && model === parentModel
    const definition = backendId ? this.host.config.backends[backendId] : undefined
    const router = isOpenRouter(definition) || isOpenRouter(parentBackend ? this.host.config.backends[parentBackend] : undefined)
    const explicit = template?.effort ?? preferredTeamEffort(definition,model,template?.preferredEffort)
    const effort = explicit ?? (sameModel || (!router && !useDefault)
      ? actor ? actor.input.effort : run.router?.options?.effort : undefined)
    const reasoningControl = sameModel && explicit == null && isOpenRouter(definition)
      ? actor ? actor.input.reasoningControl : run.router?.options?.reasoningControl : undefined
    const forkThread = fork ? actor?.threadId ?? (!actor ? conversation.directSession?.threadId : undefined) : undefined
    if (fork && !forkThread) throw Error('No active parent conversation to fork')
    return { backendId, model, effort, reasoningControl, forkThread }
  }

  private async capture(owner: WorkOwner, batch: ReturnType<typeof this.plan>, signal: AbortSignal, callId: string) {
    const { run, conversation, actor, active, readers, legacyFiles, tasks } = batch
    // Capture all material before starting any child, including uncommitted workspace edits.
    const parentPath=actor ? actor.input.teamPath : []
    const parentNode=teamNode(active.template,parentPath)
    const captured: ChildInput[] = []
    const sources = new Map<string, Materials[number]>()
    // Share discovery across the batch. A broken optional catalog must not
    // take down unrelated local work. Explicit reads always take the strict path.
    const optionalPins = new Map<string, PinnedRead | undefined>()
    let discovery: AbortSignal | undefined
    for (const task of tasks) {
      const materials: Materials = []
      let bytes = 0
      const {project, files} = task
      const commandsRequested = task.commands === true
      if (commandsRequested && !project) {
        const canUseProject = !legacyFiles && !run.startPlan && owner.sandbox==='workspace-write' &&
          this.turn.toolAllowed(owner,shellTool.name) && directHostCommandsAllowed(this.host.config.work,owner.sandbox) &&
          (!actor || actor.tools.includes(shellTool.name))
        throw new ToolNotExecutedError('A fixed file snapshot has no shell.',{
          status:'workspace_command_unavailable',executed:false,retryable:false,
          nextAction:canUseProject
            ? 'Use inputs without snapshotOnly for project execution if the full project is authorized.'
            : 'Do not redelegate. Return the missing shell requirement to the parent.',
        })
      }
      // Only the host selects the worktree mode. A file-only grant gets a
      // private copy of its exact inputs, never a checkout or a shell.
      const inheritedWrite = !run.startPlan && owner.sandbox==='workspace-write' &&
        active.template?.commandLogs!=='task-plan' && (!actor || actor.input.workspaceTask==='execute')
      const privateCopy = project || (files.length > 0 && !task.proposeEdits)
      const stagedCopy = task.proposeEdits && (project || !!legacyFiles && (!actor || actor.input.workspaceTask === 'execute'))
      const execute = (inheritedWrite && privateCopy) || stagedCopy
      if (execute && owner.sandbox!=='workspace-write')
        throw new ToolNotExecutedError('The primary workspace does not allow writes')
      if (legacyFiles && [...files, ...(task.createFiles ?? [])].some(path => !legacyFiles.includes(path)))
        throw new ToolNotExecutedError('Path is outside the saved file grant for this turn.')
      const creates = new Set(task.createFiles ?? [])
      if (creates.size && !task.proposeEdits) throw Error('createFiles requires proposeEdits=true. Omit createFiles for a private writable copy.')
      if (task.files.some(path => creates.has(path))) throw Error('Put new paths only in createFiles')
      const assigned = new Set([...(project ? [] : files), ...creates])
      if (assigned.size > 24) throw Error('Grant up to 24 paths per assistant')
      for (const path of assigned) {
        this.turn.assert(owner, signal)
        const file = sources.get(path) ?? (actor && !actor.input.project && !actor.input.workspaceTask
          ? actor.material(path) : creates.has(path) ? await newFileSnapshot(owner.cwd,path) : await sourceText(owner.cwd,path))
        if ((file.revision === 'new') !== creates.has(path)) throw Error('Conflicting grants for ' + path)
        sources.set(path, file)
        bytes += Buffer.byteLength(file.text)
        if (bytes > 512 * 1024)
          throw Error('Selected material exceeds 512 KiB; narrow the files for this assistant')
        const executable=execute && !creates.has(path) ? lstatSync(join(owner.cwd,path)).mode & 0o111 : 0
        materials.push(executable ? {...file,executable} : file)
      }
      const childNode=parentNode?.children.find(child=>child.id===task.template)
      const entry = task.template
        ? childNode ?? this.host.store.get<TemplateEntry>('worker-template', task.template)
        : undefined
      if (task.template && (!entry || 'removedAt' in entry && entry.removedAt))
        throw Error('unknown_template: Omit template for the default assistant, or use an installed ID from assistantTemplates.')
      const template = entry ? await this.turn.role(conversation,task.template!,entry) : undefined
      // Responses can spell the public tool name with its namespace. Normalize the
      // request before intersecting it with the actual parent and role permissions.
      const requestedTools=task.tools?.map(name=>/^roppo\.(mcp_search|mcp_manage|connector_tool_search|connector_tool_call|direct_connector_read)$/.test(name)
        ? name.slice('roppo.'.length) : name)
      const toolLimit = intersectTools(intersectTools(actor && [...actor.tools, ...(actor.reads.length ? [readAssigned.name] : [])],template?.tools),requestedTools)
      const commands = project && execute && task.commands!==false && active.template?.commandLogs!=='task-plan' &&
        directHostCommandsAllowed(this.host.config.work,owner.sandbox) && this.turn.toolAllowed(owner,shellTool.name) &&
        (!toolLimit || toolLimit.includes(shellTool.name))
      if (commandsRequested && !commands)
        throw new ToolNotExecutedError('Shell commands are unavailable under this workspace or assistant grant.', {
          status:'workspace_command_unavailable',executed:false,retryable:false,
          nextAction:'Do not retry this grant or delegate it again. Use an authorized tool yourself or report the missing shell.',
        })
      if(task.requireBrowser&&toolLimit&&!toolLimit.includes(directBrowserTool.name))
        throw new ToolNotExecutedError('Ego Lite is disabled for this assistant role.',{status:'browser_grant_missing',retryable:false})
      const { backendId, model, effort, reasoningControl, forkThread } = this.workerModel(batch, template, task.fork)
      // Distinguish an inconsistent request from a role that cannot be widened.
      const allowedReads = task.connectorReads.filter(read=>allowedConnectorRead(toolLimit,read))
      if (task.explicitConnectorReads && task.tools && allowedReads.length !== task.connectorReads.length &&
          task.connectorReads.every(read=>allowedConnectorRead(template?.tools,read)) &&
          (!actor || actor.tools.includes(readAssigned.name)))
        throw new ToolNotExecutedError('task.tools excludes direct_connector_read required by connectorReads.',{
          status:'inconsistent_task_tools',executed:false,retryable:true,
          nextAction:'Use direct_connector_read in task.tools for assigned reads, or omit the optional allowlist. Existing role and parent limits still apply.',
        })
      if (allowedReads.length !== task.connectorReads.length && (task.explicitConnectorReads || task.requires?.length))
        throw new ToolNotExecutedError('Connector reads are disabled for this assistant role.',{status:'connector_grant_missing',retryable:false})
      const connectorReads: PinnedRead[] = (task.pinnedReads ?? []).filter(read=>allowedConnectorRead(toolLimit,read))
      for (const read of task.pinnedReads ? [] : allowedReads) {
        if (!active.connectors) throw Error('No connector read granted')
        if (!task.implicitWeb) {
          connectorReads.push(await active.connectors.pin(read, signal))
          continue
        }
        const pinKey=JSON.stringify([read.connection,read.tool])
        if (!optionalPins.has(pinKey)) {
          discovery ??= AbortSignal.any([signal,AbortSignal.timeout(3000)])
          try {
            optionalPins.set(pinKey,await active.connectors.pin(read,discovery))
          } catch {
            this.turn.assert(owner,signal)
            optionalPins.set(pinKey,undefined)
          }
        }
        const pin=optionalPins.get(pinKey)
        if (pin) connectorReads.push(pin)
      }
      if (readers && !connectorReads.length)
        throw new ToolNotExecutedError('Independent readers need an available connector read.',{status:'connector_grant_missing',retryable:false})
      captured.push({
        ...(connectorReads.length && { connectorReads }),
        ...(connectorReads.length && task.implicitWeb && {implicitWeb:true as const}),
        ...((!task.implicitWeb || actor?.input.pinnedConnectorsOnly) && {pinnedConnectorsOnly:true as const}),
        ...(task.restrictions && {restrictions:task.restrictions}),
        ...(task.browser && (!toolLimit || toolLimit.includes(directBrowserTool.name)) && {browser:true as const}),
        task: task.task, toolLimit, backendId, model, effort, reasoningControl,
        ...(task.afterReports && task.after?.length && {afterReports:task.afterReports}),
        ...(task.continueFrom && {handoffFrom:task.continueFrom}),
        ...(childNode && parentPath && {teamPath:[...parentPath,childNode.id]}),
        binding:this.assistantBinding(owner),
        ...(forkThread && {forkThread,forkInstructions:actor?.instructions ?? active.instructions}),
        ...(task.localFileAccess && {localFileAccess:true as const}),
        ...(task.sharedWord && {sharedWord:task.sharedWord}),
        materials,
        proposeEdits: task.proposeEdits,
        ...(project && {project:true as const,startingPaths:task.startingPaths ?? []}),
        ...(execute && {workspaceTask:'execute' as const}),
        ...(commands && {commands:true as const}),
        ...(project && (!actor || actor.input.inheritExecution) && {inheritExecution:true as const}),
        ...(commands && task.localFileAccess && {
          runtimeHint:active.runtimes.get(owner.agentId ?? '') ?? actor?.input.runtimeHint,
          profile:active.profiles.get(owner.agentId ?? '') ?? actor?.input.profile,
        }),
        template,
        ...(active.adaptive && { adaptive: true }),
      })
    }
    this.turn.assert(owner, signal)
    if(captured.some(task=>task.project)){
      const session=this.turn.context(owner.assignmentId).conversation.id
      const checkpoint=actor && !actor.input.workspaceTask ? actor.input.checkpointId :
        (await this.turn.workspaces.manager.checkpoint(owner.agentId ?? session,signal,owner.assignmentId+'/'+callId)).id
      if (!checkpoint) throw Error('Parent workspace checkpoint unavailable')
      for(const [i,task] of captured.entries())if(task.project){
        task.checkpointId=checkpoint
        const source=tasks[i]?.fromSnapshot
        if(source){
          const snapshot=await this.turn.integration.sharedSnapshot(owner,source.id,source.snapshot)
          task.checkpointId=await this.turn.workspaces.manager.seedFromSnapshot(session,session,checkpoint,
            source.id,snapshot.version,source.folder,signal)
          task.fromSnapshot={...source,version:snapshot.version}
          await this.turn.integration.sharedSnapshot(owner,source.id,source.snapshot)
        }
      }
    }
    return captured
  }

  // Preserve request identity across retries, including pre-existing shared-document reservations.
  private requests(owner: WorkOwner, batch: ReturnType<typeof this.plan>, captured: ChildInput[], callId: string, standbyId?: string) {
    const { active, tasks, plans } = batch
    const requests = captured.map((child, index) => ({
      creationGroup: stableDigest(callId),
      prompt: JSON.stringify(child),
      connectorReads: child.connectorReads,
      assistantName: tasks[index]?.name?.replace(/\s+/g, ' '),
      timelineTitle: shortAssistantTitle(tasks[index]?.title ?? '') || undefined,
      requestId: standbyId ? stableDigest(['resume',callId]) : stableDigest(
        JSON.stringify([
          index,
          ...(active.template ? ['team',callId] : []),
          child.task,
          ...(tasks[index]?.continueFrom || tasks[index]?.workKey || tasks[index]?.stepBudget || tasks[index]?.reserveForHandoff ? [tasks[index]?.continueFrom,tasks[index]?.workKey,tasks[index]?.stepBudget,...(tasks[index]?.reserveForHandoff ? [tasks[index]?.reserveForHandoff] : [])] : []),
          child.proposeEdits,
          ...(child.project ? ['project',callId,child.startingPaths] : []),
          ...(child.workspaceTask && !tasks[index]?.legacyCommandAlias ? [child.workspaceTask] : []),
          ...(child.commands || tasks[index]?.commands ? ['snapshot-commands'] : []),
          ...(child.restrictions ? ['restrictions',child.restrictions] : []),
          ...(child.runtimeHint ? [child.runtimeHint] : []),
          ...(child.profile ? [child.profile.version] : []),
          ...(child.localFileAccess ? ['local-file-access'] : []),
          child.template?.digest, child.backendId, child.forkThread, child.model, child.effort, ...(child.reasoningControl===undefined?[]:[child.reasoningControl]), child.toolLimit,
          ...(child.afterReports ? ['after-reports',child.afterReports] : []),
          ...(child.browser?['ego-browser']:[]),
          ...(child.connectorReads ? [child.connectorReads] : []),
          ...(child.implicitWeb ? ['implicit-web'] : []),
          ...(child.pinnedConnectorsOnly ? ['pinned-connectors-only'] : []),
          child.materials.map(f=>f.executable ? [f.path,f.revision,f.executable] : [f.path,f.revision]),
        ]),
      ),
    }))
    // Old reservations did not distinguish shared copies. Replay an exact match,
    // but keep separate jobs when the same instructions target another document.
    const digestBatch = () => stableDigest(requests.map(r => r.requestId).concat(plans.map(p => JSON.stringify([p.key, p.after]))))
    const legacyBatch = captured.some((child,index) => child.sharedWord && plans[index]!.after.length) ? digestBatch() : undefined
    for (const [index, request] of requests.entries()) {
      const copy = captured[index]!.sharedWord
      if (!copy || standbyId) continue
      const previousId = plans[index]!.after.length ? stableDigest([request.requestId,legacyBatch]) : request.requestId
      if (this.host.work.findRequest(owner,previousId)?.prompt !== request.prompt)
        request.requestId = stableDigest([request.requestId,'shared-word',copy])
    }
    // A dependent reservation is reproducible only with the same upstream inputs.
    const batchDigest = digestBatch()
    for (const [index, plan] of plans.entries()) {
      if (plan.after.length) requests[index]!.requestId = stableDigest([requests[index]!.requestId, batchDigest])
    }
    return requests
  }

  private reserveBatch(owner: WorkOwner, batch: ReturnType<typeof this.plan>, captured: ChildInput[],
    signal: AbortSignal, callId: string, standbyId?: string) {
    const { active, conversation, ledger, tasks, plans, wakeOnCompletion } = batch
    const requests = this.requests(owner, batch, captured, callId, standbyId)
    const parent = owner.agentId ? this.host.store.get<WorkItem>('work',owner.agentId) : undefined
    const parentEvidence=parent ? parent.appEvidence ?? [] : active.connectors!.apps.thread.forDelegation()
    const predecessors = tasks.map(task => {
      if (!task.continueFrom) return
      const source = this.host.store.get<WorkItem>('work',task.continueFrom)
      const origin = source && this.host.store.get<ChatRun>('chat-run',source.assignmentId)
      if (!source || source.kind!=='agent' || !origin || origin.conversationId!==conversation.id ||
          this.turn.sessions.parent(source)!==(parent ? assistantIdentity(parent) : undefined) ||
          origin.cancelled || origin.cancelRequested || source.userStopped ||
          this.host.memory.cleanup.blocked('chat-run',origin.id,origin) || this.host.memory.cleanup.blocked('work',source.id,source) ||
          !source.prompt || (JSON.parse(source.prompt) as ChildInput).binding!==this.assistantBinding(owner))
        throw new ToolNotExecutedError('Previous work is unavailable to this parent.')
      return source
    })
    this.turn.assert(owner,signal)
    const reserved=this.turn.teamChange(active,checkpoint=>{
      // An admitted legacy request may already own a read-only job with this key.
      for (const [index, request] of requests.entries()) {
        if (!tasks[index]?.legacyCommandAlias) continue
        const previous = this.host.work.findRequest(owner,request.requestId)
        if (!previous?.prompt) continue
        const {workspaceTask: _mode, ...legacy} = captured[index]!
        if(!(JSON.parse(previous.prompt) as ChildInput).commands)delete legacy.commands
        if (previous.prompt === JSON.stringify(legacy)) request.prompt = previous.prompt
      }
      const entries=this.reserve(owner,requests)
      ledger?.checkBatch(entries.map(({fresh},index) => fresh ? captured[index]?.teamPath?.at(-1) : undefined))
      if(standbyId)this.turn.sessions.bindStandby(standbyId,conversation.id,entries[0]!.item)
      linkDirectTodos(this.host.store,owner,entries.flatMap(({item},index)=>{
        const todoId=tasks[index]!.parentTodoId ?? tasks[index]!.todoId
        return todoId ? [{todoId,assistantId:item.id}] : []
      }))
      const idsByKey = new Map(plans.map((plan,index) => [plan.key,entries[index]!.item.id]))
      for (const [index,{item,fresh}] of entries.entries()) {
        active.connectors!.apps.remember(owner.assignmentId,item.id,parentEvidence)
        const after = plans[index]!.after
        if (fresh && after.length) this.host.work.recordAgentDependencies(item,after.map(key => idsByKey.get(key)!))
        if (fresh) {
          const task=tasks[index]!
          const backend=captured[index]!.backendId && this.host.config.backends[captured[index]!.backendId!]
          const limit=backend && isApiBackend(backend) ? backend.maxSteps : undefined
          this.turn.objectives.attach(item,parent,{
            key:task.workKey,todo:task.parentTodoId ?? task.todoId,previous:predecessors[index],reserveForHandoff:task.reserveForHandoff,
            limit:task.stepBudget ? Math.min(task.stepBudget,limit ?? task.stepBudget) : limit,
          })
        }
      }
      entries.forEach(({item,fresh},index)=>{
        if(!fresh)return
        checkpoint?.jobs.push(item.id)
        ledger?.start(captured[index]?.teamPath?.at(-1),item.id)
      })
      return entries
    })
    // Bind labels before launching. Replaying a call must never rename an existing receipt.
    reserved.forEach(({item,fresh}, index)=>{
      if (wakeOnCompletion) active.wakeJobs.add(item.id)
      const task=tasks[index]!
      if (fresh) active.assignments.set(item.id,assignmentSource(item,task.task,task.key))
    })
    return reserved
  }

  async launch(owner: WorkOwner, signal: AbortSignal, batch: ReservedBatch) {
    const { reserved, plans, captured, background, wakeOnCompletion, yieldMs } = batch
    const active=this.turn.active.get(owner.assignmentId)!
    const ids=reserved.map(({item})=>item.id)
    const parent = owner.agentId ?? owner.assignmentId
    const detached = background && (wakeOnCompletion || !!owner.agentId || !active.joining)
    const executionSignal = detached || yieldMs ? active.controller.signal : signal
    const steering=active.steeringRevision
    const until=Date.now()+(yieldMs??0)
    let reason:string|undefined
    const interrupt=()=>{
      reason??=active.steeringRevision!==steering ? 'steering'
        : Date.now()>=until ? 'timeout'
        : this.turn.observations.get(owner.assignmentId)?.meter()?.low ? 'budget'
        : this.turn.toolAllowed(owner,'resource_read') && ids.some(id=>this.partialVersion(owner,id)) ? 'checkpoint' : undefined
      return !!reason
    }
    const execute = () =>
      scheduleDelegation(plans, this.host.config.work.maxAgents, executionSignal, async (_plan, index, upstream) => {
        const { item, fresh } = reserved[index]!
        if (!fresh) return (await active.team.wait(parent, [item.id], false, executionSignal))[0]!
        try {
          this.turn.assert(owner, executionSignal)
          const prompt = upstream.length ? await collectDirectAccess(async () => {
            const text=await this.dependentInput(owner,captured[index]!,upstream,executionSignal)
            active.connectors!.apps.remember(owner.assignmentId,item.id,directAccess())
            return text
          }) : undefined
          await this.host.work.runReservedAgent(item, prompt)
        } catch (error) {
          this.host.work.failReservedAgent(item, error)
        } finally {
          active.team.changed()
        }
        return active.team.result(parent, item.id)
      })
    active.team.start(JSON.stringify(ids), parent, ids, detached || yieldMs ? () => runDetachedDirectWork(execute) : execute)
    const jobs = ids.map(id => ({id, state: this.host.work.agentItem(owner,id).state}))
    if (detached) return response(jobs)
    // Wait for a subset without cancelling the remaining group or consuming its receipts.
    // Run all grant checks in waitGroups, where cancellation and errors are handled.
    const timer=yieldMs ? setInterval(()=>active.team.changed(),Math.min(yieldMs,500)) : undefined
    const completed = await this.turn.collectAssistants(owner, yieldMs?ids.map(id=>[id]):[ids], signal, active,
      false, yieldMs?interrupt:undefined).finally(()=>clearInterval(timer))
    const decisions=await this.turn.takeDecisions(owner,signal)
    if(decisions.length){
      const done=new Set(completed.map(row=>row.id))
      return response([...completed,...jobs.filter(job=>!done.has(job.id)).map(job=>({...job,pending:true})),
        ...decisions.map(decision=>({parentDecision:decision,reply:'Use assistant_message with decisionId and message only. The child is waiting.'}))])
    }
    if (!active.adaptive && !yieldMs) return response(completed)
    const byId = new Map(completed.map(job => [job.id, job]))
    const requested = new Set(ids)
    return response([
      ...jobs.map(job => byId.get(job.id) ?? { ...job, pending: true,
        ...(yieldMs && {state:this.host.work.agentItem(owner,job.id).state,yielded:reason??'completion'}) }),
      ...completed.filter(job => !requested.has(job.id)).map(job => ({ ...job, fromBackground: true }))
    ])
  }

  private async dependentInput(owner: WorkOwner, input: ChildInput, reports: JsonObject[], signal: AbortSignal) {
    const lookup = proposalLookup(this.host.work, owner)
    const artifacts = new Map<string, JsonObject>()
    const upstream: NonNullable<ChildInput['upstream']> = []
    const initial=new Map(input.materials.map(file=>[file.path,file]))
    const granted = new Set(initial.keys())
    const grants = new Set((input.connectorReads ?? []).map(read => stableDigest(read)))
    const dependencies = []
    const projectChanges:string[]=[]
    for (const report of reports) {
      if (report.status !== 'completed') throw Error('Upstream assistant did not complete')
      const item = this.host.work.agentItem(owner, String(report.taskId))
      // Reports and file proposals can both include material from the upstream reads.
      if (item.connectorReads?.some(read => !grants.has(stableDigest(read))))
        throw Error('The dependent assistant is missing an upstream connector read grant')
      await this.turn.authorizeAssistantOutput(owner, item)
      this.turn.assert(owner, signal)
      const record=input.project && this.turn.workspaces.manager.get(item.id)
      if (isAssistantResult(item.result)) upstream.push({taskId: item.id, report: textPage(item.result.report, 0, 2048).text,
        revision:stableDigest(item.result.report), reportCharacters:item.result.report.length,
        ...(record && record.submitted && {delivery:delivery(record)})})
      if(input.project && this.turn.workspaces.manager.get(item.id)?.submitted){
        projectChanges.push(item.id)
        continue
      }
      const refs = []
      for (const [index, proposal] of (item.fileProposals ?? []).entries()) {
        if (!input.project && !granted.has(proposal.path)) continue
        const id = item.id + '.' + (index + 1)
        const view = lookup(id)
        if (!view) throw Error('Upstream proposal is unavailable')
        if(!initial.has(proposal.path))initial.set(proposal.path,view.source)
        const ref = {id, taskId: item.id, path: proposal.path, revision: proposal.revision}
        artifacts.set(id, {...ref, text: proposal.batches.reduce(applyTextReplacements, view.source.text)})
        refs.push(ref)
      }
      dependencies.push({taskId: item.id, artifacts: refs})
    }
    const captured = Object.fromEntries(initial)
    const files = withDependencyProposals(captured, dependencies, id => artifacts.get(id))
    const materials = [...initial.values()].map(file => ({...file, ...files[file.path]!}))
    if (materials.reduce((bytes, file) => bytes + Buffer.byteLength(file.text), 0) > 512 * 1024)
      throw Error('Upstream material exceeds the assistant snapshot limit')
    const checkpointId=projectChanges.length && input.checkpointId
      ? await this.turn.workspaces.manager.dependencyBase(this.turn.context(owner.assignmentId).conversation.id,input.checkpointId,projectChanges,signal)
      : input.checkpointId
    return JSON.stringify({...input,checkpointId,dependencies:projectChanges,materials,upstream})
  }
}
