import { shareable } from './roppo-learning.ts'

export const isProjectText=(value:string)=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/u.test(value) &&
  shareable(value) && !/(?:请勿|勿).{0,20}(?:分享|公开|转发|外传)/u.test(value)

// The default Direct path JSON-encodes the result as an inputText block.
// Keep the entire proposal (including exceptions and evidence) in one read.
export const fitsProjectPage = (result:unknown) => Buffer.byteLength(JSON.stringify({
  success:true,contentItems:[{type:'inputText',text:JSON.stringify(result)}]
}))<=3072

export function projectPage<T>(rows:T[],offset:number,limit:number) {
  const items:T[]=[]
  for(const row of rows){
    if(items.length===limit || !fitsProjectPage({items:[],noMatch:true,choices:[...items,row],nextOffset:offset+items.length+1}))break
    items.push(row)
  }
  if(rows.length && !items.length)throw Error('Project summary exceeds the page limit')
  return {items,...(rows.length>items.length && {nextOffset:offset+items.length})}
}
