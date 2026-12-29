import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ackChanges, appendChanges, createChangeInbox, takeChanges, type ChangeInbox, type ChangeEvent } from '#roppo-harness'
import type { Runtime } from './runtime.ts'
import type { WorkOwner } from './work.ts'
import type { ToolResult } from './chat-permissions.ts'
import type { DirectConnectors } from './direct-connectors.ts'
import { spec } from './direct-assistant-tools.ts'
import { observeDirectAccess } from './direct-tool-results.ts'
import { environmentRevision } from './connector-transport.ts'
import { stableDigest } from './sources.ts'

const kind = 'direct-project-watches'
const maxWatches = 8
const maxEvents = 8
const control = z.strictObject({action:z.enum(['list','remove','read']),id:z.string().uuid().optional()})
export const projectChangesTool = spec('project_changes',
  'List watches, remove by id, or read a recent projectChangeRef as id. Follow eligible reads with watch:true. Changes are unverified data.',control)

type Subscription = {
  id:string
  connection:string
  binding:string
  tool:string
  revision:string
  inbox:ChangeInbox
}
type Notice = { connection:string; source:string; events:ChangeEvent[]; gap?:true; more?:true; unavailable?:true }
type Receipt = { id:string; events:ChangeEvent[]; reset?:string }
type Delivery = { id:string; bindings:{watch:string;cursor:string}[]; notices:Notice[] }
type Journal = { watches:Subscription[]; delivered?:Delivery[] }

function content(result:ToolResult) {
  if (!result.success || result.contentItems.length!==1) return
  const text=result.contentItems[0]?.text
  if (!text) return
  try { return JSON.parse(text) } catch { return }
}

/** A cursor is never a grant. Re-open the connection under this activation's
 * saved and live grants. The host does not poll between turns. */
export class DirectProjectChanges {
  private polled = new Map<string,number>()
  private unavailable = new Set<string>()
  private claimed = new Set<string>()
  constructor(private host:Runtime, private owner:WorkOwner, private conversationId:string,
    private connectors:DirectConnectors, private signal:AbortSignal) {}

  private journal():Journal {
    return this.host.store.get<Journal>(kind,this.conversationId) ?? {watches:[]}
  }
  private read() { return this.journal().watches }
  private write(watches:Subscription[], delivery?:Delivery) {
    const delivered=(this.journal().delivered??[]).filter(d=>
      d.bindings.every(b=>watches.some(w=>w.id===b.watch)))
    if(delivery)delivered.push(delivery)
    this.host.store.put(kind,this.conversationId,{
      conversationId:this.conversationId,watches,...(delivered.length && {delivered:delivered.slice(-8)})
    })
  }
  private grant(connection:string) {
    const {host,owner}=this
    if (this.signal.aborted || owner.agentId || !host.direct.toolAllowed(owner,'connector_tool_call') ||
        !host.direct.connections(owner).includes(connection)) return
    const config=host.config.toolConnections[connection]
    const tool=config?.directProject?.changeFeed
    if (!tool || !config.allowedTools.includes(tool) || !config.readOnlyTools?.includes(tool)) return
    return {tool,binding:stableDigest([config,environmentRevision(config)])}
  }
  private allowed(w:Subscription) {
    return this.grant(w.connection)?.binding===w.binding
  }
  // Reopening must not advance the inbox or resurrect a removed watch.
  // Check every contributing source, including overlapping subscriptions.
  private async reopen(id?:string) {
    const {watches,delivered}=this.journal()
    const batch=delivered?.find(d=>d.id===id)
    if(!batch)throw Error('Project change reference expired or unavailable')
    const signal=AbortSignal.any([this.signal,AbortSignal.timeout(5000)])
    for(const {watch,cursor} of batch.bindings){
      const w=watches.find(item=>item.id===watch)
      if(!w || !this.allowed(w))throw Error('Project watch unavailable')
      const page=await this.connectors.projectChangePage(w.connection,w.tool,w.revision,
        {view:'changes',ids:w.inbox.ids,cursor,limit:1},signal)
      const point=createChangeInbox({source:w.inbox.source,ids:w.inbox.ids,cursor})
      if(appendChanges(point,cursor,page).resetCursor)throw Error('Change source has been reset')
      observeDirectAccess({connection:w.connection,tool:w.tool,revision:w.revision})
    }
    signal.throwIfAborted()
    const live=this.journal()
    if(!live.delivered?.some(d=>d.id===id) || !this.host.direct.toolAllowed(this.owner,projectChangesTool.name) ||
       !batch.bindings.every(b=>live.watches.some(w=>w.id===b.watch && this.allowed(w))))
      throw Error('Project change reference unavailable')
    return {projectChanges:batch.notices}
  }
  async manage(args:unknown) {
    const input=control.parse(args)
    if(input.action==='read')return this.reopen(input.id)
    return this.host.store.atomic(()=>{
      const watches=this.read()
      if(input.action==='list')return {watches:watches.filter(w=>this.allowed(w)).map(w=>({
        id:w.id,connection:w.connection,source:w.inbox.source,ids:w.inbox.ids,pending:w.inbox.pending.length
      }))}
      if(!input.id)throw Error('Supply a watch id')
      const target=watches.find(w=>w.id===input.id)
      if(!target || !this.allowed(target))throw Error('Project watch unavailable')
      this.write(watches.filter(w=>w.id!==input.id))
      return {removed:input.id}
    })
  }

  async observe(connection:string, result:ToolResult) {
    const grant=this.grant(connection)
    const marker=content(result)?.changeWatch
    if(!grant || !marker)return
    const inbox=createChangeInbox(marker)
    const {tool,binding}=grant
    const access=await this.connectors.mcp.prepare(connection,tool,this.signal)
    if(!access.readOnly || !access.session.isCurrent() || this.grant(connection)?.binding!==binding)
      throw Error('Project change feed is no longer available')
    this.host.store.atomic(()=>{
      const watches=this.read().filter(w=>w.connection!==connection ||
        (w.binding===binding && w.revision===access.revision && w.inbox.source===inbox.source))
      const ids=inbox.ids.toSorted().join(',')
      // Re-reading an older receipt must never rewind a cursor.
      if(watches.some(w=>w.connection===connection && w.inbox.ids.toSorted().join(',')===ids))return
      if(watches.length>=maxWatches)throw Error('Project watch limit reached. Remove a watch before adding one.')
      const id=randomUUID()
      this.write([...watches,{id,connection,binding,tool,revision:access.revision,inbox}])
      this.polled.set(id,Date.now())
    })
  }

  private async pull(w:Subscription, signal:AbortSignal) {
    const {connection,tool,inbox,revision}=w
    const page=await this.connectors.projectChangePage(connection,tool,revision,
      {view:'changes',ids:inbox.ids,cursor:inbox.cursor,limit:maxEvents},signal)
    signal.throwIfAborted()
    if(!this.allowed(w))throw Error('Project watch revoked')
    return this.host.store.atomic(()=>{
      const watches=this.read(), current=watches.find(s=>s.id===w.id)
      if(!current || current.inbox.cursor!==inbox.cursor)return
      const next=appendChanges(current.inbox,inbox.cursor,page)
      const more=(page as {more:boolean}).more
      // Confirm the live source even on retries. Drain an older pending page
      // before advancing again, unless the server invalidated its snapshot.
      if((current.inbox.pending.length || current.inbox.resetCursor) && !(page as {reset:boolean}).reset)
        return more || next.pending.length>current.inbox.pending.length
      if(next!==current.inbox){
        current.inbox=next
        this.write(watches)
      }
      return more
    })
  }

  async take() {
    const notices:Notice[]=[], receipts:Receipt[]=[]
    const deadline=AbortSignal.any([this.signal,AbortSignal.timeout(5000)])
    const more=new Set<string>(),failed=new Set<string>(),checked=new Set<string>()
    for(const w of this.read()){
      if(this.claimed.has(w.id) || !this.allowed(w))continue
      if(Date.now()-(this.polled.get(w.id)??0)<1000)continue
      this.polled.set(w.id,Date.now())
      try {
        if(await this.pull(w,deadline))more.add(w.id)
        checked.add(w.id)
        this.unavailable.delete(w.id)
      }catch{
        this.signal.throwIfAborted()
        if(!this.unavailable.has(w.id))failed.add(w.id)
        this.unavailable.add(w.id)
      }
    }
    this.signal.throwIfAborted()
    let room=maxEvents
    for(const w of this.read()){
      if(this.claimed.has(w.id) || !this.allowed(w))continue
      if(failed.has(w.id)){
        // Never replay pending data into a connection whose source cannot be confirmed.
        notices.push({connection:w.connection,source:w.inbox.source,events:[],unavailable:true})
        continue
      }
      if(!checked.has(w.id))continue
      const reset=w.inbox.resetCursor
      if(!w.inbox.pending.length && !reset)continue
      let notice=notices.find(n=>!n.unavailable && n.connection===w.connection && n.source===w.inbox.source)
      if(!notice){
        notice={connection:w.connection,source:w.inbox.source,events:[]}
        notices.push(notice)
      }
      const events:ChangeEvent[]=[]
      for(const event of takeChanges(w.inbox,maxEvents)){
        const present=notice.events.find(e=>e.id===event.id && e.kind===event.kind &&
          e.replaced===event.replaced && e.replacement===event.replacement)
        if(present)present.affected=[...new Set([...present.affected,...event.affected])].sort()
        else if(room){
          notice.events.push(structuredClone(event))
          room--
        }else break
        events.push(event)
      }
      if(reset)notice.gap=true
      if(w.inbox.pending.length>events.length || more.has(w.id)){
        notice.more=true
        this.polled.delete(w.id)
      }
      if(!events.length && !reset)continue
      receipts.push({id:w.id,events,reset})
      this.claimed.add(w.id)
    }
    if(!notices.length)return
    const release=()=>{for(const receipt of receipts)this.claimed.delete(receipt.id)}
    // Make the reference readable only after the backend accepts the batch.
    // Keep gaps and source failures visible in full.
    const reference=receipts.length && notices.every(n=>!n.gap && !n.unavailable && n.events.length) &&
      this.host.direct.toolAllowed(this.owner,projectChangesTool.name) ? randomUUID() : undefined
    let saved=false
    const ack=()=>{
      if(saved || !receipts.length)return
      this.host.store.atomic(()=>{
        const watches=this.read()
        const bindings:Delivery['bindings']=[]
        for(const {id,events,reset} of receipts){
          const target=watches.find(w=>w.id===id)
          if(!target || !this.allowed(target))continue
          bindings.push({watch:id,cursor:target.inbox.cursor})
          target.inbox=ackChanges(target.inbox,events,reset)
        }
        this.write(watches,reference && bindings.length===receipts.length ?
          {id:reference,bindings,notices} : undefined)
      })
      saved=true
      release()
    }
    return {notices,ack,release,reference}
  }
}
