import { protocolBytes } from '../context-budget.ts'

export const directResponsesHistoryBytes = 192 * 1024

interface Turn {
  id: string
  wireStart: number
  responseStarts?: number[]
}

/** Keep complete Responses batches together, including encrypted reasoning and
 * paired function results. Canonical history stays available through backend_recall. */
export function responsesWorkingWindow(messages: any[], turn: Turn, budget: number) {
  const starts = turn.responseStarts ?? []
  if(starts.length<5 || protocolBytes(messages.slice(turn.wireStart))<=budget)return
  const controls=messages.slice(turn.wireStart).flatMap((entry,index)=>
    entry.role==='user' ? [{entry,index:index+turn.wireStart}] : [])
  let best: any[] | undefined
  // Advance in blocks of four where possible. Retain the two newest responses
  // even if an unusually large result takes the working view over budget.
  const boundaries=starts.slice(3,-2).filter((_,index)=>index%4===0)
  const latest=starts.at(-2)!
  if(boundaries.at(-1)!==latest)boundaries.push(latest)
  for(const start of boundaries){
    const archive=messages.slice(turn.wireStart,start)
    const calls=archive.filter(message=>message.type==='function_call')
    const handoffs=calls.filter(({name})=>name==='direct_delegate' || name==='assistant_message').slice(-6)
    const receipts=[...new Set([...handoffs,...calls.slice(-6)])].map(({name,call_id})=>({tool:name,callId:call_id}))
    const reference={
      role:'developer',
      content:'Earlier steps in this assignment are retained. Read saved handoffs with backend_recall before assigning a child again. Page the original turn to recover other missing details. ' +
        JSON.stringify({turnId:turn.id,recentReceipts:receipts}),
    }
    best=[...controls.filter(({index})=>index<start).map(({entry})=>entry),reference,...messages.slice(start)]
    if(protocolBytes(best)<=budget)break
  }
  return best
}
