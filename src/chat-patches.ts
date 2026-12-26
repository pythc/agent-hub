import type { ChatMessage } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import type { Runtime } from './runtime.ts'
import type { PatchQuery, PatchVersion, PatchNet } from './worker-patch.ts'
import { netRecordedPatches, patchNetBytes, patchNetLimit } from './worker-patch-net.ts'

const receipts=`kind='chat-message' AND json_type(body,'$.fileChanges')='array'
  AND id NOT GLOB 'card-preview:*' AND id NOT GLOB 'worker:failure:*'`

export function ensurePatchIndex(host:Runtime){
  host.store.db.exec(`CREATE INDEX IF NOT EXISTS chat_patch_page ON records(
    json_extract(body,'$.conversationId'),json_extract(body,'$.sequence') DESC
  ) WHERE ${receipts}`)
}

// Message sequence is unique within a conversation. A single message may itself contain
// more than one page of file patches, so the cursor includes its immutable array index.
function* versions(host:Runtime,conversation:string,input:PatchQuery,receipt?:string){
  const [seq=Number.MAX_SAFE_INTEGER,position=0]=input.before?.split(':').map(Number)??[]
  const find=input.q?.trim().toLowerCase()
  const rows=host.store.db.prepare(`SELECT id,body FROM records WHERE ${receipts}
    AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.sequence')<=?
    AND (? IS NULL OR json_extract(body,'$.runId')=?) ${receipt?'AND id=?':''}
    ORDER BY json_extract(body,'$.sequence') DESC`)
  const complete=host.store.historyFence.current().roots.size>0
  for(const row of rows.iterate(conversation,seq,input.runId??null,input.runId??null,...(receipt?[receipt]:[]))){
    const m=JSON.parse(String(row.body)) as ChatMessage
    if(m.id!==row.id || m.conversationId!==conversation || !m.runId || !m.fileChanges)continue
    const hidden=host.memory.cleanup.blocked('chat-message',m.id,m)
    const author=m.speaker?.label??'', scope=m.ticketId??m.speaker?.id??'direct'
    for(let i=m.fileChanges.length-1;i>=0;i--){
      const file=m.fileChanges[i]!
      if(!file.id || !file.path || (m.sequence===seq&&i>=position) ||
        (input.path&&file.path!==input.path) ||
        (find&&![file.path,file.previousPath,author].some(label=>label?.toLowerCase().includes(find))))continue
      // A deleted patch is not an active version, even if the short chat excerpt survived.
      // Never pull the raw patch into list responses.
      const blocked=hidden||host.memory.cleanup.blocked('chat-worker-patch',file.id,
        complete?host.store.get('chat-worker-patch',file.id):undefined)
      const {id,path,added,removed,binary,change,previousPath,hunkCount,bytes}=file
      const version:PatchVersion={id,path,added,removed,binary,change,previousPath,hunkCount,bytes,
        messageId:m.id,scope,author,runId:m.runId,at:m.createdAt,cursor:m.sequence+':'+i}
      yield {version,blocked}
    }
  }
}

export function patchHistory(host:Runtime,conversation:string,input:PatchQuery,receipt?:string){
  const items:PatchVersion[]=[]
  let before:string|undefined
  for(const {version,blocked} of versions(host,conversation,input,receipt)){
    if(blocked || (input.patchId && version.id!==input.patchId))continue
    if(items.length===64)return {items,before}
    items.push(version)
    before=version.cursor
    if(input.patchId)break
  }
  if(input.patchId&&!items.length)throw new ChatError('patch_missing','File diff unavailable.',404)
  return {items,before:undefined}
}

type ReadPatch = (id:string)=>{ticketId:string;messageId:string;path:string;text:string}
export function turnPatch(host:Runtime,conversation:string,id:string,read:ReadPatch,through=false):PatchNet & {count?:number; latest?:string}{
  const anchor=read(id)
  const message=host.store.get<ChatMessage>('chat-message',anchor.messageId)
  if(!message?.runId)return {state:'unavailable',reason:'missing'}
  const texts:string[]=[]
  let latest:string|undefined, bytes=0
  const scope=message.ticketId??message.speaker?.id??'direct'
  let anchored=false
  for(const {version,blocked} of versions(host,conversation,{runId:message.runId})){
    // A quoted net change ends at the receipt seen by its author. Later edits
    // in the same run cannot move that boundary, even when timestamps tie.
    if(through&&!anchored&&version.id!==id)continue
    if(version.scope!==scope)continue
    if(version.path!==anchor.path){
      if(version.change==='renamed'&&version.previousPath===anchor.path)return {state:'unavailable',reason:'metadata'}
      continue
    }
    if(blocked)return {state:'unavailable',reason:'missing'}
    if(version.id===id)anchored=true
    latest??=version.id
    if(texts.length>=patchNetLimit || (version.bytes??0)+bytes>patchNetBytes)return {state:'unavailable',reason:'large'}
    try{
      const patch=version.id===id?anchor:read(version.id)
      if(patch.messageId!==version.messageId || patch.ticketId!==anchor.ticketId || patch.path!==version.path)
        return {state:'unavailable',reason:'lineage'}
      bytes+=Buffer.byteLength(patch.text)
      if(bytes>patchNetBytes)return {state:'unavailable',reason:'large'}
      texts.push(patch.text)
    }catch(error){
      if(error instanceof ChatError&&error.status===404)return {state:'unavailable',reason:'missing'}
      throw error
    }
  }
  if(!anchored)return {state:'unavailable',reason:'missing'}
  return {...netRecordedPatches(texts.reverse()),count:texts.length,latest}
}
