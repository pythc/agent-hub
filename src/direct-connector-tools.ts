import { actionFacts, permissionActionId } from './chat-permissions.ts'
import { isOfficeConnection } from './connected-apps/office-operations.ts'
import { observeConnector } from './connector-activity.ts'
import { directConnectionCatalogInput, connectionCallInput } from './connector-tool-contract.ts'
import { deviceFacts } from './device-settings.ts'
import { catalogPrefix, type DirectMcpCatalog } from './direct-mcp-catalog.ts'
import type { DirectMcp } from './direct-mcp.ts'
import { checkDirectMcpRead, response } from './direct-tool-results.ts'
import type { DirectTurnAccess, DirectEffects, DirectToolCall } from './direct-turn-state.ts'
import type { Runtime } from './runtime.ts'
import { bodyDigest, stableDigest } from './sources.ts'
import { sshWorkspaceTarget } from './ssh-workspaces.ts'
import type { WorkOwner } from './work.ts'
import { type TeamRead, ToolNotExecutedError } from '#roppo-harness'

export interface ConnectorToolAccess extends Pick<DirectTurnAccess, 'active' | 'actors' | 'context' | 'toolAllowed'>, Pick<DirectEffects, 'effect'> {
  catalog: DirectMcpCatalog
  childMcp: ReadonlyMap<string, DirectMcp>
  catalogContext(owner: WorkOwner): Parameters<DirectMcpCatalog['search']>[0] | undefined
  visibleRead(owner: WorkOwner, row: Readonly<TeamRead>): boolean
}

export class DirectConnectorTools {
  constructor(private readonly host: Runtime, private readonly turn: ConnectorToolAccess) {}

  async manage({ owner, name, args, signal }: DirectToolCall) {
    const current=()=>{
      const context=this.turn.catalogContext(owner)
      if(!context || !this.turn.toolAllowed(owner,name))throw new ToolNotExecutedError('MCP management unavailable')
      return context
    }
    if(name==='mcp_search')return this.turn.catalog.search(current(),args,server=>
      this.turn.active.get(owner.assignmentId)!.evidence.preview(0,row=>
        row.connection===catalogPrefix+server && this.turn.visibleRead(owner,row),1536,true).items)
    return await this.turn.catalog.manage(current,args,(proposal,facts,perform)=>
      this.turn.effect(owner,name,proposal,facts,signal,perform),signal)
  }

  async search({ owner, name, args }: DirectToolCall) {
    if(!this.turn.toolAllowed(owner,name))throw new ToolNotExecutedError('Tool discovery access ended')
    const selection = directConnectionCatalogInput.parse(args)
    const child = owner.agentId ? this.turn.actors.get(owner.agentId)?.input : undefined
    if(owner.agentId && !isOfficeConnection(selection.connection) && this.turn.childMcp.has(owner.agentId)){
      const client=this.turn.childMcp.get(owner.agentId)!
      const granted=this.host.direct.connections(owner)
      if(selection.connection && granted.includes(catalogPrefix+selection.connection))
        throw new ToolNotExecutedError('Use the full connection ID '+catalogPrefix+selection.connection)
      if(!granted.length || selection.connection && !granted.includes(selection.connection))
        throw new ToolNotExecutedError('No active grant for this connection. Use mcp_search for catalog status and available requests.')
      return response(await client.catalog(selection))
    }
    if(child?.sharedWord && !child.project && !child.workspaceTask && selection.connection!=='app:office-word')
      throw new ToolNotExecutedError('Specify app:office-word for your shared copy.')
    if(owner.agentId && !isOfficeConnection(selection.connection))
      throw new ToolNotExecutedError('Specify an Office connection for this assistant. Web tools require a grant from your parent.',{
        status:'connector_grant_missing',retryable:false,
      })
    const connectors=this.turn.active.get(owner.assignmentId)!.connectors!
    if (!this.host.direct.connections(owner).length && !connectors.apps.size) throw Error('No connections were granted')
    return response(await connectors.mcp.catalog(selection,connectors.apps))
  }

  async call({ owner, name, args, signal }: DirectToolCall) {
    const input = connectionCallInput.parse(args)
    if(owner.agentId && input.connection.startsWith(catalogPrefix)){
      const client=this.turn.childMcp.get(owner.agentId)
      if(!client || !this.host.direct.catalogConnection(owner,input.connection)?.assistantReadTools?.includes(input.tool))
        throw new ToolNotExecutedError('No delegated MCP read grant')
      const info=await client.prepare(input.connection,input.tool,signal)
      if(!info.readOnly)throw new ToolNotExecutedError('Delegated MCP tools must be read only')
      checkDirectMcpRead(true,stableDigest([info.config,info.env]))
      const connectors=this.turn.active.get(owner.assignmentId)!.connectors!
      const output=await connectors.callMcp(owner,input,info.revision,signal,undefined,client)
      await connectors.assertAccess({connection:input.connection,tool:input.tool,revision:info.revision},true,client)
      return output
    }
    if(owner.agentId && !isOfficeConnection(input.connection) && this.turn.childMcp.has(owner.agentId)){
      const full=catalogPrefix+input.connection
      throw new ToolNotExecutedError(this.host.direct.catalogConnection(owner,full)
        ? 'Use the full connection ID '+full
        : 'No delegated MCP grant for this connection. Check mcp_search or use an assigned read.')
    }
    if(owner.agentId && (!isOfficeConnection(input.connection) || typeof input.arguments.filePath!=='string'))
      throw new ToolNotExecutedError('Use a filePath on an Office connection for this assistant')
    const child=owner.agentId ? this.turn.actors.get(owner.agentId)?.input : undefined
    if (child?.sharedWord && ((!child.project && !child.workspaceTask) ||
        input.arguments.filePath===child.sharedWord) &&
        (input.connection!=='app:office-word' || !['word_read','word_batch_edit'].includes(input.tool) ||
          input.arguments.filePath!==child.sharedWord))
      throw new ToolNotExecutedError('Use word_read or word_batch_edit on the exact sharedWord path.')
    if (input.connection.startsWith('app:')) {
      const connectors=this.turn.active.get(owner.assignmentId)!.connectors!
      const {app,readOnly,revision}=connectors.apps.prepare(input.connection,input.tool)
      checkDirectMcpRead(readOnly, revision)
      const call=(id:string)=>connectors.callApp(owner,{...input,requestId:id},revision,signal)
      if(readOnly) return await call(input.requestId)
      const fact=observeConnector(this.host.activity.currentObservation(),'app',readOnly)
      let invoked=false
      const result=await this.turn.effect(owner,name,input,
        {...actionFacts(name,input),...app.provider.approvalFacts?.(),connection:input.connection,tool:input.tool,version:revision},signal,
        id=>{
          if(this.turn.active.get(owner.assignmentId)?.session)
            this.host.permissions.bindConnectorReceipt(id,bodyDigest([owner.ticketId,owner.agentId??'',id]))
          invoked=true
          if(fact)fact.authorized=true
          return call(id)
        })
      if(result.success && !invoked) {
        const {app}=connectors.apps.prepare(input.connection,input.tool)
        const value=JSON.parse(result.contentItems[0]?.text??'null')
        const resource=app.provider.accessResource?.(input.tool,input.arguments,value,{taskId:owner.agentId??owner.assignmentId})
        await connectors.assertAccess({connection:input.connection,tool:input.tool,revision,resource})
        if(fact)fact.reused=true
      }
      return result
    }
    if (!this.host.direct.connections(owner).includes(input.connection))
      throw Error('MCP connection was not granted')
    const connectors = this.turn.active.get(owner.assignmentId)!.connectors!
    const info = await connectors.mcp.prepare(input.connection, input.tool, signal)
    checkDirectMcpRead(info.readOnly, stableDigest([info.config, info.env]))
    const fact = observeConnector(this.host.activity.currentObservation(), 'mcp', info.readOnly)
    const perform = (id: string) => {
      if (!info.session.isCurrent()) throw new ToolNotExecutedError('The MCP binding changed before dispatch')
      return connectors.callMcp(owner, { ...input, requestId: id }, info.revision, signal)
    }
    const workspace = sshWorkspaceTarget(this.host, this.turn.context(owner.assignmentId).conversation.owner, input.connection)
    const facts = { ...actionFacts(name,input), connection:input.connection, tool:input.tool, version:info.revision,
      ...(workspace && deviceFacts(workspace)) }
    const result = info.readOnly
      ? await perform(input.requestId)
      : await this.turn.effect(owner, name, input, facts, signal, async approvalId => {
          const actor = this.host.chat.permissionActor(owner.assignmentId,undefined,owner.agentId)
          if (!actor) throw new ToolNotExecutedError('Chat permission expired')
          // Keep the original effect key across upgrades and rollback. Approval uses the full current contract.
          const operation = permissionActionId(actor, name, input, {...facts,version:info.receiptVersion})
          if(this.turn.active.get(owner.assignmentId)?.session)
            this.host.permissions.bindConnectorReceipt(approvalId,bodyDigest([owner.ticketId,owner.agentId??'',operation]))
          if (fact) fact.authorized = true
          return perform(operation)
        },undefined,undefined,info.config.writePartitions)
    if (!result.permission)
      await connectors.assertAccess({ connection: input.connection, tool: input.tool, revision: info.revision })
    if(result.success && info.readOnly && input.arguments.watch===true && !owner.agentId)
      await this.turn.active.get(owner.assignmentId)?.projectChanges?.observe(input.connection,result)
    if (fact && !info.readOnly && !fact.authorized && result.success) fact.reused = true
    return result
  }
}
