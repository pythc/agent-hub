import { expect, it } from 'vitest'
import { collapseToolHistory } from '../src/backends/history-collapse.ts'
import { collapseOlderFunctionResponses } from '../src/backends/gemini-collapse.ts'
import { deepAgentResult, contentPreview } from '../src/backends/deepagents-results.ts'
import { withDirectToolSurface } from '../src/direct-tool-surface.ts'
import { recall } from '../src/backends/context.ts'

const receipt = (text:string) => ({ success:true, contentItems:[{type:'inputText' as const,text}] })
const batch = (id:string, text:string, name='workspace_shell') => [
  {type:'function_call', name, call_id:id, arguments:'{}'},
  {type:'function_call_output', call_id:id, output:[{type:'input_text',text}]},
]
const original = 'AB🧑🏽‍🔬'.repeat(9800)+'LAST'
const tail = ['a','b','c'].flatMap(id=>batch(id,id.repeat(44000)))

it('Gemini CLI keeps recent tool batches and the user correction, while backend_recall still reads the original',()=>{
  const update={role:'user',content:'现在只读，不再编辑'}
  const messages=[...batch('old',original),update,...tail]
  const raw=JSON.stringify(messages)
  const projected=collapseToolHistory(messages)
  expect(projected.ids).toEqual(['old'])
  expect(projected.messages.slice(2)).toEqual(messages.slice(2))
  const excerpt=projected.messages[1].output[0].text
  expect(Buffer.byteLength(excerpt)).toBeLessThanOrEqual(2048)
  expect(excerpt).toContain('Tool output collapsed')
  expect(excerpt.split('\n')[0]).toMatch(/^(AB🧑🏽‍🔬)*(A|AB)?$/u)
  expect(JSON.stringify(messages)).toBe(raw)
  const again=collapseToolHistory(messages,projected.ids)
  expect(again.messages).toEqual(projected.messages)
  expect(again.changed).toBe(false)
  const value=receipt(original)
  const body=JSON.stringify(value)
  const page=recall({messages,turns:[],effects:{old:{result:value}}},{callId:'old',offset:body.length-20})
  expect(JSON.parse(page.contentItems[0]!.text!).text).toBe(body.slice(-20))
})

it('Gemini CLI uses both byte thresholds and protects complete parallel batches, including retrieval turns',()=>{
  const small=[...batch('old','X'.repeat(140000)),...['a','b','c'].flatMap(x=>batch(x,'y'))]
  expect(collapseToolHistory(small).messages).toBe(small)
  const low=[...batch('old','X'.repeat(70000)),...['a','b','c'].flatMap(x=>batch(x,'y'.repeat(68000)))]
  expect(collapseToolHistory(low).messages).toBe(low)
  const calls=['read','also'].map((id,i)=>batch(id,'Z'.repeat(30000),i?'workspace_shell':'direct_read'))
  const parallel=[calls[0]![0],calls[1]![0],calls[0]![1],calls[1]![1]]
  const data=[...batch('ancient',original),...batch('large','X'.repeat(10000),'resource_read'),...parallel,...tail]
  // The 64 KiB allowance counts the whole older batch but only exempts retrieval parts.
  expect(collapseToolHistory(data).ids).toEqual(['ancient','large','also'])
  const last=[...batch('ancient',original),...parallel,...tail.slice(2)]
  expect(collapseToolHistory(last).ids).toEqual(['ancient'])
})

it('Gemini CLI does not re-collapse an old marker and handles JSON data without switching its prototype',()=>{
  const response=JSON.parse('{"__proto__":"retained","x":"'+ 'a'.repeat(5000)+'"}')
  const history=[{role:'user',parts:[{functionResponse:{name:'foo',response}}]}]
  const once=collapseOlderFunctionResponses(history,{protectedTurns:0})
  expect(JSON.stringify(once)).toContain('"__proto__":"retained"')
  expect(collapseOlderFunctionResponses(once,{protectedTurns:0})).toBe(once)
})

it('retains the exact digits of long receipt IDs and accepts deeply nested text',()=>{
  for (const text of [
    '{"id":9007199254740993,"log":"' + original + '"}',
    '['.repeat(15000) + '"'+original+'"' + ']'.repeat(15000),
  ]) {
    const originalMessages = [...batch('old',text),...tail]
    const view = collapseToolHistory(originalMessages)
    expect(view.messages[1].output[0].text).toContain(text.slice(0,40))
    expect(JSON.stringify(originalMessages[1])).not.toContain('Tool output collapsed')
  }
})

it.each(['anthropic','openai-chat','gemini'])('adapts %s native tool receipts without changing original call IDs',kind=>{
  const sequence=['x','a','b','c'].flatMap<Record<string,unknown>>(id=>{
    const text=JSON.stringify({id,log:id==='x'?original:'b'.repeat(48000)})
    const name='log'
    if(kind==='anthropic')return [{role:'assistant',content:[{type:'tool_use',id,name}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:id,content:[{type:'text',text}]}]}]
    if(kind==='gemini')return [{role:'assistant',calls:[{id,name}]},{role:'tool',callId:id,content:text}]
    return [{role:'assistant',tool_calls:[{id,function:{name}}]},{role:'tool',tool_call_id:id,content:text}]
  })
  const r=collapseToolHistory(sequence)
  expect(r.ids).toEqual(['x'])
  expect(JSON.stringify(r.messages[1])).toContain('Tool output collapsed')
  expect(JSON.stringify(r.messages[1])).toContain('"x"')
  expect(r.messages.slice(2)).toEqual(sequence.slice(2))
})

it('Deep Agents uses Unicode character count, preserves media and exempts native file tools within the hard byte limit',async()=>{
  const calls:string[]=[]
  const retain=async()=>{calls.push('stored');return 'R'}
  const exact=receipt('🧭'.repeat(80000))
  expect(await deepAgentResult('logs',exact,400000,retain,'resource_read')).toBe(exact)
  const big=receipt('文'.repeat(80001))
  expect(await deepAgentResult('direct_read',big,400000,retain,'resource_read')).toBe(big)
  const media={type:'inputImage' as const,imageUrl:'data:image/png;base64,dGVzdA=='}
  const value={...big,contentItems:[...big.contentItems,media]}
  const shown=await deepAgentResult('logs',value,400000,retain,'resource_read')
  const preview=JSON.parse(shown.contentItems[0]!.text!)
  expect(preview).toMatchObject({resource:'R',linesClipped:true,linesOmitted:false,preview:'1  '+'文'.repeat(1000)})
  expect(shown.contentItems[1]).toEqual(media)
  expect(calls).toHaveLength(1)
  const hard=await deepAgentResult('direct_read',big,1024,retain,'resource_read')
  expect(JSON.parse(hard.contentItems[0]!.text!)).toMatchObject({status:'retained'})
  expect(calls).toHaveLength(2)
})

it('Deep Agents uses five head and tail lines, original line numbers and Python splitlines',()=>{
  const text=Array.from({length:14},(_,i)=>'line'+(i+1)).join('\r\n')+'\n'
  const result=contentPreview(text)
  expect(result).toMatchObject({linesClipped:false,linesOmitted:true})
  expect(result.preview).toBe('1  line1\n2  line2\n3  line3\n4  line4\n5  line5\n... [4 lines truncated] ...\n10  line10\n11  line11\n12  line12\n13  line13\n14  line14')
})

it('Direct keeps the original default, opt-in passes medium results and retained text is recoverable in full',async()=>{
  const saved=new Map<string,string>()
  const run=async (text:string,mode?:'off'|'deepagents')=>{
    const req=withDirectToolSurface({cwd:'.',input:'test',instructions:'',schema:{},largeToolResults:mode,
      tools:[{type:'function',name:'lookup',description:'look up',inputSchema:{type:'object'}}],
      onTool:async()=>receipt(text),retainToolResult:async(id,result)=>{saved.set(id,JSON.stringify(result));return id},
      readDirectPage:async input=>{
        const {resource,offset=0,limit=500}=input as {resource:string;offset?:number;limit?:number}
        const value=saved.get(resource.split('/').at(-1)!)!
        return receipt(JSON.stringify({text:value.slice(offset,offset+limit),offset,characters:value.length,nextOffset:offset+limit<value.length?offset+limit:null}))
      }})
    return {req,out:(await req.onTool!('lookup',{},'sample')).contentItems[0]!.text!}
  }
  const medium='r'.repeat(12000)
  expect(JSON.parse((await run(medium)).out).status).toBe('retained')
  expect((await run(medium,'deepagents')).out).toBe(medium)
  const big='first\n'+'long line\n'.repeat(9100)+'last'
  const {req,out}=await run(big,'deepagents')
  const ref=JSON.parse(out)
  expect(ref.preview).toContain('last')
  let offset=0,raw=''
  do{
    const page=JSON.parse((await req.onTool!('tool_result',{resource:ref.resource,offset,limit:2000},'p'+offset)).contentItems[0]!.text!)
    raw+=page.text
    offset=page.nextOffset
  }while(offset)
  expect(JSON.parse(raw)).toEqual(receipt(big))
})

it('distinguishes optional report cursors from the stored JSON reader', () => {
  const req = withDirectToolSurface({cwd:'.',input:'test',instructions:'',schema:{},
    tools:['direct_delegate','job_control'].map(name=>({type:'function',name,description:name,inputSchema:{type:'object'}})),
    onTool:async()=>receipt('ok')})
  expect(req.instructions).toContain('readResult if present')
  expect(req.instructions).toContain('job_control(action="read") retrieves result JSON')
})
