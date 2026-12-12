import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ChatError } from './chat-errors.ts'
import { sidebarPreviewText } from './chat-sidebar.ts'
import type { ChatConversation, ChatRun, ChatSessions } from './chat.ts'
import { spec } from './direct-assistant-tools.ts'
import { messageCharacters } from './execution-limits.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'

const maxMembers = 32
const maxAgentDeliveries = 48
const id = z.string().uuid()
const name = z.string().trim().min(1).max(80)
const text = z.string().trim().min(1).max(messageCharacters)
const members = z.array(id).max(maxMembers)
const systemPrompt = z.string().trim().min(1).max(8000)
const offset = z.number().int().nonnegative().safe().optional()
const before = z.number().int().positive().safe().optional()
const actions = ['list', 'create', 'create_group', 'invite', 'send_group', 'send_private', 'history'] as const

// Keep the wire schema a plain object across providers. Validate each action after decoding.
const parameters = z.object({
  action:z.enum(actions), name:name.optional(), systemPrompt:systemPrompt.optional(), members:members.optional(),
  roomId:id.optional(), recipientId:id.optional(), mentions:members.optional(), text:text.optional(), offset, before,
}).strict()
const actionInput = z.discriminatedUnion('action', [
  z.object({action:z.literal('list'),offset}).strict(),
  z.object({action:z.literal('create'),name,systemPrompt}).strict(),
  z.object({action:z.literal('create_group'),name,members:members.min(1)}).strict(),
  z.object({action:z.literal('invite'),roomId:id,members:members.min(1)}).strict(),
  z.object({action:z.literal('send_group'),roomId:id,text,mentions:members.optional()}).strict(),
  z.object({action:z.literal('send_private'),recipientId:id,text}).strict(),
  z.object({action:z.literal('history'),roomId:id,before}).strict(),
])
export const roppoTool = spec('roppo_manage',
  'Manage persistent main Roppos. list returns IDs. create takes name and systemPrompt. create_group takes name and member IDs and includes you. invite adds members. send_group wakes only IDs in mentions. send_private takes recipientId. history reads a room you belong to.',
  parameters)
export const roppoUserPost = z.object({clientMessageId:id,text}).strict()
export const roppoRoomRename = z.object({name}).strict()

export function roppoReadOnly(args:unknown) {
  const input=actionInput.safeParse(args)
  return input.success&&(input.data.action==='list'||input.data.action==='history')
}

export type RoppoProfile = {name:string;systemPrompt:string}
export type RoppoChannel = {roomId:string;recipientId:string}
export type RoppoDelivery = RoppoChannel & {
  kind:'group'|'private'
  messageId:string
  origin:string
  sender?:{id:string;name:string}
}
type Room = {
  id:string
  owner:string
  kind:'group'|'private'
  title?:string
  members:string[]
  threads:Record<string,string>
  sequence:number
  updatedAt:number
}
type RoomMessage = {
  id:string
  roomId:string
  sequence:number
  sender?:{id:string;name:string}
  text:string
  mentions:string[]
  receivedBy:string[]
  runs:{recipientId:string;runId:string}[]
  replyTo?:string
  createdAt:number
}
type Notice = {type:'directory'} | {type:'room';roomId:string;previewChanged?:true} | {type:'deleted';roomId:string}

export class ChatRoppos {
  private listeners=new Map<string,Set<(notice:Notice)=>void>>()

  constructor(private host:Runtime, private chat:ChatSessions) {
    host.store.db.exec("CREATE INDEX IF NOT EXISTS chat_roppo_room_owner ON records(json_extract(body,'$.owner'),json_extract(body,'$.updatedAt')) WHERE kind='chat-roppo-room'")
    host.store.db.exec("CREATE INDEX IF NOT EXISTS chat_roppo_message_page ON records(json_extract(body,'$.roomId'),json_extract(body,'$.sequence')) WHERE kind='chat-roppo-message'")
  }

  subscribe(owner:string,listener:(notice:Notice)=>void) {
    const listeners=this.listeners.get(owner)??new Set()
    listeners.add(listener)
    this.listeners.set(owner,listeners)
    return ()=>{
      listeners.delete(listener)
      if(!listeners.size)this.listeners.delete(owner)
    }
  }

  close() { this.listeners.clear() }

  private notify(owner:string,notice:Notice) {
    queueMicrotask(()=>{for(const listener of this.listeners.get(owner)??[])listener(notice)})
  }

  private rooms(owner:string,member?:string,offset=0,limit=40) {
    const rows=this.host.store.db.prepare(
      "SELECT body FROM records WHERE kind='chat-roppo-room' AND json_extract(body,'$.owner')=? "+
      "AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(body,'$.members') WHERE value=?)) "+
      "ORDER BY json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT ? OFFSET ?"
    ).all(owner,member??null,member??null,limit,offset)
    return rows.map(row=>JSON.parse(String(row.body)) as Room)
      .filter(room=>!this.host.memory.cleanup.blocked('chat-roppo-room',room.id,room))
  }

  private roomInfo(room:Room,includeConversationTitles=false) {
    const members=room.members.map(id=>{
      const agent=this.host.store.get<ChatConversation>('chat-conversation',id)
      return {id,name:agent?.roppoProfile?.name??'roppo',...(includeConversationTitles&&agent?.title&&{title:agent.title}),
        unavailable:!agent||agent.archived||agent.deletedAt!==undefined||this.host.memory.cleanup.blocked('chat-conversation',id,agent)}
    })
    return {id:room.id,kind:room.kind,title:room.title??members.map(member=>member.name).join(' · '),members,updatedAt:room.updatedAt}
  }

  directory(owner:string) {
    const latest=this.host.store.db.prepare(
      "SELECT body FROM records WHERE kind='chat-roppo-message' AND json_extract(body,'$.roomId')=? "+
      "ORDER BY json_extract(body,'$.sequence') DESC"
    )
    const rooms=this.rooms(owner,undefined,0,-1).map(room=>{
      let preview=''
      let privateNotice:{senderId:string;createdAt:number}|undefined
      for(const row of latest.iterate(room.id)){
        const message=JSON.parse(String(row.body)) as RoomMessage
        if(this.host.memory.cleanup.blocked('chat-roppo-message',message.id,message))continue
        if(!preview)preview=sidebarPreviewText(message.text)
        if(room.kind==='private'&&!message.replyTo&&message.sender){
          privateNotice={senderId:message.sender.id,createdAt:message.createdAt}
          break
        }
        if(room.kind==='group'&&preview)break
      }
      return {...this.roomInfo(room,true),preview,...(privateNotice&&{privateNotice})}
    })
    return {rooms,assistants:this.chat.namedRoppos(owner)}
  }

  private get(owner:string,roomId:string,member?:string) {
    const room=this.host.store.get<Room>('chat-roppo-room',roomId)
    if(!room||room.owner!==owner||(member&&!room.members.includes(member))||
       this.host.memory.cleanup.blocked('chat-roppo-room',room.id,room))
      throw new ChatError('roppo_room_missing','Roppo room not found.',404)
    return room
  }

  private messages(room:Room,before:number,limit:number,member?:string) {
    const rows=this.host.store.db.prepare(
      "SELECT body FROM records WHERE kind='chat-roppo-message' AND json_extract(body,'$.roomId')=? "+
      "AND json_extract(body,'$.sequence')<? AND (? IS NULL OR json_extract(body,'$.sender.id')=? "+
      "OR EXISTS (SELECT 1 FROM json_each(body,'$.receivedBy') WHERE value=?)) "+
      "ORDER BY json_extract(body,'$.sequence') DESC LIMIT ?"
    ).all(room.id,before,member??null,member??null,member??null,limit+1)
    const items=rows.slice(0,limit).map(row=>JSON.parse(String(row.body)) as RoomMessage)
    return {
      messages:items.filter(message=>!this.host.memory.cleanup.blocked('chat-roppo-message',message.id,message)).reverse(),
      ...(rows.length>limit&&{before:items.at(-1)!.sequence}),
    }
  }

  view(owner:string,roomId:string,before=Number.MAX_SAFE_INTEGER) {
    const room=this.get(owner,roomId)
    const page=this.messages(room,before,50)
    const job=this.host.store.db.prepare("SELECT state FROM jobs WHERE id=? AND kind='direct'")
    return {...page,room:this.roomInfo(room,true),messages:page.messages.map(({runs,receivedBy,...message})=>({
      ...message,
      deliveries:runs.map(({recipientId,runId})=>({recipientId,state:String(job.get('direct:'+runId)?.state??'unavailable')})),
    }))}
  }

  rename(owner:string,roomId:string,input:z.infer<typeof roppoRoomRename>) {
    return this.host.store.atomic(()=>{
      const room=this.get(owner,roomId)
      if(room.kind!=='group')throw new ChatError('roppo_group_required','Only group rooms can be renamed.',400)
      if(room.title!==input.name){
        room.title=input.name
        this.host.store.put('chat-roppo-room',room.id,room)
        this.notify(owner,{type:'directory'})
      }
      return this.roomInfo(room,true)
    })
  }

  delete(owner:string,roomId:string) {
    const store=this.host.store
    return store.atomic(()=>{
      if(store.get<Pick<Room,'owner'>>('chat-roppo-room-deleted',roomId)?.owner===owner)
        return {deleted:true as const}
      const room=this.get(owner,roomId)
      if(room.kind!=='group')throw new ChatError('roppo_group_required','Only group rooms can be deleted.',400)
      const busy=store.db.prepare(`SELECT 1 FROM jobs WHERE kind='direct'
        AND state IN ('pending','running','background','paused')
        AND json_extract(payload,'$.conversationId') IN (SELECT value FROM json_each(?)) LIMIT 1`)
      if(busy.get(JSON.stringify(Object.values(room.threads))))
        throw new ChatError('roppo_room_busy','This group still has active work. Wait for it to finish before deleting the group.')

      // Keep the delivery history and prevent interrupted turns from being resumed.
      for(const [recipientId,threadId] of Object.entries(room.threads)){
        const thread=store.get<ChatConversation>('chat-conversation',threadId)
        if(thread?.owner===owner&&thread.roppoDelivery?.roomId===roomId&&thread.roppoDelivery.recipientId===recipientId&&!thread.archived)
          store.put('chat-conversation',threadId,{...thread,archived:true})
      }
      // Older hosts enumerate only live room records, so a rollback cannot show this room again.
      store.db.prepare(`UPDATE records SET kind='chat-roppo-room-deleted',body=json_set(body,'$.deletedAt',?)
        WHERE kind='chat-roppo-room' AND id=?`).run(Date.now(),roomId)
      this.notify(owner,{type:'deleted',roomId})
      return {deleted:true as const}
    })
  }

  post(owner:string,roomId:string,input:z.infer<typeof roppoUserPost>) {
    return this.host.store.atomic(()=>{
      const room=this.get(owner,roomId)
      if(room.kind!=='group')throw new ChatError('roppo_group_required','Only group rooms accept user broadcasts.',400)
      const key=stableDigest([owner,room.id,input.clientMessageId])
      return this.effect(key,input,()=>this.publish(room,input.text,[],room.members,'room:'+key))
    })
  }

  call(conversation:ChatConversation,run:ChatRun,args:unknown,callId?:string):unknown {
    const input=actionInput.parse(args)
    const owner=conversation.owner
    const active=run.roppoDelivery
    const agent=this.chat.roppo(owner,active?.recipientId??conversation.id)
    if(active?.sender&&(input.action==='create'||input.action==='create_group'||input.action==='invite'))
      throw new ChatError('roppo_user_turn_required','Manage Roppo membership or profiles from a direct user request.',403)
    if(input.action==='history'){
      const room=this.get(owner,input.roomId,agent.id)
      const page=this.messages(room,input.before??Number.MAX_SAFE_INTEGER,12,agent.id)
      return {...page,room:this.roomInfo(room),messages:page.messages.map(({id,sender,text,mentions,replyTo})=>
        ({id,from:sender??{name:'User'},text:text.length>2000?text.slice(0,1999)+'…':text,mentions,replyTo}))}
    }
    if(input.action==='list'){
      const offset=input.offset??0
      const agents=this.chat.roppoContacts(owner,offset,41)
      const rooms=this.rooms(owner,agent.id,offset,41)
      return {self:agent.id,agents:agents.slice(0,40),rooms:rooms.slice(0,40).map(room=>this.roomInfo(room)),
        ...(agents.length>40||rooms.length>40?{nextOffset:offset+40}:{})}
    }
    const key=stableDigest([run.id,callId??stableDigest(input)])
    return this.host.store.atomic(()=>this.effect(key,input,()=>{
      const sender={id:agent.id,name:agent.roppoProfile?.name??'roppo'}
      const origin=active?.origin??run.id
      if(input.action==='create'){
        const created=this.chat.createNamedRoppo(owner,{name:input.name,systemPrompt:input.systemPrompt})
        this.notify(owner,{type:'directory'})
        return {id:created.id,name:created.agentName}
      }
      if(input.action==='create_group'){
        const members=[...new Set([agent.id,...input.members])]
        if(members.length<2)throw new ChatError('roppo_members_required','Choose another Roppo for the group.',400)
        const room=this.newRoom(owner,'group',members,input.name)
        this.save(room)
        this.notify(owner,{type:'directory'})
        return this.roomInfo(room)
      }
      if(input.action==='invite'){
        const room=this.get(owner,input.roomId,agent.id)
        if(room.kind!=='group')throw new ChatError('roppo_group_required','Invite members to a group room.',400)
        room.members=[...new Set([...room.members,...input.members])]
        this.validateMembers(owner,room.members)
        this.save(room)
        this.notify(owner,{type:'directory'})
        return this.roomInfo(room)
      }
      if(input.action==='send_private'){
        const peer=this.chat.roppo(owner,input.recipientId)
        if(peer.id===agent.id)throw new ChatError('roppo_recipient_required','Choose a different Roppo.',400)
        const members=[agent.id,peer.id].sort()
        const roomKey=stableDigest([owner,members])
        const pair=this.host.store.get<{roomId:string}>('chat-roppo-private',roomKey)
        const room=pair?this.get(owner,pair.roomId,agent.id):this.newRoom(owner,'private',members)
        const result=this.publish(room,input.text,[],[peer.id],origin,sender)
        if(!pair){
          this.host.store.put('chat-roppo-private',roomKey,{roomId:room.id})
          this.notify(owner,{type:'directory'})
        }
        return result
      }
      const room=this.get(owner,input.roomId,agent.id)
      if(room.kind!=='group')throw new ChatError('roppo_group_required','Use send_private for direct messages.',400)
      const mentions=[...new Set(input.mentions)]
      if(mentions.some(id=>id===agent.id||!room.members.includes(id)))
        throw new ChatError('roppo_mention_invalid','Mention other members of this group by ID.',400)
      return this.publish(room,input.text,mentions,mentions,origin,sender)
    }))
  }

  private effect<T>(key:string,input:unknown,work:()=>T):T {
    const store=this.host.store,fingerprint=stableDigest(input)
    const previous=store.get<{fingerprint:string;result:T}>('chat-roppo-operation',key)
    if(previous){
      if(previous.fingerprint!==fingerprint)throw new ChatError('roppo_operation_conflict','This operation ID already has different content.')
      return previous.result
    }
    const result=work()
    store.put('chat-roppo-operation',key,{fingerprint,result})
    return result
  }

  private validateMembers(owner:string,members:string[]) {
    if(members.length>maxMembers)throw new ChatError('roppo_group_full','A group can contain at most '+maxMembers+' Roppos.',400)
    return members.map(id=>this.chat.roppo(owner,id))
  }

  private newRoom(owner:string,kind:Room['kind'],members:string[],title?:string):Room {
    this.validateMembers(owner,members)
    this.host.store.requireRoppoChatSchema()
    return {id:randomUUID(),owner,kind,title,members,threads:{},sequence:0,updatedAt:Date.now()}
  }

  private save(room:Room) { this.host.store.put('chat-roppo-room',room.id,{...room,updatedAt:Date.now()}) }

  private publish(room:Room,text:string,mentions:string[],recipients:string[],origin:string,sender?:RoomMessage['sender']) {
    const targets=this.validateMembers(room.owner,recipients)
    const store=this.host.store
    if(sender&&recipients.length){
      const count=(store.get<{count:number}>('chat-roppo-chain',origin)?.count??0)+recipients.length
      if(count>maxAgentDeliveries)
        throw new ChatError('roppo_delivery_limit','This request reached its Roppo delivery limit. Return the results already gathered.',409)
      store.put('chat-roppo-chain',origin,{count})
    }
    const messageId=randomUUID()
    const runs=targets.map(target=>{
      const delivery=this.chat.enqueueRoppoDelivery(target,room.threads[target.id],{
        roomId:room.id,kind:room.kind,messageId,recipientId:target.id,origin,sender,
      },text)
      room.threads[target.id]=delivery.conversationId
      return {recipientId:target.id,runId:delivery.runId}
    })
    const message:RoomMessage={id:messageId,roomId:room.id,sequence:++room.sequence,sender,text,mentions,receivedBy:recipients,runs,createdAt:Date.now()}
    store.put('chat-roppo-message',message.id,message)
    this.save(room)
    this.notify(room.owner,{type:'room',roomId:room.id,previewChanged:true})
    return {roomId:room.id,messageId,recipients}
  }

  // A final answer is visible to the room owner and to the other side of a DM.
  // An explicit send is required to start another activation.
  complete(run:ChatRun,answer:string) {
    const delivery=run.roppoDelivery
    if(!delivery)return
    const store=this.host.store,room=store.get<Room>('chat-roppo-room',delivery.roomId)
    const parent=store.get<RoomMessage>('chat-roppo-message',delivery.messageId)
    if(!room||!parent||!answer.trim()||this.host.memory.cleanup.blocked('chat-roppo-room',room.id,room)||
       this.host.memory.cleanup.blocked('chat-roppo-message',parent.id,parent)||
       !parent.runs.some(item=>item.runId===run.id&&item.recipientId===delivery.recipientId))return
    const agent=store.get<ChatConversation>('chat-conversation',delivery.recipientId)
    const id='reply:'+run.id
    if(!agent||store.get('chat-roppo-message',id))return
    const item:RoomMessage={id,roomId:room.id,sequence:++room.sequence,createdAt:Date.now(),
      sender:{id:agent.id,name:agent.roppoProfile?.name??'roppo'},text:answer,mentions:[],
      receivedBy:room.kind==='private'&&parent.sender?[parent.sender.id]:[],runs:[],replyTo:parent.id}
    store.put('chat-roppo-message',item.id,item)
    this.save(room)
    this.notify(room.owner,{type:'room',roomId:room.id,previewChanged:true})
  }

  deliveryChanged(run:ChatRun|undefined) {
    const delivery=run?.roppoDelivery
    if(!delivery)return
    const room=this.host.store.get<Room>('chat-roppo-room',delivery.roomId)
    if(room)this.notify(room.owner,{type:'room',roomId:room.id})
  }
}
