import {it,expect} from 'vitest'
import {contextProjection, recall} from '../src/backends/context.ts'

const lines = Array.from({length:140},(_,i)=>'🍊 '+i+' approved').join('\n')
function sample(text=lines, offset=0, size=Array.from(text).length, job='job', json=false) {
  return JSON.stringify({id:job,state:'completed',result:{...(json && {format:'json'}),text,
    offset,characters:size,nextOffset:null}})
}
function history(raw:string[],kind='chat'){
  const messages:any[]=[], effects:Record<string,any>={}, responseStarts:number[]=[]
  raw.forEach((text,i)=>{
    const id='c'+i, value=JSON.parse(text)
    const call={id,name:'job_control',arguments:JSON.stringify({id:value.id,
      action:value.result.format ? 'read':'report',offset:value.result.offset})}
    effects[id]={call,state:'completed',result:{success:true,contentItems:[{type:'inputText',text}]}}
    responseStarts.push(messages.length)
    if(kind==='responses')messages.push({type:'function_call',call_id:id,name:call.name,arguments:call.arguments},
      {type:'function_call_output',call_id:id,output:[{type:'input_text',text}]})
    else if(kind==='anthropic')messages.push({role:'assistant',content:[{type:'tool_use',id,name:call.name}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:id,content:[{type:'text',text}]}]})
    else messages.push({role:'assistant',content:''},{role:'tool',...(kind==='gemini'?{callId:id}:{tool_call_id:id}),content:text})
  })
  return {messages,effects,turns:[{id:'turn',wireStart:0,responseStarts}]}
}
const project=(h:ReturnType<typeof history>)=>contextProjection(h,500000,'','auto').messages
const decode=(p:any)=>p.text.split(p.separator).flatMap((v:string,i:number)=>
  Array(p.repeatedLines1Based.find((x:any)=>x.line===i+1)?.copies ?? 1).fill(v)).join(p.separator)

it.each(['chat','responses','anthropic','gemini'])('only references an identical visible later page on %s',kind=>{
  const raw=sample(), h=history([raw,raw,raw],kind), original=structuredClone(h)
  const wire=project(h)
  const get=(m:any)=>m.output?.[0].text ?? m.content?.[0]?.content?.[0].text ?? m.content
  for(const [idx,id] of [[1,'c0'],[3,'c1']] as const) {
    const ref=JSON.parse(get(wire[idx]))
    expect(ref).toMatchObject({historical:{callId:id,bytes:Buffer.byteLength(raw),recall:'backend_recall'},sameResultAs:'c2'})
    const page=JSON.parse(recall(h,{callId:id,limit:10000}).contentItems[0]!.text!)
    expect(JSON.parse(page.text)).toEqual(h.effects[id].result)
  }
  expect(get(wire[5])).toBe(raw)
  expect(h).toEqual(original)
  expect(project(h)).toEqual(wire)
  for(const mode of ['full',undefined] as const)expect(contextProjection(h,500000,'',mode).messages).toEqual(h.messages)
})

it('overlap uses Unicode code points and never hides an alternate version or crosses job boundaries',()=>{
  const chars=Array.from(lines), end=chars.length
  for(const [left,right] of [[0,610],[450,0],[0,420]] as const){
    const a=chars.slice(left,left+1300),b=chars.slice(right,right+1150)
    const x=sample(a.join(''),left,end), y=sample(b.join(''),right,end)
    const h=history([x,y])
    const p=JSON.parse(project(h)[1].content).result.encodedText
    const {offset,codePoints}=p.sameTextAs
    expect(p.before+b.slice(offset,offset+codePoints).join('')+p.after).toBe(a.join(''))
    b[Math.max(left-right,0)+5]='!'
    for(const bad of [sample(b.join(''),right,end),sample(a.join(''),left,end,'else'),sample(a.join(''),left,end+1)]){
      const changed=history([x,bad])
      expect(project(changed)).toEqual(changed.messages)
    }
  }
})

it('reconstructs repeated report lines, nested JSON fragments and exact separators',()=>{
  for(const json of [false,true])for(const sep of ['\n','\r\n']){
    const full='🍊'.repeat(3)+sep+('complete '+sep).repeat(56)+sep+'blocked'+sep+('complete '+sep).repeat(52)+sep
    const source=json?JSON.stringify(full).slice(4,-3):full
    const h=history([sample(source,0,source.length,'job',json),sample('next')])
    const output=JSON.parse(project(h)[1].content)
    expect(decode(output.result.encodedText)).toBe(source)
    expect(output.result.encodedText.text).toContain('blocked')
    expect(output.result.historical.callId).toBe('c0')
    expect(Buffer.byteLength(JSON.stringify(output))+192).toBeLessThanOrEqual(Buffer.byteLength(h.messages[1].content))
  }
})

it('does not compact fresh parallel results, clipped or missing originals, cache-sensitive boundaries or unrelated operations',()=>{
  const raw=sample()
  for(const change of [
    (h:any)=>h.turns[0].responseStarts=[0],
    (h:any)=>h.turns[0].responseStarts=[0,0],
    (h:any)=>h.turns[0].responseStarts=undefined,
    (h:any)=>h.turns[0].responseStarts=[0,22],
    (h:any)=>h.effects.c0.prefixCached=true,
    (h:any)=>h.effects.c1.prefixCached=true,
    (h:any)=>h.effects.c0.call.name='workspace_shell',
    (h:any)=>h.effects.c0.call.name='backend_recall',
    (h:any)=>h.effects.c0.call.arguments='bad',
    (h:any)=>h.effects.c0.call.id='other',
    (h:any)=>h.effects.c0.result.success=false,
    (h:any)=>h.effects.c0.result.contentItems.push({type:'inputImage'}),
    (h:any)=>h.messages[3].content='clipped',
    (h:any)=>h.messages[1].content='clipped',
    (h:any)=>delete h.effects.c1,
    (h:any)=>h.turns=[{wireStart:0,responseStarts:[0]},{wireStart:2,responseStarts:[2]}],
  ]) {
    const h=history([raw,raw]);change(h)
    expect(project(h)).toEqual(h.messages)
  }
  const tiny=history([sample('small'),sample('small')])
  expect(project(tiny)).toEqual(tiny.messages)
  const h=history([raw,raw])
  expect(JSON.stringify(contextProjection(h,2048,'','auto'))).not.toContain('sameResultAs')
})
