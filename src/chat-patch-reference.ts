import { join, normalize, sep } from 'node:path'
import { z } from 'zod'
import type { ChatMessage } from './chat.ts'
import { ChatError } from './chat-errors.ts'
import { legacyRenameQuery, subsequentEdits, turnPatch } from './chat-patches.ts'
import { containsReferenceRange, mapReferenceLine, type RecordedLink, type ReferenceUpdate } from './patch-reference.ts'
import type { Runtime } from './runtime.ts'
import { netRecordedPatches, patchNetBytes, patchNetLimit } from './worker-patch-net.ts'
import { splitWorkerPatch } from './worker-patch.ts'

const coordinate=z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).optional()
export const referenceQuery=z.object({
  kind:z.enum(['edit','net']),
  hunk:z.string().regex(/^(0|[1-9]\d{0,5})$/).transform(Number).optional(),
  side:z.enum(['old','next']).optional(),
  line:coordinate,
  end:coordinate,
}).strict().refine(q=>q.side==null?q.line==null&&q.end==null
  :q.line!=null&&q.hunk!=null&&(q.end==null||q.end>q.line))

const missing={state:'unavailable',reason:'missing'} as const
const large={state:'unavailable',reason:'large'} as const

// An approved edit may have an absolute workspace prefix on its receipt.
// Recover that prefix from the recorded header without reading the workspace.
function fileRoot(path:string,relative:string){
  if(relative===path)return ''
  const name=normalize(relative)
  return path.endsWith(sep+name)?path.slice(0,-name.length):undefined
}

// File paths supplied by the user never participate in this lookup. Every
// successor is authorized like an ordinary patch and matched to its receipt.
export function patchReferenceStatus(host:Runtime,conversation:string,owner:string,id:string,
  input:z.infer<typeof referenceQuery>):ReferenceUpdate {
  const read=(key:string)=>host.chat.workerPatch(conversation,owner,key)
  const anchor=read(id)
  const message=host.store.get<ChatMessage>('chat-message',anchor.messageId)
  const index=message?.fileChanges?.findIndex(file=>file.id===id)??-1
  if(!message?.runId||!Number.isSafeInteger(message.sequence)||!anchor.ticketId||
    !anchor.path||message.fileChanges?.[index]?.path!==anchor.path)return missing
  const scope=message.ticketId??message.speaker?.id??'direct'
  const cutoff={sequence:message.sequence,message:message.id,index}
  const possibleRename=legacyRenameQuery(host)
  const net=input.kind==='net'
  const position=input.hunk==null?undefined:{hunk:input.hunk,
    line:input.side&&input.line?{side:input.side,number:input.line,end:input.end}:undefined}
  let path=anchor.path, sameRun=true, renamed=false
  let latest:RecordedLink|undefined
  const texts:string[]=[]
  let inspected=0, bytes=0, lines=0
  function withinBudget(text:string){
    if((bytes+=Buffer.byteLength(text))>patchNetBytes)return false
    for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))if(++lines>80_000)return false
    return true
  }
  if(!withinBudget(anchor.text))return large
  const source=splitWorkerPatch(anchor.text)
  if(source.length!==1||fileRoot(anchor.path,source[0]!.file.path)==null)return missing
  const deleted=source[0]!.file.change==='removed'
  let binary=source[0]!.file.binary
  const original=net?turnPatch(host,conversation,id,read,true):{state:'changed' as const,text:anchor.text}
  if(original.state!=='changed')return original.state==='unavailable'&&original.reason==='large'?large:missing
  if(position?.line?.end!=null&&!containsReferenceRange(original.text,position))
    return {state:'unavailable',reason:'range'}
  for(const {version,blocked} of subsequentEdits(host,conversation,cutoff)){
    if(++inspected>8192)return large
    if(version.scope!==scope)continue
    const ticket=anchor.ticketId==='direct:'+message.runId?'direct:'+version.runId:anchor.ticketId
    if(version.path&&version.path!==path){
      if(version.change==='renamed'||(!version.change&&version.previousPath)){
        if(!version.previousPath)return missing
        if(version.previousPath!==path)continue
      }else if(blocked||!version.id||version.change||version.hunkCount!=null||
        !possibleRename.get(version.id,conversation,version.messageId,ticket))continue
    }
    if(blocked||!version.id)return missing
    if(texts.length>=patchNetLimit||(version.bytes??0)+bytes>patchNetBytes)return large
    let patch:ReturnType<typeof read>
    try{patch=read(version.id)}catch(error){
      if(error instanceof ChatError&&error.status===404)return missing
      throw error
    }
    if(patch.messageId!==version.messageId||patch.ticketId!==ticket||patch.path!==version.path)return missing
    if(!withinBudget(patch.text))return large
    const files=splitWorkerPatch(patch.text),file=files[0]?.file
    if(files.length!==1||!file)return missing
    const root=fileRoot(patch.path,file.path)
    if(root==null)return missing
    if(file.change==='renamed'){
      if(!file.previousPath)return missing
      const previous=root?join(root,file.previousPath):file.previousPath
      if(previous!==path){
        if(patch.path!==path)continue
        return {state:'updated',outcome:'replaced',latest:{patchId:version.id,net:false}}
      }
      path=patch.path
      renamed=true
    }else if(patch.path!==path)continue

    latest={patchId:version.id,net:false}
    const renamedTo=renamed?path:undefined
    // A new object at the old path does not resurrect the cited file.
    if(deleted)return {state:'updated',latest,renamedTo,outcome:'replaced'}
    if(file.change==='removed')return {state:'updated',latest,renamedTo,outcome:'deleted'}
    if(file.change==='added'||file.change==='copied')return {state:'updated',latest,renamedTo,outcome:'replaced'}
    if(file.binary)binary=true
    if(version.runId!==message.runId)sameRun=false
    texts.push(patch.text)
  }
  if(!latest)return {state:'current'}
  const updated={state:'updated',latest,renamedTo:renamed?path:undefined} as const
  if(binary)return {...updated,outcome:'binary'}
  const aggregate=net&&sameRun&&!renamed?turnPatch(host,conversation,latest.patchId,read,true):undefined
  const combined=aggregate??(!renamed&&netRecordedPatches([original.text,...texts]))
  if(combined&&combined.state==='unchanged')return {...updated,outcome:'reverted'}
  if(combined&&combined.state==='unavailable'){
    if(combined.reason==='large')return large
    if(combined.reason==='missing')return missing
    if(combined.reason==='lineage')return {...updated,outcome:'gap'}
  }

  const raw=texts.at(-1)!
  const useNet=aggregate?.state==='changed'
  const map=(text:string)=>mapReferenceLine(original.text,anchor.text,texts,text,position)
  const result=map(useNet?aggregate.text:raw)
  if(result.outcome==='lineReverted')return {...updated,outcome:result.outcome}
  // A later edit outside the cited hunk may leave the line visible only in
  // the other view. Check its actual rows before offering the exact jump.
  if(result.outcome==='outside'&&sameRun&&!renamed){
    const other=useNet?{state:'changed' as const,text:raw}:aggregate??turnPatch(host,conversation,latest.patchId,read,true)
    if(other.state==='changed'){
      const mapped=map(other.text)
      if(mapped.position)return {...updated,outcome:mapped.outcome,latest:{...latest,net:!useNet,position:mapped.position}}
    }
  }
  return {...updated,outcome:result.outcome,latest:{...latest,net:useNet,position:result.position}}
}
