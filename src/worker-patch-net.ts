import { structuredPatch } from 'diff'
import { parseHunks, splitWorkerPatch, type PatchNet } from './worker-patch.ts'

export const patchNetBytes = 2 * 1024 * 1024
export const patchNetLimit = 96
const inconsistent = {state:'unavailable',reason:'lineage'} as const
const unsupported = {state:'unavailable',reason:'metadata'} as const
const large = {state:'unavailable',reason:'large'} as const
const maxLines = 80_000

// An untouched line without a value is a shared identity in the two images.
// Later patches can tell us its original text. Unknown lines are never rendered.
type Line = { text?:string }

function render(before:Line[],after:Line[],header:string[],deadline:number):PatchNet {
  const parts:string[] = []
  let old = 0, next = 0, added = 0, removed = 0
  while (old < before.length || next < after.length) {
    if (performance.now() > deadline) return large
    const start = old, target = next
    const original:string[] = [], current:string[] = []
    while (before[old]?.text !== undefined) original.push(before[old++]!.text!)
    while (after[next]?.text !== undefined) current.push(after[next++]!.text!)
    if (before[old] !== after[next]) return inconsistent
    if (start !== old || next !== target) {
      const result = structuredPatch('','',original.join(''),current.join(''),'','',
        {context:3,maxEditLength:1536,timeout:Math.max(1,deadline-performance.now())})
      if (!result) return large
      for (const h of result.hunks) {
        // jsdiff uses 1-based insertion positions. Unified diff uses the preceding line.
        const left = start + h.oldStart - (h.oldLines ? 0 : 1)
        const right = target + h.newStart - (h.newLines ? 0 : 1)
        parts.push(`@@ -${left},${h.oldLines} +${right},${h.newLines} @@`)
        for (const line of h.lines) {
          if (line[0] === '+') added++
          if (line[0] === '-') removed++
          parts.push(line)
        }
      }
    }
    old++
    next++
  }
  if (!parts.length && !header.some(line => /^(new file|deleted file) mode /.test(line))) return { state:'unchanged' }
  return {state:'changed',text:header.concat(parts).join('\n')+'\n',added,removed}
}

/** Input must be oldest first, for the same task, turn and file. Fall back on ambiguity. */
export function netRecordedPatches(texts:readonly string[]):PatchNet {
  if (!texts.length) return {state:'unavailable',reason:'missing'}
  if (texts.length>patchNetLimit || texts.reduce((n,t)=>n+Buffer.byteLength(t),0)>patchNetBytes) return large
  // Count before allocating parsed hunks. A very short line can otherwise turn
  // even a sub-2 MiB patch into hundreds of thousands of temporary line objects.
  let lines=0
  for(const text of texts){
    for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1)){
      if(++lines>maxLines)return large
    }
  }
  const deadline=performance.now()+60
  const original:Line[]=[]
  let current:Line[]=[], endKnown=false, priorBlob:string|undefined
  let path:string|undefined, existed=true, exists=true
  let firstHeader='', oldHeader='', newHeader='', createMode='', deleteMode=''
  let visited=0
  for(const [index,text] of texts.entries()){
    if(performance.now()>deadline) return large
    const files=splitWorkerPatch(text)
    const file=files[0]?.file
    if(!file || files.length!==1 || (path!==undefined && file.path!==path))return inconsistent
    path=file.path
    if(file.binary || file.change==='renamed' || file.change==='copied' || file.change==='mode')return unsupported
    const header=text.split(/^@@ /m,1)[0]!
    const blob=/^index ([\da-f]+)\.\.([\da-f]+)/m.exec(header)
    if(priorBlob && blob && !(priorBlob.startsWith(blob[1]!)||blob[1]!.startsWith(priorBlob)))return inconsistent
    priorBlob=blob?.[2]

    const creating=file.change==='added', deleting=file.change==='removed'
    if(index===0){
      existed=exists=!creating
      endKnown=creating
      firstHeader=header.split('\n',1)[0]!
      oldHeader=/^--- .*$/m.exec(header)?.[0]??''
    }
    if(creating===exists)return inconsistent
    if(creating)createMode=/^new file mode .*$/m.exec(header)?.[0]??''
    if(deleting)deleteMode=/^deleted file mode .*$/m.exec(header)?.[0]??''
    // A delete followed by recreation may have changed the file mode or identity.
    if(creating && index>0)return unsupported
    newHeader=/^\+\+\+ .*$/m.exec(header)?.[0]??''
    const hunks=parseHunks(text)
    if(hunks.length!==file.hunkCount||(!hunks.length&&!creating&&!deleting))return inconsistent
    if(hunks.length>1024 || (visited+=current.length)>600_000)return large
    const next:Line[]=[]
    let at=0
    for(const h of hunks){
      const start=h.oldStart-(h.oldCount ? 1:0), target=h.newStart-(h.newCount ? 1:0)
      const end=start+h.oldCount!
      if(!Number.isSafeInteger(end) || end>maxLines || target+h.newCount!>maxLines)return large
      if(start<at || target!==next.length+start-at || (endKnown&&end>current.length))return inconsistent
      while(current.length<end){
        const unknown:Line={}
        original.push(unknown)
        current.push(unknown)
      }
      while(at<start)next.push(current[at++]!)
      for(let i=0;i<h.lines.length;i++){
        if(i%2048===0&&performance.now()>deadline)return large
        const line=h.lines[i]!, prefix=line[0]
        if(prefix!=='-' && prefix!=='+' && prefix!==' ')return inconsistent
        const eof=h.lines[i+1]==='\\ No newline at end of file'
        const value=line.slice(1)+(eof?'':'\n')
        if(eof)i++
        if(prefix==='+'){
          next.push({text:value})
        }else{
          const cell=current[at++]
          if(!cell || (cell.text!==undefined && cell.text!==value))return inconsistent
          if(eof){
            if(at!==current.length)return inconsistent
            endKnown=true
          }
          cell.text=value
          if(prefix===' ')next.push(cell)
        }
      }
      if(at!==end || next.length!==target+h.newCount!)return inconsistent
    }
    while(at<current.length)next.push(current[at++]!)
    if(deleting && next.length)return inconsistent
    for(let i=0;i<next.length;i++)if(next[i]!.text!==undefined&&!next[i]!.text!.endsWith('\n')){
      if(i!==next.length-1)return inconsistent
      endKnown=true
    }
    if(texts.length===1)return {state:'changed',text,added:file.added??0,removed:file.removed??0}
    exists=!deleting
    current=next
  }
  if(!existed&&!exists)return {state:'unchanged'}
  const header=[firstHeader]
  if(!existed)header.push(createMode,'--- /dev/null')
  else header.push(...(!exists?[deleteMode]:[]),oldHeader)
  header.push(exists?newHeader:'+++ /dev/null')
  if(header.some(line=>!line))return unsupported
  return render(original,current,header,deadline)
}
