import { visibleWorkbenchPath } from './chat-workbench-files.ts'
import type { ChatRun } from './chat.ts'
import { officeExtensions, officeKinds } from './connected-apps/office-operations.ts'
import { spec, pathInput } from './direct-assistant-tools.ts'
import {
  fileDigest,
  prepareEdit,
  versionedEditCommand,
  editInput,
  fileBytes,
  listPage,
  editFacts,
  listInput,
  readInput,
  readPage,
  searchFiles,
  searchInput,
  validateEdit
} from './direct-files.ts'
import { viewImage, viewImageTool } from './direct-images.ts'
import { applyArtifactInput, directArtifactReader, reviewDirectProposal, proposalLookup } from './direct-proposals.ts'
import type { DirectRunFacts } from './direct-run-facts.ts'
import type { DirectSkillResources } from './direct-skill-resources.ts'
import { response } from './direct-tool-results.ts'
import type { DirectTurnAccess, DirectEffects, DirectToolCall } from './direct-turn-state.ts'
import type { DirectWorkspaceIntegration } from './direct-workspace-integration.ts'
import { chatDownloadMaxBytes } from './execution-limits.ts'
import {
  changeLocalFile,
  localFilePath,
  localFiles,
  localMutationTarget,
  parseLocalChange,
  saveLocalText,
  withLocalMutation
} from './local-files.ts'
import type { MacPermissions } from './macos-permissions.ts'
import { isHostPrivateFile } from './private-files.ts'
import { goalTool } from './roppo-goals.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import type { WorkItem, WorkOwner } from './work.ts'
import { parseFileChange, fileChangeCommand, type JsonObject, applyTextReplacements, ToolNotExecutedError } from '#roppo-harness'
import { basename, extname, isAbsolute, join } from 'node:path'
import { z } from 'zod'

const oneFile = z.object({ path: pathInput }).strict()
const attachmentInput = z
  .object({
    id: z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i),
    offset: z.number().int().nonnegative().default(0)
  })
  .strict()

const deliverInput=oneFile.extend({path:localFilePath,taskId:z.string().uuid().optional()})
export const deliverTool = spec(
  'direct_deliver',
  'Publish a file using a workspace-relative or absolute local path as a downloadable version. For an output from a completed private assistant workspace, supply its taskId.',
  deliverInput
)
export const attachmentTool = spec(
  'direct_attachment',
  'Open a sent chat attachment by ID. Read images using a direct tool call. Continue text and Office pages with nextOffset.',
  attachmentInput
)

// A file-only assistant may have a selected skill but no workspace mount.
// Keep its snapshot reader separate and never fall back to the parent's cwd.
export async function readGrantedResource(
  name: string, args: unknown, workspace: string | undefined, resources: DirectSkillResources | undefined, signal: AbortSignal,
) {
  if (name === viewImageTool.name) return viewImage(args, workspace, resources, signal)
  const page = await resources?.read(name, args, signal)
  if (page) return response(page)
}

export interface FileToolAccess extends Pick<DirectTurnAccess, 'active' | 'childMounts' | 'context' | 'assert' | 'toolAllowed' | 'authorizeAssistantOutput'>, DirectEffects {
  integration: Pick<DirectWorkspaceIntegration, 'resultWorkspace'>
  systemAccess: MacPermissions
  observations: ReadonlyMap<string, DirectRunFacts>
}

export class DirectFileTools {
  constructor(private readonly host: Runtime, private readonly turn: FileToolAccess) {}

  private async runEdit(owner: WorkOwner, command: string, permissionId: string, signal: AbortSignal) {
    const job = await this.host.work.shell({ ...owner, network: false }, command, permissionId, 0, undefined, 'direct_edit')
    const receipt = await this.turn.collect(owner, job, signal)
    return response(receipt, receipt.state === 'completed' && receipt.exitCode === 0)
  }

  private localAccess(owner: WorkOwner) {
    if (this.host.store.get<ChatRun>('chat-run', owner.assignmentId)?.remotePeer)
      throw new ToolNotExecutedError('Remote turns cannot access absolute paths')
    if (owner.agentId && !this.turn.childMounts.get(owner.agentId)?.localFileAccess)
      throw new ToolNotExecutedError('Absolute paths are outside this assistant’s file grant')
    return localFiles(this.host.config.stateDir, owner.cwd)
  }

  private localRead<T>(owner:WorkOwner, name:string, signal:AbortSignal, operation:()=>Promise<T>) {
    const {conversation,run}=this.turn.context(owner.assignmentId)
    if (run.localUi!==true || process.platform!=='darwin') return operation()
    const check=()=>{
      this.turn.assert(owner,signal)
      if (!this.turn.toolAllowed(owner,name) || !this.turn.context(owner.assignmentId).run.localUi)
        throw new ToolNotExecutedError('Local access ended')
      this.localAccess(owner)
    }
    return this.turn.systemAccess.read({conversationId:conversation.id,runId:run.id,agentId:owner.agentId,signal,check},
      this.host.config.stateDir,owner.cwd,operation)
  }

  async list({ owner, name, args, signal }: DirectToolCall) {
    const input=listInput.parse(args)
    if (!isAbsolute(input.directory)) return response(await listPage(owner.cwd,input,signal))
    const page=await this.localRead(owner,name,signal,()=>this.localAccess(owner).listPage(input.directory,{...input,directory:''},signal))
    return response({...page,files:page.files.map(path=>join(input.directory,path))})
  }

  async read({ owner, name, args, signal }: DirectToolCall) {
    const input=readInput.parse(args)
    const page=isAbsolute(input.path) ? await this.localRead(owner,name,signal,()=>this.localAccess(owner).readPage('',input,signal)) :
      await readPage(owner.cwd,input,signal)
    return response(owner.sandbox==='workspace-write' && this.turn.toolAllowed(owner,'file_patch')
      ? this.turn.active.get(owner.assignmentId)!.anchors.remember(owner.agentId ?? '',page,input.offset) : page)
  }

  async search({ owner, name, args, signal }: DirectToolCall) {
    const input=searchInput.parse(args)
    if (isAbsolute(input.directory)) {
      if(input.path||input.paths)throw Error('Use exact paths or directory filters separately.')
      const page=await this.localRead(owner,name,signal,()=>this.localAccess(owner).searchFiles(input.directory,{...input,directory:''},signal))
      return response({...page,matches:page.matches.map(match=>({...match,path:join(input.directory,match.path)})),
        revisions:Object.fromEntries(Object.entries(page.revisions).map(([path,revision])=>[join(input.directory,path),revision]))})
    }
    const paths=input.paths??(input.path?[input.path]:[])
    return response(paths.some(path=>isAbsolute(path)) ? await this.localRead(owner,name,signal,()=>this.localAccess(owner).searchFiles('',input,signal)) :
      await searchFiles(owner.cwd,input,signal))
  }

  async readArtifact({ owner, args }: DirectToolCall) {
    const input = directArtifactReader.parse(args)
    const lookup = proposalLookup(this.host.work, owner)
    const authors = new Set<Pick<WorkItem,'connectorReads'>>()
    for (const id of 'id' in input ? [input.id] : input.ids) {
      if (!applyArtifactInput.safeParse({id}).success) continue
      const author = lookup(id)?.author
      if (author) authors.add(author)
    }
    for (const author of authors) await this.turn.authorizeAssistantOutput(owner, author)
    return response(directArtifactReader.read(input, (id, page) => {
      const file = lookup(id)
      return file && reviewDirectProposal(id, file.source, file.proposal, page)
    }))
  }

  async applyArtifact({ owner, name, args, signal }: DirectToolCall) {
    const parsed = applyArtifactInput.safeParse(args)
    if (!parsed.success) throw Error('invalid_arguments: apply_artifact takes one proposal id.')
    const input = parsed.data
    const file = proposalLookup(this.host.work, owner)(input.id)
    if (!file) throw Error('Unknown proposal in this Direct turn. Use a returned proposal ID.')
    await this.turn.authorizeAssistantOutput(owner, file.author)
    const { source, proposal } = file
    const preview = reviewDirectProposal(input.id, source, proposal, {})
    if (owner.sandbox !== 'workspace-write')
      throw Error('This workspace does not allow edits')
    const facts = { path: source.path, revision: source.revision, proposedRevision: proposal.revision,
      change: JSON.stringify(preview.change ?? preview.hunks) }
    const operations = source.revision === 'new'
      ? [{ at: 0, end: 0, text: proposal.batches.reduce(applyTextReplacements, '') }]
      : proposal.batches.flat()
    const command = versionedEditCommand(owner.cwd, source.path, source.revision, operations)
    return await this.turn.effect(owner, name, input, facts, signal, async permissionId => {
      await this.turn.authorizeAssistantOutput(owner, file.author)
      const result = await this.runEdit(owner, command, permissionId, signal)
      return result.success ? response({ id: input.id, path: source.path, applied: true }) : result
    })
  }

  async attachment({ owner, args, signal, callId }: DirectToolCall) {
    const { id, offset } = attachmentInput.parse(args)
    const {conversation,run}=this.turn.context(owner.assignmentId)
    const value = run.roppoDelivery
      ? this.host.chat.roppos.readAttachment(conversation.owner,run.roppoDelivery,id,offset)
      : (!owner.agentId&&!owner.depth&&this.turn.toolAllowed(owner,goalTool.name)
          ?this.host.chat.personalGoals.readRoomFile(conversation,id,offset):undefined)
        ?? this.host.chat.uploads.directRead(id, owner.assignmentId, offset)
    const active = this.turn.active.get(owner.assignmentId)!
    active.attachments.add(id)
    if (value.kind === 'image')
      return {
        success: true,
        contentItems: [
          { type: 'inputImage' as const, imageUrl: 'data:' + value.mimeType + ';base64,' + value.data }
        ]
      }
    if(value.kind==='file' && this.turn.toolAllowed(owner,'connector_tool_call')){
      const kind=officeKinds.find(kind=>officeExtensions[kind]===extname(value.name).toLowerCase())
      const connectors=active.connectors!
      const connection=kind && 'app:office-'+kind
      if(connection && connectors.apps.entries().some(([id])=>id===connection)){
        const tool=kind+'_read'
        const {revision,readOnly}=connectors.apps.prepare(connection,tool)
        if(!readOnly)throw new ToolNotExecutedError('Office attachment reader is unavailable')
        return await connectors.callApp(owner,{connection,tool,requestId:callId,arguments:{attachmentId:id,offset}},revision,signal)
      }
    }
    return response(value)
  }

  async change({ owner, name, args, signal }: DirectToolCall) {
    if (owner.sandbox !== 'workspace-write') throw Error('This workspace does not allow edits')
    const raw=args as Record<string,unknown>
    if(typeof raw?.path==='string' && isAbsolute(raw.path)) {
      if(owner.agentId)throw new ToolNotExecutedError('Assistant edits belong in its private workspace')
      const input=parseLocalChange(args)
      const resolveTarget=(selected:string,exists:boolean)=>this.localRead(owner,name,signal,()=>
        localMutationTarget(this.host.config.stateDir,selected,exists,owner.cwd))
      const path=await resolveTarget(input.path,true)
      const to=input.to?await resolveTarget(input.to,false):undefined
      if(path===to)throw Error('Choose a different destination')
      const change={...input,path,to}
      const facts={path,revision:input.revision,action:input.action,...(to&&{to})}
      return await this.turn.effect(owner,name,facts,facts,signal,()=>withLocalMutation(to?[path,to]:[path],async()=>response(
        await changeLocalFile(this.host.config.stateDir,change,()=>this.turn.assert(owner,signal),owner.cwd))))
    }
    const change = parseFileChange(args as JsonObject)
    for (const path of [change.path, change.to]) {
      if (path && (!visibleWorkbenchPath(path) || isHostPrivateFile(join(owner.cwd, path)))) throw Error('File is unavailable')
    }
    const { path, revision, action, to } = change
    const facts = { path, revision, action, ...(to && { to }) }
    return await this.turn.effect(owner, name, facts, facts, signal, id => this.runEdit(owner, fileChangeCommand(owner.cwd, change, 512 * 1024), id, signal))
  }

  async deliver({ owner, name, args, signal }: DirectToolCall) {
    const {path,taskId}=deliverInput.parse(args),
      root=taskId?await this.turn.integration.resultWorkspace(owner,taskId,signal):owner.cwd,
      bytes = isAbsolute(path) && !taskId
        ? await this.localRead(owner,name,signal,()=>this.localAccess(owner).fileBytes('',path,chatDownloadMaxBytes))
        : await fileBytes(root, path, chatDownloadMaxBytes)
    this.turn.assert(owner, signal)
    // Compare subsequent handbacks from this exact source without publishing local paths.
    const pathKey = stableDigest(['direct-file', taskId ?? owner.agentId ?? null, isAbsolute(path) ? path : join(root, path)])
    return response(this.host.chat.deliverDirect(owner.assignmentId, basename(path), bytes, pathKey))
  }

  async edit({ owner, name, args, signal, beforePatch }: DirectToolCall) {
    if (owner.sandbox !== 'workspace-write') throw Error('This workspace is read-only')
    const input = name === 'file_patch' ? this.turn.active.get(owner.assignmentId)!.anchors.resolve(owner.agentId ?? '',args) : editInput.parse(args)
    const {run}=this.turn.context(owner.assignmentId)
    const tracked=run.goalWake?.quiet&&!owner.agentId
    if (isAbsolute(input.path)) {
      if (owner.agentId) throw new ToolNotExecutedError('Assistant edits belong in its private workspace')
      const path=await this.localRead(owner,name,signal,()=>localMutationTarget(this.host.config.stateDir,input.path,input.revision!=='new',owner.cwd))
      const selected={...input,path}
      const current=input.revision==='new'?undefined:await this.localRead(owner,name,signal,()=>this.localAccess(owner).sourceText('',path))
      const updated=validateEdit(selected,current)
      return await this.turn.effect(owner,name,selected,editFacts(selected),signal,()=>withLocalMutation([path],async()=>{
        const saved=await saveLocalText(this.host.config.stateDir,path,input.revision,updated,()=>this.turn.assert(owner,signal),owner.cwd)
        if(tracked)this.host.chat.personalGoals.written(run,saved.path,input.revision,saved.revision)
        return response(saved)
      }))
    }
    const prepared=await prepareEdit(owner.cwd,input)
    return await this.turn.effect(owner,name,input,editFacts(input),signal,async id=>{
      if(beforePatch)await beforePatch()
      const result=await this.runEdit(owner,prepared.command,id,signal)
      const diagnostics=this.turn.observations.get(owner.assignmentId)?.diagnostics
      if(result.success && (tracked || diagnostics)){
        const revision=fileDigest(prepared.output())
        if(tracked)this.host.chat.personalGoals.written(run,join(owner.cwd,input.path),input.revision,revision)
        if(this.turn.toolAllowed(owner,'direct_read'))diagnostics?.changed(owner.agentId,input.path,revision)
      }
      return result
    })
  }
}
