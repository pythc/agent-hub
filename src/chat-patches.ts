import { join, normalize, sep } from 'node:path'
import type { ChatMessage } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import type { Runtime } from './runtime.ts'
import { splitWorkerPatch, type PatchQuery, type PatchVersion, type PatchNet } from './worker-patch.ts'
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
type Cutoff={sequence:number;message:string;index:number}
function* entries(host:Runtime,conversation:string,input:PatchQuery,receipt?:string,after?:Cutoff){
  const [seq,position=0]=input.before?.split(':').map(Number)??[]
  const find=input.q?.trim().toLowerCase()
  const range=after ? "AND (json_extract(body,'$.sequence')>=? OR json_type(body,'$.sequence') IS NOT 'integer')"
    : seq==null?'':"AND json_extract(body,'$.sequence')<=?"
  const bound=after?.sequence??seq
  const rows=host.store.db.prepare(`SELECT id,body FROM records WHERE ${receipts}
    AND json_extract(body,'$.conversationId')=? ${range}
    AND (? IS NULL OR json_extract(body,'$.runId')=?) ${receipt?'AND id=?':''}
    ORDER BY json_extract(body,'$.sequence') ${after?'ASC':'DESC'}`)
  const complete=host.store.historyFence.current().roots.size>0
  for(const row of rows.iterate(conversation,...(bound==null?[]:[bound]),input.runId??null,input.runId??null,...(receipt?[receipt]:[]))){
    const m=JSON.parse(String(row.body)) as ChatMessage
    if(m.conversationId!==conversation || (!m.runId&&!after) || !m.fileChanges)continue
    const ordered=!!m.runId&&Number.isSafeInteger(m.sequence)&&(!after||m.sequence!==after.sequence||m.id===after.message)
    const hidden=!ordered||m.id!==row.id||host.memory.cleanup.blocked('chat-message',m.id,m)
    const author=m.speaker?.label??'', scope=m.ticketId??m.speaker?.id??'direct'
    for(let j=0;j<m.fileChanges.length;j++){
      const i=after?j:m.fileChanges.length-1-j
      if(after&&m.id===after.message&&i<=after.index)continue
      const file=m.fileChanges[i]??{path:'',hunks:[]}
      if((seq!=null&&m.sequence===seq&&i>=position) ||
        (input.path&&file.path!==input.path) ||
        (find&&![file.path,file.previousPath,author].some(label=>label?.toLowerCase().includes(find))))continue
      // An excerpt without an immutable ID cannot be opened, but still marks a
      // gap when composing the same file. Keep its place until the citation cutoff.
      const blocked=hidden||!file.id||!file.path||host.memory.cleanup.blocked('chat-worker-patch',file.id,
        complete?host.store.get('chat-worker-patch',file.id):undefined)
      const {id,path,added,removed,binary,change,previousPath,hunkCount,bytes}=file
      const version={id,path,added,removed,binary,change,previousPath,hunkCount,bytes,
        messageId:m.id,scope,author,runId:m.runId??'',at:m.createdAt,cursor:m.sequence+':'+i}
      yield {version,blocked,ordered}
    }
  }
}

// A citation may predate the visible pages, other turns and multiple renames.
export function subsequentEdits(host:Runtime,conversation:string,after:Cutoff){
  return entries(host,conversation,{},undefined,after)
}

export function patchHistory(host:Runtime,conversation:string,input:PatchQuery,receipt?:string){
  const items:PatchVersion[]=[]
  let before:string|undefined
  for(const {version,blocked} of entries(host,conversation,input,receipt)){
    if(blocked || !version.id || (input.patchId && version.id!==input.patchId))continue
    if(items.length===64)return {items,before}
    items.push({...version,id:version.id})
    before=version.cursor
    if(input.patchId)break
  }
  if(input.patchId&&!items.length)throw new ChatError('patch_missing','File diff unavailable.',404)
  return {items,before:undefined}
}

type ReadPatch = (id:string)=>{ticketId:string;messageId:string;path:string;text:string}

// Older receipts only stored the destination path. Match an outgoing rename
// against its original header, preserving the root of an approved shell edit.
function legacyRenameFrom(text:string,destination:string,source:string){
  if(!/^rename from /m.test(text))return false
  const file=splitWorkerPatch(text)[0]?.file
  if(!file?.previousPath)return true
  if(file.path===destination)return file.previousPath===source
  const path=normalize(file.path)
  return !destination.endsWith(sep+path)||join(destination.slice(0,-path.length),file.previousPath)===source
}

export function legacyRenameQuery(host:Runtime){
  return host.store.db.prepare(`SELECT 1 FROM records WHERE kind='chat-worker-patch'
    AND id=? AND json_extract(body,'$.conversationId')=? AND json_extract(body,'$.messageId')=?
    AND json_extract(body,'$.ticketId')=? AND instr(json_extract(body,'$.text'),char(10)||'rename from ')>0`)
}

export function turnPatch(host:Runtime,conversation:string,id:string,read:ReadPatch,through=false):PatchNet & {count?:number; latest?:string}{
  const anchor=read(id)
  const message=host.store.get<ChatMessage>('chat-message',anchor.messageId)
  const missing={state:'unavailable',reason:'missing'} as const
  const metadata={state:'unavailable',reason:'metadata'} as const
  const large={state:'unavailable',reason:'large'} as const
  if(!message?.runId||!anchor.ticketId||!anchor.path||!Number.isSafeInteger(message.sequence))return missing
  const texts:string[]=[]
  let latest:string|undefined, bytes=0, inspected=0
  const scope=message.ticketId??message.speaker?.id??'direct'
  // Legacy receipts predate change/previousPath. Only inspect possible rename
  // headers via the usual permission-checked read, not every unrelated patch.
  const possibleRename=legacyRenameQuery(host)
  let anchored=false
  for(const {version,blocked,ordered} of entries(host,conversation,{runId:message.runId})){
    // A quoted net change ends at the receipt seen by its author. Later edits
    // in the same run cannot move that boundary, even when timestamps tie.
    if(version.scope!==scope)continue
    if(through&&ordered&&!anchored&&(version.id!==id||version.messageId!==anchor.messageId))continue
    const otherPath=!!version.path&&version.path!==anchor.path
    const moved=version.change==='renamed'||(!version.change&&!!version.previousPath)
    if(otherPath){
      if(moved){
        if(version.previousPath&&version.previousPath!==anchor.path)continue
      }else if(blocked||!version.id||version.change||version.hunkCount!=null||
        !possibleRename.get(version.id,conversation,version.messageId,anchor.ticketId))continue
    }
    if(blocked||!version.id)return missing
    if(moved||(!otherPath&&version.binary))return metadata
    if(++inspected>patchNetLimit || (version.bytes??0)+bytes>patchNetBytes)return large
    try{
      const patch=version.id===id?anchor:read(version.id)
      if(patch.messageId!==version.messageId || patch.ticketId!==anchor.ticketId || patch.path!==version.path)
        return {state:'unavailable',reason:'lineage'}
      bytes+=Buffer.byteLength(patch.text)
      if(bytes>patchNetBytes)return large
      if(otherPath){
        if(legacyRenameFrom(patch.text,version.path,anchor.path))return metadata
        continue
      }
      if(version.id===id)anchored=true
      latest??=version.id
      texts.push(patch.text)
    }catch(error){
      if(error instanceof ChatError&&error.status===404)return missing
      throw error
    }
  }
  if(!anchored)return missing
  return {...netRecordedPatches(texts.reverse()),count:texts.length,latest}
}
