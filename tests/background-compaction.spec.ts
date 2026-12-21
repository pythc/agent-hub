import { expect, it, vi } from 'vitest'
import { BackgroundCompactions, calculateCeiling, measure, precomputeThreshold, type SendSummary, type SummaryHistory } from '../src/backends/background-compaction.ts'
import { NUDGE, recentText, truncateToolOutput } from '../src/backends/opencode-summary.ts'

const summary = '## Objective\n- Find the original'
const signal = new AbortController().signal
function setup(send:SendSummary = async()=>summary) {
  const pool = new BackgroundCompactions()
  const history:SummaryHistory = {id:'thread',messages:[{role:'user',content:'Q'}]}
  const session = {history,binding:'v1',window:12000,send:vi.fn(send)}
  function response(input:number,receipt:number) {
    const start=history.messages.length
    history.messages.push({type:'function_call',name:'read',arguments:'{}'})
    measure(history,'v1',start,Date.now(),input,30)
    history.messages.push({type:'function_call_output',output:'a'.repeat(receipt)})
  }
  response(5900,11500)
  return {pool,session,history,response,step:()=>pool.beforeStep(session,signal,vi.fn())}
}

it('uses OpenCode defaults, including the small-window boundary and lead cap',()=>{
  expect([0,12000,31999,32000,128000].map(calculateCeiling)).toEqual([Infinity,10200,27200,16000,108800])
  expect(precomputeThreshold(10200,5900)).toBe(8050)
  expect(precomputeThreshold(220000,20000)).toBe(160000)
})

it('deduplicates a prefix, updates live job state at adoption and keeps raw evidence',async()=>{
  const {pool,session,history,response,step}=setup()
  await step()
  await step()
  expect(session.send).toHaveBeenCalledTimes(1)
  await pool.waitForIdle()
  response(7900,16000)
  const wait=vi.fn()
  const result=await pool.beforeStep({...session,jobs:()=>'<subagents> note\n\n<subagents>\n- live\n</subagents>'},signal,wait)
  expect(wait).toHaveBeenCalledOnce()
  expect(result?.pending).toBe(false)
  expect(result?.checkpoint.text).toContain('- live')
  expect(result?.checkpoint.text.match(/\[truncated\]/g)).toHaveLength(2)
  expect(history.messages.at(-1).output.length).toBe(16000)
  expect(await step()).toBeUndefined()
})

it('preserves the next user input as a separate message across a turn boundary',async()=>{
  const {pool,session,history}=setup()
  pool.precompute(session)
  const through=history.messages.length
  history.messages.push({role:'user',content:'NEW TASK'.repeat(800)})
  const result=await pool.beforeStep({...session,through},signal,vi.fn())
  expect(result?.checkpoint.through).toBe(through)
  expect(result?.checkpoint.text).not.toContain('NEW TASK')
})

it.each(['unknown','early','expired'])('skips %s precomputation',async reason=>{
  const {session,history,step}=setup()
  if(reason==='unknown')session.window=0
  if(reason==='early')history.messages.pop()
  if(reason==='expired')history.measurement!.created-=271000
  await step()
  expect(session.send).not.toHaveBeenCalled()
})

it.each(['changed','binding','tail','discard'])('discards an unsafe candidate (%s)',async reason=>{
  const {session,history,pool,response,step}=setup()
  await step()
  response(7900,16000)
  if(reason==='changed')history.messages[0].content='replacement'
  if(reason==='binding')session.binding='new'
  if(reason==='tail')history.messages.push({role:'user',content:'z'.repeat(17000)})
  if(reason==='discard')pool.discard(history.id)
  expect(await step()).toBeUndefined()
  expect(session.send.mock.calls[0]![1].aborted).toBe(true)
})

it('nudges once and stops after two failed prefixes',async()=>{
  const {session,pool,response,step}=setup(async()=> 'invalid')
  await step()
  await pool.waitForIdle()
  expect(session.send.mock.calls[1]![0]).toEqual([session.send.mock.calls[0]![0][0],NUDGE])
  for(let i=0;i<3;i++){
    response(8400,10)
    await step()
    await pool.waitForIdle()
  }
  expect(session.send).toHaveBeenCalledTimes(4)
  response(10500,10)
  expect(await step()).toBeUndefined()
})

it.each(['interrupt','close','edit'])('rechecks the prefix after waiting (%s)',async reason=>{
  let resolve!:(s:string)=>void,reject!:(reason:unknown)=>void
  const promise=new Promise<string>((yes,no)=>{resolve=yes;reject=no})
  const {pool,response,step,session,history}=setup(async(_,s)=>{
    s.addEventListener('abort',()=>reject(s.reason),{once:true})
    return promise
  })
  await step()
  response(7900,16000)
  const c=new AbortController()
  const pending=pool.beforeStep(session,c.signal,vi.fn())
  if(reason==='interrupt'){
    c.abort()
    await expect(pending).rejects.toMatchObject({name:'AbortError'})
  }else{
    if(reason==='close')await pool.close()
    else {history.messages[0].content='changed';resolve(summary)}
    expect(await pending).toBeUndefined()
  }
  await pool.close()
})

it('counts Unicode code points and excludes private reasoning from serialized recent context',()=>{
  expect(truncateToolOutput('😀'.repeat(1251))).toEqual('😀'.repeat(1250)+'\n[truncated]')
  expect(recentText([{type:'reasoning'},{role:'assistant',content:[{type:'thinking'},{type:'text',text:'answer'}]},
    {role:'user',content:[{type:'tool_result',is_error:true,content:'missing'}]}])).toBe('[Assistant]: answer\n\n[Tool error]: missing')
})
