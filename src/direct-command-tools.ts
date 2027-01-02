import type { CommandOutputMode } from './command-receipt.ts'
import type { DirectAssistantScheduler } from './direct-assistant-scheduler.ts'
import { spec, pathInput } from './direct-assistant-tools.ts'
import { checkCommand, confined } from './direct-execution-policy.ts'
import { directJobInput, assistantJobInput, directShellInput } from './direct-job-tools.ts'
import { loggedCommand } from './direct-logged-command.ts'
import { savedWorkReport } from './direct-objectives.ts'
import type { StageLedger } from './direct-team-stages.ts'
import { response } from './direct-tool-results.ts'
import type { Active, DirectTurnAccess, DirectEffects, DirectToolCall } from './direct-turn-state.ts'
import type { DirectWorkspaceIntegration } from './direct-workspace-integration.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import type { ReportBinding } from './team-checks.ts'
import { terminalFacts, terminalInput, terminalRead } from './terminal-contract.ts'
import { directHostCommandsAllowed, type WorkItem, type WorkOwner } from './work.ts'
import { readReportText, ToolNotExecutedError, checkpointReport, jobProgressPosition, executeWorkspaceShell } from '#roppo-harness'
import { join } from 'node:path'
import { z } from 'zod'

const latexInput = z.object({entry:pathInput.refine(path=>/\.tex$/i.test(path),'Choose a workspace .tex entry file')}).strict()
export const latexTool = spec('latex_build',
  'Compile a LaTeX paper to PDF using managed Tectonic and BibTeX. For Chinese use ctexart with fontset=fandol. Assemble chapter proposals first, compile the root entry once, then direct_deliver the PDF.',latexInput)

export interface CommandToolAccess extends Omit<DirectTurnAccess, 'actors' | 'limits'>, Pick<DirectEffects, 'effect'> {
  integration: Pick<DirectWorkspaceIntegration, 'readWorkspace' | 'workspaceAction'>
  scheduler: Pick<DirectAssistantScheduler, 'admitBackgroundWake'>
  ledger(owner: WorkOwner): StageLedger | undefined
  observeAssistant(owner: WorkOwner, id: string): void
  receiveAppEvidence<T>(owner: WorkOwner, signal: AbortSignal, receive: () => Promise<T>, includesReport?: (result: T) => boolean): Promise<T>
  receipt(owner: WorkOwner, job: ReturnType<Runtime['work']['read']>, mode?: CommandOutputMode, offset?: number, limit?: number): { result?: unknown }
}

export class DirectCommandTools {
  constructor(private readonly host: Runtime, private readonly turn: CommandToolAccess) {}

  private commandOwner(owner:WorkOwner, id:string): WorkOwner {
    const item = this.host.store.get<WorkItem>('work', id)
    if (item?.backgroundSession && !owner.agentId &&
        item.backgroundSession === this.turn.active.get(owner.assignmentId)?.conversationId && this.host.direct.validBackgroundJob(item)) return item
    return owner
  }

  private remainingExperimentTime(experiment:NonNullable<Active['localExperiment']>) {
    if (experiment.launching) throw new ToolNotExecutedError('Wait for the previous experiment command to start.')
    let remaining=experiment.budgetMs
    for (const id of experiment.jobs) {
      const job=this.host.store.get<WorkItem>('work',id)
      if (!job) throw new ToolNotExecutedError('Missing experiment job. Stop and check its receipt.')
      if (job.state==='running' || job.state==='starting') {
        if (remaining!==undefined) throw new ToolNotExecutedError('Wait for the running experiment command before spending the remaining time.')
        continue
      }
      // A known failure spends time just like a success. It does not revoke
      // the grant or erase the cost of earlier attempts.
      if (!job.endedAt || (job.state!=='completed' && job.state!=='failed') || !Number.isInteger(job.exitCode))
        throw new ToolNotExecutedError('Experiment interrupted or outcome unknown. Check the job and its log before continuing.')
      if (remaining!==undefined) remaining-=Math.max(0,job.endedAt-job.createdAt)
    }
    if (remaining!==undefined && remaining<=0) throw new ToolNotExecutedError('Experiment time budget exhausted. Stop and request confirmation.')
    return remaining
  }

  private checkSmoke(jobs:Map<string,string>,binding:ReportBinding,taskId:string) {
    const phase=binding.plan.tasks.find(t=>t.id===taskId)?.phase
    // Allow setup and repairs. Only the latest real attempt at each smoke
    // task can satisfy the prerequisite for subsequent phases.
    if (phase==='prepare') return
    for (const task of binding.plan.tasks) {
      if (task.phase!=='smoke') continue
      const jobId=jobs.get(task.id)
      if (phase==='smoke' && (task.id!==taskId || !jobId)) continue
      const job=jobId && this.host.store.get<WorkItem>('work',jobId)
      if (!job || job.state==='running' || job.state==='starting')
        throw new ToolNotExecutedError('Wait for a successful smoke check for '+task.id+' before continuing.')
      if (phase!=='smoke' && (job.state!=='completed' || job.exitCode!==0))
        throw new ToolNotExecutedError('A successful smoke check is required for '+task.id+'. Fix the error and rerun that task within the approved scope.')
    }
  }

  async job({ owner, name, args, signal, callId, limits }: DirectToolCall) {
    if(args && typeof args==='object' && ('until' in args || 'after' in args) &&
      !('action' in args && ((args.action==='wait' && 'until' in args) || (args.action==='report' && !('until' in args)))))
      throw new ToolNotExecutedError('Use until with wait. Use after to resume a condition or read its checkpoint report.')
    if(args && typeof args==='object' && 'snapshot' in args && args.snapshot!==undefined &&
      (!('action' in args) || (args.action!=='workspace' && args.action!=='integrate')))
      throw new ToolNotExecutedError('A snapshot is only valid for workspace or integrate.')
    if(args && typeof args==='object' && 'action' in args && (args.action==='integrate'||args.action==='recover'))
      return await this.turn.integration.workspaceAction(owner,args,signal,callId)
    if(args && typeof args==='object' && 'action' in args && args.action==='workspace')
      return await this.turn.integration.readWorkspace(owner,args,signal)
    if (args && typeof args === 'object' && 'action' in args && args.action === 'report') {
      if (!this.turn.context(owner.assignmentId).run.allowSubagents) throw Error('Temporary assistants are disabled on this turn')
      const { id, offset, limit, after } = assistantJobInput.parse(args)
      const job = this.host.work.agentItem(owner, id)
      const revision=after===undefined?undefined:jobProgressPosition(id,'checkpoint',after)
      const checkpoints=job.reportCheckpoints??[]
      if(revision!==undefined && (!revision || revision>checkpoints.length))throw Error('Checkpoint unavailable')
      const saved=!this.host.memory.cleanup.blocked('work',id,job) &&
        (revision===undefined?savedWorkReport(job):checkpointReport(checkpoints.slice(0,revision)))
      if (!saved) throw Error('No saved assistant report is available for this job')
      const page = await this.turn.receiveAppEvidence(owner, signal, async () => {
        await this.turn.authorizeAssistantOutput(owner, job)
        return readReportText(saved, offset, limit)
      })
      return response({ id, state: job.state, result: page })
    }
    if (args && typeof args==='object' && 'action' in args && args.action==='read' && 'path' in args)
      throw new ToolNotExecutedError('For a file in a completed assistant workspace use job_control with action=workspace, id and path. Omit path to list files.')
    const input = directJobInput.parse(args)
    const jobOwner = this.commandOwner(owner, input.id)
    if (input.action === 'input') {
      if(limits?.includes('no_install'))throw new ToolNotExecutedError('Interactive input is unavailable under the no-install policy.')
      const { id, text = '', eof = false } = input
      if (!text && !eof) throw Error('Supply text or eof=true.')
      const facts = { job: id, input: text, ...(eof && { eof: 'true' }) }
      return await this.turn.effect(owner, name, { id, text, eof, callId }, facts, signal,
        key => {
          const {conversation,run}=this.turn.context(owner.assignmentId)
          return this.host.work.sendInput(jobOwner,id,text,eof,key,this.host.direct.commandAccess(owner).sandbox || this.host.chat.directApprovalMode(conversation.owner,run)==='ask')
            .then(receipt=>response(receipt))
        })
    }
    if (input.text !== undefined || input.eof !== undefined) throw Error('Use action=input to send stdin.')
    if(input.action==='wait' && input.until!==undefined){
      if(input.outputMode || Object.hasOwn(args as object,'offset') || Object.hasOwn(args as object,'limit'))
        throw new ToolNotExecutedError('Use read or report to page output after a progress wait')
      const notice=await this.host.work.waitProgress(jobOwner,input.id,input.until,input.after,input.yieldMs,signal,
        item=>this.turn.receiveAppEvidence(owner,signal,async()=>{
          await this.turn.authorizeAssistantOutput(owner,item)
          this.turn.assert(owner,signal)
          const live=this.host.store.get<WorkItem>('work',item.id)
          if(!live || !this.turn.toolAllowed(owner,'job_control') ||
            this.commandOwner(owner,item.id).assignmentId!==jobOwner.assignmentId ||
            this.host.memory.cleanup.blocked('work',item.id,live) ||
            (item.kind==='agent' && !this.turn.context(owner.assignmentId).run.allowSubagents))
            throw Error('Job progress access ended')
        }))
      const active=this.turn.active.get(owner.assignmentId)!
      if(notice.reason==='checkpoint'){
        (active.progressReports??=new Map()).set(input.id,notice.revision)
        const item=this.host.store.get<WorkItem>('work',input.id)
        const notes=item?.reportCheckpoints?.slice(0,notice.revision)
        const index=notes?.findLastIndex(v=>!!v.snapshot)??-1
        if(index>=notice.revision-(notice.count??1) && index>=0 && !owner.agentId && !item?.agentId && this.turn.toolAllowed(owner,'direct_read'))
          return response({...notice,published:{action:'workspace',id:input.id,snapshot:index+1}})
      }
      if(input.until!=='checkpoint' && !['starting','running'].includes(notice.state))active.commands.delete(input.id)
      return response(notice)
    }
    const view = await this.host.work.inspectJob(jobOwner, { ...input, action: input.action })
    const active = this.turn.active.get(owner.assignmentId)!
    const explicitPage = Object.hasOwn(args as object, 'offset') || Object.hasOwn(args as object, 'limit')
    const receipt = await this.turn.receiveAppEvidence(owner, signal, async () => {
      await this.turn.authorizeAssistantOutput(owner, view)
      return this.turn.receipt(jobOwner, view, explicitPage ? 'full' : input.outputMode, input.offset, input.limit)
    }, receipt => receipt.result !== undefined)
    if (view.state !== 'starting' && view.state !== 'running') {
      if (view.kind === 'shell') active.commands.delete(input.id)
      else {
        this.turn.observeAssistant(owner,input.id)
        active.team.changed()
      }
    }
    return response(receipt)
  }

  async terminal({ owner, name, args, signal, callId }: DirectToolCall) {
    const input = terminalInput.parse(args)
    if (input.action==='open') {
      if (input.network===false) throw Error('Host terminals cannot run offline')
      input.network=true
    }
    const { conversation,run } = this.turn.context(owner.assignmentId)
    const invoke = async (operation?: string) => {
      this.turn.assert(owner, signal)
      const scope = owner.agentId ? this.host.direct.taskTerminalScope(owner.agentId) : this.host.chat.terminalScope(conversation.id, conversation.owner,run)
      if (scope.cwd !== owner.cwd) throw Error('Terminal workspace changed')
      return response(await this.host.terminals.agent(scope, input, operation, owner.agentId ?? 'primary', signal))
    }
    return terminalRead(input.action) ? await invoke()
      : await this.turn.effect(owner, name, input, { ...terminalFacts(input), cwd: owner.cwd }, signal, invoke, callId)
  }

  async latex({ owner, name, args, signal, callId, limits }: DirectToolCall) {
    if(owner.agentId || owner.sandbox!=='workspace-write' || !this.turn.toolAllowed(owner,name))
      throw Error('Compile from the writable primary workspace')
    const {entry}=latexInput.parse(args)
    const {conversation}=this.turn.context(owner.assignmentId)
    const command='latex_build '+JSON.stringify(entry)
    const cache=join(this.host.config.stateDir,'latex-cache',stableDigest(conversation.owner))
    const present=(job:ReturnType<Runtime['work']['read']>)=>{
      if(job.state==='starting' || job.state==='running')this.turn.active.get(owner.assignmentId)!.commands.set(job.id,'summary')
      return response(this.turn.receipt(owner,job,'summary'),!['failed','interrupted','cancelled'].includes(job.state))
    }
    const network=this.host.config.work.network && !limits?.length
    // The effect is a local build. Fetching a missing public package is a read, so a later build can run again after edits.
    return await this.turn.effect(owner,'workspace_shell',{command,entry,fetchPackages:network},{command,cwd:owner.cwd,...(network && {resources:'Download missing packages from the Tectonic repository'})},signal,
      async id=>present(await this.host.work.shell({...owner,network},command,id,5000,
        undefined,'workspace_shell',undefined,undefined,false,{entry,accountCache:cache})),callId,
      id=>present(this.host.work.read(owner,id)))
  }

  async shell({ owner, args, signal, callId, limits }: DirectToolCall) {
    const name = 'workspace_shell'
    if (!directHostCommandsAllowed(this.host.config.work,owner.sandbox))
      throw Error('Host commands require a writable, network-enabled workspace')
    const active=this.turn.active.get(owner.assignmentId)!
    const mode=!owner.agentId && active.template?.commandLogs
    const currentPlan=()=>this.turn.ledger(owner)?.accepted('all').map(id=>active.reportBindings.get(id)).find(Boolean)
    const plan=mode==='task-plan'?currentPlan():undefined
    const logged=mode?loggedCommand(owner.cwd,args,mode,plan,{
      callId,attempts:active.logAttempts ??= new Map(),
      finished:id=>{
        const job=this.host.store.get<WorkItem>('work',id)
        return !!job && (job.state==='completed' || job.state==='failed') && Number.isInteger(job.exitCode)
      },
    }):undefined
    const taskId=logged?.info.taskId
    const experiment=!owner.agentId?active.localExperiment:undefined
    const smoke=experiment?.smokeJobs
    if (smoke && plan && taskId) this.checkSmoke(smoke,plan,taskId)
    const {wakeOnCompletion,...input} = directShellInput.parse(logged?.input ?? args)
    checkCommand(input.command,limits)
    if(input.network && confined(limits))throw new ToolNotExecutedError('Network access is disabled for this task.')
    if(input.inputMode && limits?.includes('no_install'))
      throw new ToolNotExecutedError('Use a noninteractive command under the no-install policy.')
    this.turn.scheduler.admitBackgroundWake(owner,input.background??false,wakeOnCompletion)
    return await executeWorkspaceShell(input,{cwd:owner.cwd, network:true, background:!owner.agentId},async (action,facts,outputMode) => {
      const backgroundSession = !owner.agentId && (action.background || action.inputMode !== undefined)
        ? this.turn.context(owner.assignmentId).conversation.id : undefined
      const present = (job: ReturnType<Runtime['work']['read']>) => {
        if (logged) (active.commandLogs ??= new Map()).set(job.id,logged.info)
        if (logged?.requested && logged.info.logPath)
          active.logAttempts!.set(callId,{requested:logged.requested,path:logged.info.logPath,jobId:job.id})
        const {commands,wakeJobs}=active
        if (!owner.agentId && (wakeOnCompletion || !job.backgroundSession) && (job.state === 'starting' || job.state === 'running')) {
          commands.set(job.id,outputMode)
          if(wakeOnCompletion)wakeJobs.add(job.id)
        }else commands.delete(job.id)
        if(logged)active.session?.change(()=>{})
        return response(this.turn.receipt(owner, job, outputMode), !['failed','interrupted','cancelled'].includes(job.state))
      }
      const approval=logged?{...facts,command:logged.display,...logged.info}:facts
      return this.turn.effect(owner,name,action,{...approval,...(wakeOnCompletion && {notification:'wake_on_completion'})},signal,
        async id => {
          active.failures.check(owner.agentId,action.command)
          // Approval can outlive the plan a reviewer saw. Never start against a replaced plan.
          if (plan && currentPlan()!==plan) throw new ToolNotExecutedError('The approved task-plan changed before execution.')
          if (smoke && plan && taskId) this.checkSmoke(smoke,plan,taskId)
          const remaining=experiment && this.remainingExperimentTime(experiment)
          const timeout=logged && action.background ? Math.min(remaining??Infinity,this.host.config.work.backgroundTimeoutMs) : remaining
          if (experiment) experiment.launching=true
          try {
            const job=await this.host.work.shell({...owner,network:true},action.command,id,
              action.background ? 0 : action.yieldMs, undefined, name, action.inputMode, backgroundSession,
              !!owner.agentId && !!this.turn.childMounts.get(owner.agentId)?.localFileAccess, undefined, timeout)
            experiment?.jobs.add(job.id)
            if (smoke && taskId && plan?.plan.tasks.some(t=>t.id===taskId && t.phase==='smoke'))
              smoke.set(taskId,job.id)
            return present(job)
          } finally {
            if (experiment) experiment.launching=false
          }
        },callId, id => present(this.host.work.read(owner,id)))
    })
  }
}
