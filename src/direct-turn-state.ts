import type { ToolResult } from './chat-permissions.ts'
import type { ChatConversation, ChatRun } from './chat.ts'
import type { CommandOutputMode } from './command-receipt.ts'
import type { SourceConfig } from './config.ts'
import type { ToolConnection } from './connector-config.ts'
import type { DirectAssignedRead, PinnedRead } from './connector-read-grants.ts'
import type { AssistantRole } from './direct-assistant-sessions.ts'
import type { DirectConnectors } from './direct-connectors.ts'
import type { assignmentSource } from './direct-coordination.ts'
import type { CommandFailures, interpreterHint, Restriction } from './direct-execution-policy.ts'
import type { sourceText } from './direct-files.ts'
import type { LogAttempt } from './direct-logged-command.ts'
import type { ParentDecisions } from './direct-parent-decisions.ts'
import type { DirectProjectChanges } from './direct-project-changes.ts'
import type { DirectSkillResources } from './direct-skill-resources.ts'
import type { TeamSession } from './direct-team-recovery.ts'
import type { StageLedger } from './direct-team-stages.ts'
import type { TeamTemplate } from './direct-team-template.ts'
import type { DirectWorkspaceBinding } from './direct-workspaces.ts'
import type { ExecutionProfile } from './execution-profile.ts'
import type { ModelRequest } from './model.ts'
import type { ProjectGrant } from './project-team.ts'
import type { ReadAnchors } from './read-anchors.ts'
import type { ReportBinding } from './team-checks.ts'
import type { StageQuestion } from './team-confirmation.ts'
import type { teamValidator } from './team-validators.ts'
import type { WorkItem, WorkOwner } from './work.ts'
import type { ReadSpan, PeerTeam, TeamEvidence, TaskTeam, InFlight, WorkspaceRecord } from '#roppo-harness'

export type Materials = (Awaited<ReturnType<typeof sourceText>> & {executable?:number})[]

export function delivery(record:WorkspaceRecord){
  return {changeSetId:record.id,checkpoint:record.submitted,changes:record.changes}
}

type WorkerEffort = NonNullable<ModelRequest['options']>['effort']
export type ChildInput = {
  teamPath?: string[]
  task: string
  materials: Materials
  proposeEdits: boolean
  commands?: true
  restrictions?: Restriction[]
  inheritExecution?: true
  profile?: ExecutionProfile
  runtimeHint?: ReturnType<typeof interpreterHint>
  workspaceTask?: 'explore' | 'execute'
  localFileAccess?: true
  sharedWord?: string
  project?: true
  checkpointId?: string
  mergeBase?: string
  updatedWorkspace?: {from:string; to:string; count?:number; files?:{path:string;status:string}[]}
  dependencies?: string[]
  startingPaths?: string[]
  fromSnapshot?: {id:string;snapshot:number;folder:string;version:string}
  adaptive?: true
  connectorReads?: PinnedRead[]
  implicitWeb?: true
  pinnedConnectorsOnly?: true
  browser?: true
  afterReports?: 'paged'
  upstream?: { taskId: string; report: string; revision?: string; reportCharacters?: number; delivery?:ReturnType<typeof delivery> }[]
  template?: AssistantRole
  toolLimit?: string[]
  model?: string
  backendId?: string
  effort?: WorkerEffort
  reasoningControl?: true | number
  forkThread?: string
  forkInstructions?: string
  resumeOf?: string
  resumeFingerprint?: string
  handoffFrom?: string
  peerWake?: true
  history?: 'focused' | 'full'
  binding?: string
}

export type Active = {
  steeringRevision?:number
  steering?: { turnId: string; send(text: string, onHistory?: () => void): Promise<void> }
  anchors: ReadAnchors
  restrictions?: Restriction[]
  resources?: DirectSkillResources
  template?: TeamTemplate
  mekoRevision?: string
  session?: TeamSession
  resumeAdmission?:boolean
  ledgers: Map<string, StageLedger>
  sourceChecks: Map<string, ReturnType<typeof teamValidator>>
  reportBindings: Map<string, ReportBinding>
  commandLogs?: Map<string, {taskId?:string;logPath?:string}>
  logAttempts?: Map<string,LogAttempt>
  stageQuestion?: StageQuestion
  localExperiment?: {planId:string; smokeJobs:Map<string,string>; jobs:Set<string>; budgetMs?:number; launching:boolean}
  todoHeads?: Map<string,string>
  failures: CommandFailures
  profiles: Map<string,ExecutionProfile>
  runtimes: Map<string,NonNullable<ReturnType<typeof interpreterHint>>>
  searches: InFlight<ToolResult>
  connectors?: DirectConnectors
  projectChanges?: DirectProjectChanges
  projectTeam?: ProjectGrant
  readDefaults?: DirectAssignedRead[]
  conversationId: string
  controller: AbortController
  verificationCwd?:string
  verificationAgent?:string
  dirtyWorkspace?:boolean
  completedWorkspace?:{version:string;at:number}
  bindWorkspace?:(cwd:string)=>void
  owner?: WorkOwner
  peers: PeerTeam
  reportReads: Map<string, ReadSpan[]>
  progressReports?: Map<string, number>
  peerWakes: Set<string>
  team: TaskTeam
  evidence: TeamEvidence
  assignments: Map<string, ReturnType<typeof assignmentSource>>
  decisions: ParentDecisions
  commands: Map<string, CommandOutputMode | undefined>
  wakeJobs: Set<string>
  parked?: { resume?: () => void }
  attachments: Set<string>
  joining: boolean
  adaptive: boolean
  instructions?: string
  finished: Promise<void>
}

export interface Actor {
  resources: DirectSkillResources
  input: ChildInput
  owner: WorkOwner
  tools: string[]
  reads: PinnedRead[]
  instructions: string
  threadId?: string
  material(path: string): Materials[number]
  progress(): void
  control?: Parameters<NonNullable<ModelRequest['onActive']>>[0]
}

export interface ChildMount {
  owner: WorkOwner
  mount: { cwd: string }
  sandbox: WorkOwner['sandbox']
  commands: boolean
  localFileAccess: boolean
}

/** Look up live state and recheck grants after an await. Only the harness registers turns and actors. */
export interface DirectTurnAccess {
  active: ReadonlyMap<string, Active>
  actors: ReadonlyMap<string, Actor>
  childMounts: ReadonlyMap<string, ChildMount>
  context(id: string): { run: ChatRun; conversation: ChatConversation; source: SourceConfig; workspace: DirectWorkspaceBinding }
  assert(owner: WorkOwner, signal: AbortSignal): void
  toolAllowed(owner: WorkOwner, name: string): boolean
  limits(owner: WorkOwner): Restriction[] | undefined
  authorizeAssistantOutput(owner: WorkOwner, job: Pick<WorkItem, 'connectorReads'> & { id?: string }, continuation?: boolean): Promise<void>
}

export interface DirectEffects {
  effect(
    owner: WorkOwner,
    name: string,
    args: Record<string, unknown>,
    facts: Record<string, string>,
    signal: AbortSignal,
    perform: (id: string) => Promise<ToolResult>,
    shellCallId?: string,
    readShell?: (id: string) => ToolResult,
    writePartitions?: ToolConnection['writePartitions']
  ): Promise<ToolResult>
  collect(owner: WorkOwner, job: { id: string }, signal: AbortSignal, mode?: CommandOutputMode): Promise<{
    id: string
    state: WorkItem['state']
    exitCode?: number | null
    output?: string
  }>
}

export interface DirectToolCall {
  owner: WorkOwner
  name: string
  args: unknown
  signal: AbortSignal
  callId: string
  limits?: Restriction[]
  beforePatch?: () => Promise<void>
}
