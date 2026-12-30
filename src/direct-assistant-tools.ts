import { restriction } from './direct-execution-policy.ts'
import { z } from 'zod'
import type { ToolSpec } from './model.ts'
import { validRetainedPath } from './chat-file-handoff.ts'
import { absoluteFilePath } from './local-files.ts'
import { delegatedRead, directDelegatedRead, modelReadArguments, webReadTools } from './connector-read-grants.ts'
import { maxSubagents } from './execution-limits.ts'
import { checkpointDescription, reportCheckpointInput, type JsonObject } from '#roppo-harness'
export { reportCheckpointInput } from '#roppo-harness'

export const pathInput = z.string().refine(validRetainedPath,
  'Choose a relative workspace path: no leading "/" or trailing "/", and no empty, "." or ".." segments. Absolute paths outside the workspace are not accepted here.')

export function spec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const { $schema, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' })
  return { type: 'function', name, description, inputSchema }
}
// Whole seconds keep short model-supplied waits meaningful. Historical yieldMs stays in milliseconds.
const delegationWait = (canWake:boolean) => z.union([
  z.number().int().min(1).max(300),
  canWake ? z.enum(['background','wake']) : z.literal('background'),
]).optional()
export const delegateInput = z
  .object({
    tasks: z
      .array(
        z
          .object({
            task: z.string().trim().min(1).max(8000).describe('Assignment and desired result.'),
            name: z.string().trim().min(1).max(48).optional().describe('Assistant name chosen by the parent.'),
            title: z.string().trim().min(1).max(80).optional().describe('Short title for the assigned task.'),
            template: z.string().max(130).optional(),
            continueFrom: z.string().uuid().optional().describe('Replace your child on the same issue. Use its job ID to reuse evidence and remaining steps.'),
            workKey: z.string().trim().min(1).max(64).optional().describe('Stable issue key for related assignments. Reuse it when checking an unresolved question.'),
            stepBudget: z.number().int().min(2).max(256).optional().describe('Optional shared step ceiling for a new issue, including descendants and replacements.'),
            reserveForHandoff: z.number().int().min(1).max(255).optional().describe('Steps held for a replacement. The original assistant, its follow-ups and descendants cannot spend them.'),
            fork: z.literal(true).optional().describe('Inherit parent history and role. Omit when selecting a template.'),
            todoId: z.string().trim().min(1).max(64).optional().describe('Optional checklist item ID.'),
            parentTodoId: z.string().trim().min(1).max(64).optional(),
            key: z.string().trim().min(1).max(64).optional(),
            afterReports: z.literal('paged').optional().describe('For after dependencies, offer short previews and allow this task to page the original reports within matching grants. Omit for excerpts only.'),
            after: z.array(z.string().trim().min(1).max(64)).max(maxSubagents - 1).optional(),
            connectorReads:z.array(directDelegatedRead).max(8).optional(),
            requires: z.array(z.enum(webReadTools)).min(1).max(2).optional()
              .describe('Required web tools. The host binds them from the parent grant.'),
            browser: z.boolean().optional().describe('Inherit browser access in an isolated Space. Set false to disable.'),
            restrictions: z.array(restriction).max(4).optional().describe('Additional limits inherited by all descendants.'),
            tools: z.array(z.string().trim().min(1).max(128)).max(128).optional().describe('Optional tool allowlist intersected with parent and role.'),
            fromSnapshot: z.strictObject({
              id:z.string().uuid(), snapshot:z.number().int().min(1).max(24),
              folder:z.string().trim().min(1).max(80)
            }).optional(),
            inputs: z.array(pathInput).max(24).optional().describe('Workspace inputs, or exact file list with snapshotOnly.'),
            snapshotOnly: z.boolean().optional().describe('Restrict to exact inputs without shell.'),
            startingPaths: z.array(pathInput).max(24).optional().describe('Starting points for project discovery.'),
            files: z.array(pathInput).max(24).optional().describe('Exact snapshots. Exclusive with startingPaths.'),
            sharedWord: absoluteFilePath.optional().describe('Exact absolute path returned by word_create_copy. Grants only Word reads and edits on that shared copy.'),
            localFileAccess: z.boolean().optional().describe('Defaults to the parent grant on project tasks. Set false for workspace-only reads.'),
            commands: z.boolean().optional().describe('Set false to withhold commands or true to require a shell before dispatch.'),
            createFiles: z.array(pathInput).max(24).optional(),
            proposeEdits: z.boolean().default(false)
          })
          .strict()
      )
      .min(1)
      .max(maxSubagents),
    wait: delegationWait(true),
    yieldMs: z.number().int().min(1).max(300000).optional(),
    background: z.boolean().optional(),
    wakeOnCompletion: z.literal(true).optional(),
    readers: z.number().int().min(2).max(maxSubagents).optional()
  })
  .strict()
// Keep an object at the schema root for providers that reject top-level unions.
const messageFields = z.strictObject({
  delivery: z.enum(['note','steer','resume']).optional().describe('Exact child job ID. note and steer require a running job. resume requires a finished job and never steers. Omit for automatic steering or continuation.'),
  background:z.boolean().optional().describe('Only for delivery=resume. Return the new job immediately instead of waiting.'),
  workspaceBase:z.enum(['parent','saved']).optional().describe('Resume an integrated project child on the latest parent checkpoint (default) or its saved files.'),
  history: z.enum(['focused','full']).optional().describe('Resuming a child: focus on indexed evidence or keep full web history for close reading.'),
  scope: z.enum(['peer','parent']).optional(),
  decisionId: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('Reply to a pending child decision with decisionId and message only.'),
  question: z.literal(true).optional(),
  replyTo: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  id: z.union([z.string().uuid(),z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)]).optional(),
  parentTodoId: z.string().trim().min(1).max(64).optional(),
  message: z.string().trim().min(1).max(8000).optional(),
  list: z.literal(true).optional(),
  offset: z.number().int().nonnegative().optional(),
})
const snapshotMessageFields=messageFields.extend({
  attachSnapshot:z.strictObject({id:z.string().uuid(),snapshot:z.number().int().min(1).max(24)}).optional()
})
const offerSnapshot=z.number().int().min(1).max(24).optional()
export const messageInput=snapshotMessageFields.extend({offerSnapshot}).transform((args,ctx)=>{
  if(args.offerSnapshot!==undefined && (args.scope!=='peer' || !args.id || !args.message ||
    Object.keys(args).some(k=>!['scope','id','message','offerSnapshot','question','replyTo'].includes(k)))){
    ctx.addIssue({code:'custom',message:'offerSnapshot requires scope=peer, id and message. Select a version you have already published.'})
    return z.NEVER
  }
  if(args.attachSnapshot && args.delivery!=='note' && args.delivery!=='steer'){
    ctx.addIssue({code:'custom',message:'attachSnapshot requires note or steer to an exact active job ID.'})
    return z.NEVER
  }
  if(args.scope==='parent' || args.decisionId){
    if(args.message && !(args.scope && args.decisionId) &&
       Object.keys(args).every(key=>['scope','message','decisionId'].includes(key)))
      return args.scope==='parent' ? {askParent:true as const,message:args.message}
        : {decisionId:args.decisionId!,message:args.message}
    ctx.addIssue({code:'custom',message:'Use scope=parent and message, or decisionId and message, without other fields.'})
    return z.NEVER
  }
  if ((args.background!==undefined && args.delivery!=='resume') ||
      (args.delivery && (args.list || args.scope || args.delivery!=='resume' && (args.workspaceBase || args.history) || !z.string().uuid().safeParse(args.id).success))) {
    ctx.addIssue({code:'custom',message:'Use an exact child job ID and message. Only delivery=resume accepts background, workspaceBase or history with delivery.'})
    return z.NEVER
  }
  if (args.list && !args.workspaceBase && !args.history && !args.parentTodoId && !args.id && !args.message && !args.question && !args.replyTo) return {list:true as const,scope:args.scope,offset:args.offset ?? 0}
  if (!args.list && (!(args.history || args.workspaceBase) || !args.scope) && args.id && args.message && args.offset===undefined && ((!args.question && !args.replyTo) || args.scope==='peer' && !(args.question && args.replyTo)))
    return {id:args.id,message:args.message,attachSnapshot:args.attachSnapshot,offerSnapshot:args.offerSnapshot,delivery:args.delivery,background:args.background,workspaceBase:args.workspaceBase,history:args.history,scope:args.scope,question:args.question,replyTo:args.replyTo,parentTodoId:args.parentTodoId}
  ctx.addIssue({code:'custom',message:'Supply id and message, or list=true and an optional offset.'})
  return z.NEVER
})
const standardMessage=messageFields.omit({parentTodoId:true}).extend({id:z.string().uuid().optional()})
const rootMessage='To answer a decision use decisionId and message only. For a running child use delivery=note for non-interrupting context or steer for immediate corrections. Use delivery=resume to continue a finished job, optionally with background=true. Omission steers live work or resumes finished work and waits. Read existing reports with resource_read. Integrated project children reuse their thread and latest parent files, unpublished work stays private. Or list your children with list=true.'
const peerMessage='For a parent decision use scope=parent and message only. Waits up to 90s, never grants permissions. For progress use report_checkpoint if available. To answer a child send decisionId and message only. Message a teammate with scope=peer, id and message. Peer data arrives between steps without interrupting tools. Add question=true for an answer or replyTo for the answer to a question. list=true with scope=peer lists teammates. Omit scope for your child. A plain message to an exact active sibling ID also routes to that peer.'
const teamMessage=' A direct role ID wakes its standby member. Use an instance ID for a specific child.'
const rootOnly={scope:true,replyTo:true,question:true} as const
export const messageTool=spec('assistant_message',rootMessage,standardMessage.omit(rootOnly))
export const peerTool=spec('assistant_message',peerMessage,standardMessage)
export const teamMessageTool=spec('assistant_message',rootMessage+teamMessage,messageFields.omit(rootOnly))
// Keep the full control inline on hosts with a 2048-byte function limit.
export const snapshotMessageTool=spec('assistant_message',
  'List children with list=true. Role ID wakes standby. Use exact job id for delivery: note queues context, steer interrupts, resume continues finished work. Omit to steer or resume. For a running project child, note or steer can attachSnapshot={id,snapshot} for read-only files from a sibling with matching access.',
  snapshotMessageFields.omit(rootOnly).extend({
    delivery:messageFields.shape.delivery.describe('Explicit job id only.'),
    background:messageFields.shape.background.describe('Resume only.'),
    workspaceBase:messageFields.shape.workspaceBase.describe('Resume integrated work.'),
    history:messageFields.shape.history.describe('Resume context.')
  }))
export const teamPeerTool=spec('assistant_message',peerMessage+teamMessage,messageFields)
export const filePeerTool=spec('assistant_message',
  'scope=peer with list=true lists peers. Send a peer id and message between steps. Use question=true to ask and replyTo only for replyRequested=true. Optional offerSnapshot=N shares your own published version read-only with one active peer. Read received files via job_control workspace with files.id and files.snapshot. For progress use report_checkpoint. scope=parent plus message waits up to 90s for a decision. Reply with decisionId and message. Omit scope for children.',
  messageFields.extend({offerSnapshot,
    delivery:messageFields.shape.delivery.describe('Exact active child for note or steer. Resume finished child.'),
    background:messageFields.shape.background.describe('Resume only.'),
    workspaceBase:messageFields.shape.workspaceBase.describe('Resume integrated work.'),
    history:messageFields.shape.history.describe('Resume context.')
  }))
export const boardInput=z.strictObject({since:z.number().int().nonnegative().optional()})
export const boardTool=spec('team_status','Check progress without interrupting or resuming work. Use jobId for a specific activation and report for resource_read. Pass the last cursor as since for changes only.',boardInput)
export const planReads=new Set(['direct_list','direct_read','direct_search','direct_attachment','view_image','resource_read','direct_delegate','assistant_message','assistant_progress','report_checkpoint','team_status'])
export const reportCheckpointTool=spec('report_checkpoint',checkpointDescription,reportCheckpointInput)
export const noInputsHint = 'Use "inputs": [], "snapshotOnly": true if the task needs no workspace files.'
export const delegateFilesHint = 'Use "files": [] if the task needs no workspace files.'
interface DelegationGrant {
  maxAgents?: number
  nested?: boolean
  project: boolean
  localFileAccess: boolean
  writable: boolean
  snapshots?:boolean
  proposals: boolean
  commands: boolean
  web: readonly (typeof webReadTools[number])[]
}
export function delegateTool(templates: readonly { id: string }[], connectors=false, grant?:DelegationGrant, planning=false, sharedWordAvailable=false, assistantReads=false, team:boolean|'staged'=false, egoBrowser=false) {
  const batchLimit = Math.min(grant?.maxAgents ?? maxSubagents,maxSubagents)
  const allowReaders = connectors && !planning && batchLimit > 1
  const project = grant?.project ?? true
  const commands = !planning && project && (grant?.commands ?? true)
  const web = grant?.web ?? webReadTools
  const task=delegateInput.shape.tasks.element.shape
  const {template:_template,todoId,parentTodoId,connectorReads,requires:_requires,browser,commands:commandField,inputs,fromSnapshot,snapshotOnly,startingPaths,localFileAccess,createFiles,proposeEdits,sharedWord,...common}=task
  const reads = assistantReads
    ? connectorReads.describe('Use a fixed arguments object or arguments="assistant" for a listed tool the child can call with its own arguments.')
    : z.array(delegatedRead).max(8).optional()
  const snapshots = !planning && !grant?.nested && project && grant?.snapshots && grant.writable
  const fields={
    ...(snapshots && {fromSnapshot}),
    ...common,
    files:project ? task.files : task.files.describe('Select only from your assigned files.'),
    ...(project && {startingPaths,inputs,snapshotOnly}),
    ...(!planning && {
      todoId, ...(team && {parentTodoId}),
      ...(egoBrowser && {browser}),
      ...(commands && {commands:commandField}),
      ...(!grant?.nested && sharedWordAvailable && {sharedWord}),
      ...((grant?.localFileAccess ?? true) && {localFileAccess}),
      ...((grant?.proposals ?? true) && {
        createFiles,
        proposeEdits}),
      ...(connectors && { connectorReads:reads, ...(assistantReads && web.length > 0 && {requires:z.array(z.enum(web)).min(1).max(web.length).optional()}) }),
    }),
  }
  const selected = z.strictObject({
    ...fields,
    ...(templates.length && { template: z.enum(templates.map(role => role.id)).optional() }),
  })
  const canWake=!grant?.nested && !planning
  const advertised=delegateInput.omit({background:true,yieldMs:true,wakeOnCompletion:true})
    .extend({wait:delegationWait(canWake)})
  const envelope=allowReaders ? advertised.extend({readers:z.number().int().min(2).max(batchLimit).optional()}) : advertised.omit({readers:true})
  const description = [
    'Start up to '+batchLimit+' assistants. Use continueFrom to reuse evidence and budget.',
    'Omit wait to join. wait="background" returns now. wait=30 (1-300 seconds) returns on first completion, checkpoint, low budget, steering or timeout. Pending jobs continue.',
    canWake && 'wait="wake" also returns now and wakes you on completion.',
    project ? 'Use inputs for project-relative paths only. Omit external mounts. Set snapshotOnly=true to restrict to exact inputs without shell. '+noInputsHint : delegateFilesHint,
    planning ? 'Read-only investigation only.' : grant?.writable === false ? 'Inherit the current workspace limits.'
      : 'Private writable copies by default.',
    snapshots && fields.createFiles && 'Omit createFiles for private project copies. It only lists edit proposals with proposeEdits=true.',
    snapshots && 'Optional task.fromSnapshot={id,snapshot,folder} adds a child’s published files under a new top-level folder in the new project copy.',
    project ? 'Omit snapshotOnly for builds and tests.'
      : 'Only assigned files are available. Descendants cannot gain project access.',
    commands ? 'Shell inherited. commands=true requires shell, false disables it.'
      : 'No shell for descendants. Report missing execution capability to the parent instead of delegating it again.',
    team==='staged' && 'Use one task per stage with its template and parentTodoId. Omit readers for stages. For additional helpers omit both role fields.',
    connectors && !planning && assistantReads && web.length>0 && 'Web reads inherit by default. requires selects required tools. connectorReads replaces defaults.',
    allowReaders && 'For readers=N supply just one connector-only task.',
    egoBrowser && !planning && 'Browser Spaces are isolated. Set browser=false to disable.',
  ].filter(Boolean).join(' ')
  const roleIds = templates.map(role=>role.id)
  const modelRead = delegatedRead.extend({
    arguments: assistantReads ? z.union([modelReadArguments,z.literal('assistant')]) : modelReadArguments,
  })
  // Keep legacy fields on the host for saved tasks. Advertise one path list.
  const {files:legacyFiles,startingPaths:_legacyPaths,...current}=fields
  const modelTask = z.strictObject({
    ...current,
    ...(!project && {files:legacyFiles}),
    ...(connectors && {connectorReads:z.array(modelRead).max(8).optional()}),
    ...(roleIds.length > 0 && {
      template: Buffer.byteLength(JSON.stringify(roleIds)) <= 256 ? z.enum(roleIds).optional() : task.template,
    }),
  })
  const { $schema, ...modelInputSchema } = z.toJSONSchema(envelope.extend({tasks:z.array(modelTask).min(1).max(batchLimit)}), {
    target:'draft-7',io:'input',
    override({jsonSchema}) { delete jsonSchema.description },
  })
  return {
    ...spec('direct_delegate',description,envelope.extend({tasks:z.array(selected).min(1).max(batchLimit)})),
    modelInputSchema: modelInputSchema as JsonObject,
  }
}
