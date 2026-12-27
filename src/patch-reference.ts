import { parseHunks } from './worker-patch.ts'

export type ReferenceLine = { side:'old'|'next'; number:number }
export type ReferencePosition = { hunk:number; line?:ReferenceLine }
export type RecordedLink = { patchId:string; net:boolean; position?:ReferencePosition }
export type ReferenceUpdate =
  | { state:'current' }
  | { state:'unavailable'; reason:'missing'|'large' }
  | {
      state:'updated'
      latest:RecordedLink
      renamedTo?:string
      outcome:'same'|'edited'|'old'|'removed'|'outside'|'rewritten'|'gap'|'version'|'deleted'|'reverted'|'lineReverted'|'replaced'|'binary'
    }

// A coordinate is carried only by the file's recorded edits. Never search the
// current workspace for similar lines or transfer an ordinal to an unrelated hunk.
type Point = { number:number; text:string }
type Row = { old?:Point; next?:Point; rewritten?:boolean }
type Block = { start:number; end:number; shift:number; rows:Row[] }
type Mapping = { outcome:'same'|'edited'; position:ReferencePosition }
  | { outcome:'old'|'removed'|'rewritten'|'outside'|'gap'|'version'|'lineReverted'; position?:undefined }

function blocks(text:string):Block[]|undefined {
  const hunks=parseHunks(text)
  if(hunks.length!==(text.match(/^@@ /gm)?.length??0))return
  const result:Block[]=[]
  let previous=0, shift=0
  for(const h of hunks){
    // Empty sides in Unified Diff point to the preceding line.
    const start=h.oldStart-(h.oldCount?1:0), target=h.newStart-(h.newCount?1:0)
    if(start<previous||target!==start+shift||!Number.isSafeInteger(start)||!Number.isSafeInteger(target))return
    let old=start, next=target
    const rows:Row[]=[]
    let deleted:Point[]=[], added:Point[]=[]
    function flush(){
      if(!deleted.length&&!added.length)return
      // Only a single removed line paired with a single added line is
      // unambiguous. Equal-sized, multi-line replacements can reorder content.
      if(deleted.length===1&&added.length===1)rows.push({old:deleted[0],next:added[0]})
      else{
        for(const old of deleted)rows.push({old,rewritten:added.length>0})
        for(const next of added)rows.push({next})
      }
      deleted=[];added=[]
    }
    for(let i=0;i<h.lines.length;i++){
      const raw=h.lines[i]!, end=h.lines[i+1]==='\\ No newline at end of file'
      const value=raw.slice(1)+(end?'':'\n')
      if(end)i++
      switch(raw[0]){
        case ' ':flush();rows.push({old:{number:++old,text:value},next:{number:++next,text:value}});break
        case '-':deleted.push({number:++old,text:value});break
        case '+':added.push({number:++next,text:value});break
        default:return
      }
    }
    flush()
    if(old-start!==h.oldCount||next-target!==h.newCount)return
    result.push({start,end:old,shift:next-old,rows})
    previous=old;shift=next-old
  }
  return result
}

const blobs=(text:string)=>/^index ([\da-f]{7,64})\.\.([\da-f]{7,64})(?: |$)/m.exec(text)

// A net patch can have different hunk boundaries from its last underlying
// edit. Start and finish in the two exact views, crossing only raw revisions.
export function mapReferenceLine(
  source:string, rawSource:string, revisions:readonly string[], display:string, position?:ReferencePosition,
):Mapping{
  if(!position?.line)return {outcome:'version'}
  const {line,hunk}=position
  const origin=blocks(source)?.[hunk]?.rows.find(row=>row[line.side]?.number===line.number)
  const point=origin?.[line.side]
  if(!point)return {outcome:'gap'}
  if(line.side==='old'&&origin?.old?.text!==origin?.next?.text)return {outcome:'old'}
  if(!origin?.next)return {outcome:'old'}
  let current:Point=origin.next, prior=blobs(rawSource)?.[2], edited=false
  for(const patch of revisions){
    const ids=blobs(patch)
    const linked=!!(prior&&ids)
    if(prior&&ids&&!(prior.startsWith(ids[1]!)||ids[1]!.startsWith(prior)))return {outcome:'gap'}
    const parts=blocks(patch)
    if(!parts)return {outcome:'gap'}
    if(!parts.length){
      if(!/^similarity index 100%$/m.test(patch)||!/^rename from /m.test(patch))return {outcome:'gap'}
      prior=ids?.[2]??prior
      continue
    }
    prior=ids?.[2]
    let offset=0, mapped:Point|undefined
    for(const part of parts){
      if(current.number<=part.start)break
      if(current.number>part.end){offset=part.shift;continue}
      const row=part.rows.find(row=>row.old?.number===current.number)
      if(!row?.old||row.old.text!==current.text)return {outcome:'gap'}
      if(!row.next)return {outcome:row.rewritten?'rewritten':'removed'}
      if(row.next.text!==current.text)edited=true
      mapped=row.next
      break
    }
    // Without matching Git blob IDs an unseen line might have moved for
    // reasons outside the recorded edits. Do not extrapolate its displacement.
    if(!mapped&&!linked)return {outcome:'gap'}
    current=mapped??{number:current.number+offset,text:current.text}
  }
  // A single change can be undone while other edits to the file remain.
  if(edited&&origin.old&&origin.old.text!==origin.next.text&&current.text===origin.old.text)
    return {outcome:'lineReverted'}
  const destination=blocks(display)
  if(!destination)return {outcome:'gap'}
  const index=destination.findIndex(part=>part.rows.some(row=>
    row.next?.number===current.number&&row.next.text===current.text))
  if(index<0)return {outcome:'outside'}
  return {outcome:edited?'edited':'same',position:{hunk:index,line:{side:'next',number:current.number}}}
}
