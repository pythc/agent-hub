import type { ChatConversation, ChatMessage } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import type { Runtime } from './runtime.ts'

// Keep references, never a second copy of private chat text. Recheck the source
// and the current membership whenever a turn actually uses a memory.
type Reference = {id:string;roomId?:string;span?:[number,number]}
type Index = {conversationId:string;items:Reference[]}
type RoomSource = {roomId:string;sender?:unknown;text:string;runs:{recipientId:string}[];createdAt:number}
type Fact = {text:string;at:number}

const remember=/^(?:请(?:你)?|帮我|麻烦你)?(?:记住|记下|记得|牢记|记一下|以后记住|please\s+remember|remember|keep in mind)(?:\s+that\b)?[\s:：,，]*/iu
const preference=/^(?:我的.{1,36}(?:是|叫|为|改成|改为)|我(?:叫|住在|喜欢|偏好|习惯|不喜欢|希望你)|以后(?:请|都|用)|(?:项目|代号|暗号|偏好).{0,24}(?:是|叫|为|改成)|my .{1,48} (?:is|are) |i (?:prefer|like|live in|am) |always |never )/iu
const forget=/^(?:请(?:你)?|帮我)?(?:忘掉|忘记|删除记忆|清除记忆|不要再记|please forget|forget)\s*[:：]?\s*/iu
const privateOnly=/(?:不要|不能|禁止|别|不许|不准|不要再).{0,25}(?:群|公开|转告|透露|告诉别人|分享|记住)|(?:仅限|只在|只限|仅在|仅供|只能在|只留在|只告诉).{0,8}(?:私聊|私信|你我)|保密|私密|不外传|密码|令牌|密钥|验证码|身份证|银行卡|(?:private|dm) only|keep .{0,30}private|do(?: not|n['’]t) (?:share|tell|mention|repeat|save)|password|api[ _-]?key|access[ _-]?token|bearer\s+|-----BEGIN |\bsk-[\w-]{12,}/iu
function extract(raw:string,explicitOnly=false) {
  const text=raw.trim().replace(/^(?:@[^，,：:\s]+\s+)+/u,'')
  if(!text||text.length>2000||privateOnly.test(text)||(!remember.test(text)&&(explicitOnly||!preference.test(text))))return
  const value=text.replace(remember,'').split(/[。！？\n]|[.!?]\s/u)[0]?.trim()
  if(value&&value.length<=400&&!/[?？]$/u.test(text))return value
}
function excerpt(raw:string,ref:Reference){
  if(!ref.span)return extract(raw,!!ref.roomId)
  if(privateOnly.test(raw)||forget.test(raw.trim()))return
  const value=raw.slice(...ref.span)
  if(value.length>=2&&value.length<=400)return value
}
function subject(text:string){
  return text.match(/^(.{2,40}?)(?:改为|改成|是|叫|为|[:：]|\s+is\s+)/iu)?.[1]?.toLowerCase()
}

export class RoppoMemory {
  constructor(private host:Runtime){}

  private read(bot:ChatConversation,ref:Reference):Fact|undefined {
    const {store,memory}=this.host
    if(ref.roomId){
      const room=store.get<{owner:string;members:string[]}>('chat-roppo-room',ref.roomId)
      const msg=store.get<RoomSource>('chat-roppo-message',ref.id)
      if(!room||room.owner!==bot.owner||!room.members.includes(bot.id)||memory.cleanup.blocked('chat-roppo-room',ref.roomId,room)||
        !msg||msg.roomId!==ref.roomId||msg.sender||!msg.runs.some(r=>r.recipientId===bot.id)||memory.cleanup.blocked('chat-roppo-message',ref.id,msg))return
      const text=excerpt(msg.text,ref)
      if(text)return {text,at:msg.createdAt}
    }else{
      const msg=store.get<ChatMessage>('chat-message',ref.id)
      if(!msg||msg.conversationId!==bot.id||msg.role!=='user'||msg.quote||msg.skill||memory.cleanup.blocked('chat-message',ref.id,msg))return
      const text=excerpt(msg.text,ref)
      if(text)return {text,at:msg.createdAt}
    }
  }

  private apply(bot:ChatConversation,index:Index,ref:Reference,raw:string){
    const request=raw.trim().replace(/^(?:@[^，,：:\s]+\s+)+/u,'')
    const erase=forget.test(request)
    const restrict=privateOnly.test(request)
    if(!erase&&!restrict&&!ref.span&&!extract(request,!!ref.roomId))return
    const value=erase||restrict?undefined:this.read(bot,ref)
    const match=request.replace(forget,'').replace(/[。.!！]+$/u,'').toLowerCase()
    const clear=erase&&(!match||/^(?:所有|全部|一切|之前的|all|everything)/iu.test(match))
    const key=value&&subject(value.text)
    index.items=index.items.filter(old=>{
      const prior=this.read(bot,old)
      if(!prior||clear||old.id===ref.id)return false
      const lower=prior.text.toLowerCase(),topic=subject(lower)
      if(erase||restrict){
        if(restrict&&/(?:刚才|上面|上一条|that last|what I just)/iu.test(request)&&old===index.items.at(-1))return false
        return !(match&&(lower.includes(match)||match.includes(lower)||topic&&match.includes(topic.replace(/^(?:我的|my )/iu,''))))
      }
      return prior.text!==value?.text&&(!key||key!==topic)
    })
    if(value)index.items.push(ref)
    index.items=index.items.slice(-40)
  }

  private load(bot:ChatConversation){
    const saved=this.host.store.get<Index>('chat-roppo-memory',bot.id)
    if(saved)return saved
    const index:Index={conversationId:bot.id,items:[]}
    // Upgrade existing direct assistants lazily. Do not ingest tool output,
    // assistant replies, fork context or the synthetic input of peer threads.
    const rows=this.host.store.db.prepare("SELECT body FROM records WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=? "+
      "AND json_extract(body,'$.role')='user' AND id LIKE 'user:%' ORDER BY json_extract(body,'$.sequence') DESC LIMIT 160").all(bot.id)
    for(const row of rows.reverse()){
      const msg=JSON.parse(String(row.body)) as ChatMessage
      if(!msg.quote&&!msg.skill&&!this.host.memory.cleanup.blocked('chat-message',msg.id,msg))
        this.apply(bot,index,{id:msg.id},msg.text)
    }
    return index
  }

  observe(bot:ChatConversation,ref:Reference,text:string){
    if(bot.roppoDelivery||bot.executionMode!=='direct')return
    const index=this.load(bot)
    this.apply(bot,index,ref,text)
    this.host.store.put('chat-roppo-memory',bot.id,index)
  }

  // A model may select a fact from the current owner's message, but cannot
  // write arbitrary text, select a peer's message or quote an attachment.
  select(bot:ChatConversation,ref:Reference,text:string){
    if(this.host.scopes.enabled())throw new ChatError('roppo_managed_memory','Use managed memory for this workspace.',403)
    const message=this.host.store.get<{text:string;replyTo?:string}>(ref.roomId?'chat-roppo-message':'chat-message',ref.id)
    const start=message?.text.indexOf(text)??-1
    const chosen:Reference={...ref,span:[start,start+text.length]}
    if(start<0||message?.replyTo||!this.read(bot,chosen))
      throw new ChatError('roppo_fact_unavailable','Choose a non-private fact verbatim from this user message.',400)
    this.observe(bot,chosen,message!.text)
    return {remembered:true}
  }

  context(bot:ChatConversation,inRoom:boolean,exclude?:string){
    if(bot.roppoDelivery||bot.archived||bot.deletedAt!==undefined||this.host.memory.cleanup.blocked('chat-conversation',bot.id,bot))return []
    const index=inRoom?this.load(bot):this.host.store.get<Index>('chat-roppo-memory',bot.id)
    if(!index)return []
    let managed:Fact[]|undefined
    // In managed workspaces the memory service is authoritative, including
    // disabled, revoked and expired facts. Never rebuild those from a transcript.
    if(inRoom&&this.host.scopes.enabled()){
      const row=this.host.store.db.prepare("SELECT id FROM records WHERE kind='chat-message' AND json_extract(body,'$.conversationId')=? "+
        "AND id LIKE 'user:%' ORDER BY json_extract(body,'$.sequence') DESC LIMIT 1").get(bot.id)
      const trigger=row&&this.host.store.triggers.get(String(row.id).slice(5))
      if(trigger){
        try{
          const scope=this.host.scopes.context(trigger,bot.discussion)
          if(scope){
            if(!this.host.scopes.scope(scope.route.scopeId).memoryEnabled)return []
            managed=this.host.memory.query(scope,{limit:20}).items.flatMap(f=>
              f.entryId===scope.route.entryId&&f.owner===scope.actor&&!privateOnly.test(f.content)&&f.content.length<=400
                ?[{text:f.content,at:f.createdAt}]:[])
          }
        }catch{return []}
      }
    }
    const facts=index.items.flatMap(ref=>{
      if(ref.id===exclude||!ref.roomId&&(!inRoom||managed))return []
      const item=this.read(bot,ref)
      return item?[item]:[]
    })
    return [...managed??[],...facts].sort((a,b)=>a.at-b.at).slice(-12)
  }
}
