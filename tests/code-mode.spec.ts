import {expect,it,vi} from 'vitest'
import {runToolProgram} from '#roppo-harness'
import {withCodeMode} from '../src/code-mode.ts'
import type {ModelRequest} from '../src/model.ts'

const spec=(name:string)=>({type:'function' as const,name,description:name,inputSchema:{
  type:'object',additionalProperties:false,required:['n'],properties:{n:{type:'integer'}},
}})
const reply=(text:string)=>({success:true,contentItems:[{type:'inputText' as const,text}]})
const request=(extra:Partial<ModelRequest>={}):ModelRequest=>({
  cwd:process.cwd(),input:'fixture',instructions:'',schema:{},role:'router',managed:true,coordinationTurn:true,
  tools:[spec('router_read'),spec('write_marker'),spec('chat_opening')],
  onTool:async(_name,args)=>reply(JSON.stringify(args)),
  ...extra,
})
const execute=(source:string,extra?:Partial<ModelRequest>)=>withCodeMode(request(extra)).onTool!('code_mode',{source},'fixture')

it('collects logged batch results inside QuickJS and gives explicit returns precedence', async () => {
  const result = await execute(`
    const reads = await Promise.all([1, 2].map(n => tools.router_read({n})))
    console.log(reads[0].contentItems[0].text)
    text(JSON.parse(reads[1].contentItems[0].text))
  `)
  expect(result.success).toBe(true)
  expect(JSON.parse(result.contentItems[0]!.text!)).toEqual(['{"n":1}', {n:2}])
  expect((await execute('console.log("progress"); return null')).contentItems[0]!.text).toBe('null')
  await expect(runToolProgram('text("中文".repeat(10))', {
    names: [], outputBytes: 32, invoke: async () => null,
  })).rejects.toThrow('Return a smaller program result')
})

it('composes host tools with a 32-read window, an exclusive write, and stable call IDs',async()=>{
  const started:{name:string;id:string}[]=[],completed:string[]=[]
  let release!:()=>void,full!:()=>void
  const barrier=new Promise<void>(resolve=>{release=resolve}),atLimit=new Promise<void>(resolve=>{full=resolve})
  const run=execute(`
    const calls = Array.from({length:33}, (_, n) => tools.router_read({n}));
    calls.push(tools.roppo_write_marker({n:100}));
    calls.push(tools.roppo_router_read({n:101}));
    return (await Promise.all(calls)).map(r => JSON.parse(r.contentItems[0].text).n);
  `,{onTool:async(name,args,id)=>{
    started.push({name,id})
    if(started.length===32)full()
    if(name==='router_read'&&(args as {n:number}).n<33)await barrier
    if(name==='write_marker')expect(completed).toHaveLength(33)
    if((args as {n:number}).n===101)expect(completed.at(-1)).toBe('write_marker')
    completed.push(name)
    return reply(JSON.stringify(args))
  }})
  try{
    await Promise.race([run,atLimit])
    expect(started).toHaveLength(32)
    expect(started.every(call=>call.name==='router_read')).toBe(true)
  }finally{release()}
  expect(await run).toEqual(reply(JSON.stringify([...Array.from({length:33},(_,i)=>i),100,101])))
  expect(new Set(started.map(call=>call.id)).size).toBe(35)
})

it('limits nested calls to the granted tool set, validated arguments, and the host call budget',async()=>{
  const seen:unknown[]=[]
  const result=await execute(`
    const invalid = await tools.router_read({n:"invalid"});
    const good = await tools.router_read({n:1});
    const over = await tools.router_read({n:2});
    return [Object.keys(tools), [invalid.success, good.success, over.success],
      typeof tools.roppo_chat_opening,
      [typeof process, typeof require, typeof fetch, typeof WebSocket]];
  `,{options:{tools:['router_read','code_mode'],maxToolCalls:2},tools:[spec('router_read'),spec('chat_opening')],
    onTool:async(_name,args)=>{seen.push(args);return reply('ok')}})
  expect(result).toEqual(reply(JSON.stringify([['router_read'],[false,true,false],'undefined',['undefined','undefined','undefined','undefined']])))
  expect(seen).toEqual([{n:1}])
  for(const extra of [{options:{tools:['router_read']}},{role:'subagent' as const},{ephemeral:true}]){
    expect(withCodeMode(request(extra)).tools?.map(tool=>tool.name)).not.toContain('code_mode')
  }
})

it('interrupts an unbounded calculation and rejects unawaited tool work before effects',async()=>{
  expect(await execute('while (true) {}')).toMatchObject({success:false})
  let effects=0
  expect(await execute('tools.write_marker({n:1}); return 42',{onTool:async()=>{effects++;return reply('effect')}})).toMatchObject({success:false})
  expect(effects).toBe(0)
})

it('continues beyond one minute and aborts a pending tool at ten minutes',async()=>{
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout','performance']})
  const parent=new AbortController()
  const slowReadMs=61_000,programLimitMs=10*60_000
  let enteredFirst!:()=>void,enteredSecond!:(signal:AbortSignal)=>void
  const first=new Promise<void>(resolve=>{enteredFirst=resolve})
  const second=new Promise<AbortSignal>(resolve=>{enteredSecond=resolve})
  const run=runToolProgram('await tools.read(); return await tools.read()',{
    names:['read'],outputBytes:1024,signal:parent.signal,
    invoke:async(_name,_args,index,signal)=>{
      if(index===1){
        enteredFirst()
        return new Promise(resolve=>setTimeout(()=>resolve(1),slowReadMs))
      }
      enteredSecond(signal)
      return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}))
    },
  })
  const earlyExit=run.then(()=>{throw Error('Program finished before the deadline')})
  try{
    await Promise.race([first,earlyExit])
    await vi.advanceTimersByTimeAsync(slowReadMs)
    const childSignal=await Promise.race([second,earlyExit])
    await vi.advanceTimersByTimeAsync(programLimitMs-slowReadMs-1)
    expect(childSignal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(run).rejects.toThrow('Tool program timed out')
    expect(childSignal.aborted).toBe(true)
  }finally{
    parent.abort()
    await vi.runOnlyPendingTimersAsync()
    await run.catch(()=>{})
    vi.useRealTimers()
  }
})

it('stops queued mutations when the request is cancelled and drains admitted reads',async()=>{
  const signal=new AbortController(),names:string[]=[]
  let entered!:()=>void,finish!:()=>void
  const started=new Promise<void>(resolve=>{entered=resolve}),read=new Promise<void>(resolve=>{finish=resolve})
  const run=execute('return Promise.all([tools.router_read({n:1}),tools.write_marker({n:2})])',{
    signal:signal.signal,onTool:async(name)=>{
      names.push(name)
      entered()
      await read
      return reply('read')
    },
  })
  await started
  signal.abort(Error('Turn cancelled'))
  finish()
  await expect(run).rejects.toThrow('Turn cancelled')
  expect(names).toEqual(['router_read'])
})
