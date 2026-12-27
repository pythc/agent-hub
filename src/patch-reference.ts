import { parseHunks, type PatchHunk } from './worker-patch.ts'

export type ReferenceLine = { side:'old'|'next'; number:number; end?:number }
export type ReferencePosition = { hunk:number; line?:ReferenceLine }
export type RecordedLink = { patchId:string; net:boolean; position?:ReferencePosition }
export type ReferenceUpdate =
  | { state:'current' }
  | { state:'unavailable'; reason:'missing'|'large'|'range' }
  | {
      state:'updated'
      latest:RecordedLink
      renamedTo?:string
      outcome:'same'|'edited'|'old'|'removed'|'separated'|'outside'|'rewritten'|'gap'|'version'|'deleted'|'reverted'|'lineReverted'|'replaced'|'binary'
    }

// A coordinate is carried only by the file's recorded edits. Never search the
// current workspace for similar lines or transfer an ordinal to an unrelated hunk.
type Point = { number:number; text:string }
type Row = { old?:Point; next?:Point; rewritten?:boolean }
type Block = { start:number; end:number; shift:number; rows:Row[] }
type Mapping = { outcome:'same'|'edited'; position:ReferencePosition }
  | { outcome:'old'|'removed'|'separated'|'rewritten'|'outside'|'gap'|'version'|'lineReverted'; position?:undefined }

// Use the same eligibility check for selecting lines in either layout,
// opening a saved quote and tracing that quote through later versions.
export function validPatchCoordinates(text:string,hunks:PatchHunk[]){
  if(hunks.length!==(text.match(/^@@ /gm)?.length??0))return false
  let previous=0, shift=0, oldEnd=false, newEnd=false
  for(const h of hunks){
    // Empty sides in Unified Diff point to the preceding line.
    const start=h.oldStart-(h.oldCount?1:0), target=h.newStart-(h.newCount?1:0)
    if(start<previous||target!==start+shift||!Number.isSafeInteger(start)||!Number.isSafeInteger(target))return false
    let old=0, next=0
    for(let i=0;i<h.lines.length;i++){
      const raw=h.lines[i]!, end=h.lines[i+1]==='\\ No newline at end of file'
      if((oldEnd&&raw[0]!=='+')||(newEnd&&raw[0]!=='-'))return false
      if(raw[0]===' '){old++;next++}
      else if(raw[0]==='-')old++
      else if(raw[0]==='+')next++
      else return false
      if(end){
        if(raw[0]!=='+')oldEnd=true
        if(raw[0]!=='-')newEnd=true
        i++
      }
    }
    if(old!==h.oldCount||next!==h.newCount||start+old>9_999_999_999||target+next>9_999_999_999)return false
    previous=start+old
    shift=target+next-previous
  }
  return true
}

function blocks(text:string):Block[]|undefined {
  const hunks=parseHunks(text)
  if(!validPatchCoordinates(text,hunks))return
  const result:Block[]=[]
  for(const h of hunks){
    const start=h.oldStart-(h.oldCount?1:0), target=h.newStart-(h.newCount?1:0)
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
    result.push({start,end:old,shift:next-old,rows})
  }
  return result
}

const blobs=(text:string)=>/^index ([\da-f]{7,64})\.\.([\da-f]{7,64})(?: |$)/m.exec(text)

function referenceRows(text:string,hunk:number,line:ReferenceLine){
  const last=line.end??line.number
  if(line.end!=null&&line.end<=line.number)return
  const rows=blocks(text)?.[hunk]?.rows.filter(row=>{
    const point=row[line.side]
    return point&&point.number>=line.number&&point.number<=last
  })
  return rows?.length===last-line.number+1?rows:undefined
}

export function containsReferenceRange(text:string,position:ReferencePosition){
  const line=position.line, hunks=parseHunks(text), h=hunks[position.hunk]
  if(!h||!line?.end||line.end<=line.number)return false
  const start=line.side==='old'?h.oldStart:h.newStart
  const count=line.side==='old'?h.oldCount:h.newCount
  return !!count&&line.number>=start&&line.end<start+count&&validPatchCoordinates(text,hunks)
}

// A net patch can have different hunk boundaries from its last underlying
// edit. Start and finish in the two exact views, crossing only raw revisions.
export function mapReferenceLine(
  source:string, rawSource:string, revisions:readonly string[], display:string, position?:ReferencePosition,
):Mapping{
  if(!position?.line)return {outcome:'version'}
  const {line,hunk}=position
  const origin=referenceRows(source,hunk,line)
  if(!origin)return {outcome:'gap'}
  if(origin.some(row=>!row.next||(line.side==='old'&&row.old?.text!==row.next.text)))return {outcome:'old'}
  let first=origin[0]!.next!.number, prior=blobs(rawSource)?.[2], edited=false
  if(origin.some((row,i)=>row.next!.number!==first+i))return {outcome:'separated'}
  const contents=origin.map(row=>row.next!.text)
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
    // Each surviving line must move by the same offset. Checking only the
    // two ends would silently include unrelated insertions in the middle.
    const last=first+contents.length-1
    let cursor=first, offset=0, delta:number|undefined
    const contiguous=(shift:number)=>(delta??=shift)===shift
    for(const part of parts){
      if(last<=part.start)break
      if(first>part.end){offset=part.shift;continue}
      // Outside the hunks, require matching Git blob IDs before extrapolating.
      if(cursor<=part.start){
        if(!linked)return {outcome:'gap'}
        if(!contiguous(offset))return {outcome:'separated'}
        cursor=part.start+1
      }
      for(const row of part.rows){
        if(!row.old||row.old.number<first||row.old.number>last)continue
        const i=row.old.number-first
        if(cursor++!==row.old.number||row.old.text!==contents[i])return {outcome:'gap'}
        if(!row.next)return {outcome:row.rewritten?'rewritten':'removed'}
        if(!contiguous(row.next.number-row.old.number))return {outcome:'separated'}
        if(row.next.text!==row.old.text)edited=true
        contents[i]=row.next.text
      }
      offset=part.shift
    }
    if(cursor<=last){
      if(!linked)return {outcome:'gap'}
      if(!contiguous(offset))return {outcome:'separated'}
    }
    first+=delta!
  }
  // A single change can be undone while other edits to the file remain.
  if(edited&&origin.some((row,i)=>row.old&&row.old.text!==row.next!.text&&contents[i]===row.old.text))
    return {outcome:'lineReverted'}
  const destination=blocks(display)
  if(!destination)return {outcome:'gap'}
  const index=destination.findIndex(part=>{
    let matched=0
    for(const {next} of part.rows){
      if(next&&next.number===first+matched&&next.text===contents[matched])matched++
    }
    return matched===contents.length
  })
  if(index<0)return {outcome:'outside'}
  const target:ReferenceLine={side:'next',number:first}
  if(contents.length>1)target.end=first+contents.length-1
  return {outcome:edited?'edited':'same',position:{hunk:index,line:target}}
}
