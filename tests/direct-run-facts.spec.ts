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
