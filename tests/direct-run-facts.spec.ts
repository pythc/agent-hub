import { expect,it } from 'vitest'
import { DirectRunFacts,type RunMeter } from '../src/direct-run-facts.ts'

it('separates working, checked and designated revisions and rechecks after publication',()=>{
  let state:{revision?:string;protocol:string;submitted?:string}={revision:'r7',protocol:'p1'}
  const facts=new DirectRunFacts({delivery:()=>state})
  const ok={revision:'r7',protocol:'p1'}
  expect(facts.snapshot().delivery).toMatchObject({verified:false,submitted:null})
  facts.verified(ok)
  expect(facts.snapshot().delivery).toMatchObject({verified:true,submitted:null})
  expect(()=>facts.confirmSubmission(ok)).toThrow()
  state.submitted='r7'
  expect(facts.confirmSubmission(ok)).toEqual(ok)
  state.revision='r8'
  expect(facts.snapshot().delivery).toMatchObject({working:'r8',lastVerified:ok,verified:false,submitted:'r7'})
  expect(()=>facts.verified(ok)).toThrow()
  expect(()=>facts.confirmSubmission(ok)).toThrow()
  delete state.revision
  expect(facts.snapshot().delivery).toMatchObject({working:null,verified:false})
  state={revision:'r7',protocol:'p2'}
  expect(facts.snapshot().delivery).toMatchObject({lastVerified:ok,verified:false})
  expect(()=>facts.verified(ok)).toThrow()
  expect(facts.snapshot(false)).not.toHaveProperty('delivery')
})
it('keeps incomplete or unavailable telemetry distinct from zero cost',()=>{
  let sample:RunMeter={spent:12,heldEstimate:7,limit:25,incomplete:false}
  const f=new DirectRunFacts({meter:()=>sample})
  expect(f.meter()?.remainingEstimate).toEqual(6)
  sample={...sample,incomplete:true}
  expect(f.meter()?.remainingEstimate).toBeUndefined()
  sample={...sample,spent:NaN,incomplete:false}
  expect(f.meter()).toEqual({incomplete:true})
  const faulty=new DirectRunFacts({meter:()=>{throw Error('meter')},delivery:()=>{throw Error('read')}})
  expect(faulty.snapshot()).toMatchObject({teamTokens:{incomplete:true},delivery:{unknown:true}})
  expect(new DirectRunFacts({}).snapshot().delivery).toBeUndefined()
})

it('observes the reserve of the requesting actor without assuming future spend',()=>{
  let sample:RunMeter={spent:30,heldEstimate:15,limit:100,incomplete:false,requestReserve:27}
  const f=new DirectRunFacts({meter:id=>id==='member'?{...sample,requestReserve:12}:sample})
  expect(f.snapshot().teamTokens).toMatchObject({remainingEstimate:55,low:false,
    atCurrentReserve:{tokensPerRequest:27,estimatedRequests:2}})
  expect(f.snapshot(false,'member').teamTokens?.atCurrentReserve?.estimatedRequests).toBe(4)
  sample={...sample,heldEstimate:71}
  expect(f.meter()).toMatchObject({remainingEstimate:0,atCurrentReserve:{estimatedRequests:0}})
  sample={...sample,heldEstimate:0,incomplete:true}
  expect(f.meter()?.atCurrentReserve).toBeUndefined()
  sample={...sample,incomplete:false,limit:undefined}
  expect(f.meter()?.atCurrentReserve).toBeUndefined()
  for(const requestReserve of [0,-1,2.5,Infinity,NaN,undefined]){
    sample={...sample,limit:100,requestReserve}
    expect(f.meter()?.atCurrentReserve).toBeUndefined()
    expect(f.meter()?.remainingEstimate).toBe(70)
  }
})
it('exposes bounded opaque output facts only to the lead, separately from verification',()=>{
  let reads=0
  const items=Array.from({length:19},(_,i)=>({id:'o'+i,present:i<9?false:null}))
  const f=new DirectRunFacts({outputs:()=>{reads++;return [...items,{id:'ok',present:true,privateData:'never'}]}})
  expect(f.snapshot(false)).not.toHaveProperty('outputs')
  expect(f.snapshot(true,'other')).not.toHaveProperty('outputs')
  expect(reads).toBe(0)
  expect(f.snapshot()).toEqual({teamTokens:undefined,outputs:{expected:20,present:1,
    missing:items.slice(0,8).map(x=>x.id),moreMissing:1,unknown:items.slice(9,17).map(x=>x.id),moreUnknown:2}})
  items.length=0
  expect(f.snapshot().outputs).toEqual({expected:1,present:1,missing:[]})
  expect(f.snapshot().delivery).toBeUndefined()
})
it('distinguishes malformed and unreadable observations from known absence',()=>{
  const absent={id:'document.txt',present:false}
  for(const outputs of [()=>[],()=>{throw Error('private')},()=>[absent,absent],
    ()=>[{id:'../secret',present:false}],()=>[{id:'x',present:0 as unknown as boolean}]]){
    const f=new DirectRunFacts({outputs,delivery:()=>({protocol:'p1'})})
    expect(f.snapshot().outputs).toEqual({unavailable:true})
    expect(f.snapshot().delivery).toMatchObject({verified:false})
  }
  const f=new DirectRunFacts({outputs:()=>[absent]})
  expect(f.snapshot().outputs).toEqual({expected:1,present:0,missing:['document.txt']})
})
