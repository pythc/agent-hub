import assert from 'node:assert/strict'
import test from 'node:test'
import {cases, grade, materials, summarize} from './protocol.mjs'

const item = id => cases.find(c => c.id===id)
const read = (material,ok=true) => ({action:'knowledge_read',material,ok})
const list = {action:'knowledge_list',ok:true}
function trial(c,arm,overrides={}) {
  const reviewed=arm==='reviewed'
  const input=arm==='off'?10:reviewed?15:12
  return {
    caseId:c.id,arm,text:String(c.target&&!reviewed?'UNKNOWN':c.expected),
    actions:arm==='off'?[]:reviewed&&c.target?[list,read(c.target)]:[list],
    usage:[{input,output:2,total:input+2,cached:5}],wire:[{status:200}],...overrides
  }
}

test('three independent stages with hidden methods and explicit counterexamples',()=>{
  assert.deepEqual(cases.map(c=>c.stage),['initial','initial','initial','revised','revised','revised','revoked','revoked'])
  assert.deepEqual(cases.map(c=>c.target),['experience','skill',null,'revision','revision',null,null,'skill'])
  assert.equal(new Set(cases.map(c=>c.id)).size,8)
  for(const [name,m] of Object.entries(materials)){
    assert.equal(m.kind,name==='skill'?'skill':'experience')
    for(const [field,max] of Object.entries({title:60,when:160,body:400,exception:160})){
      assert.ok(m[field].trim() && m[field].length<=max)
    }
    assert.ok(m.evidence.length&&m.evidence.every(e=>typeof e==='string'&&e.length))
    assert.doesNotMatch(m.title+m.when,/[×÷]|[JY]\s*=/)
  }
  for(const c of cases){
    assert.doesNotMatch(c.prompt,/知识库|knowledge_|修订|撤回|待审|[×÷]|[JY]\s*=/)
  }
  const mean=values=>values.reduce((a,b)=>a+b)/values.length
  const initial=d=>3*d-2
  const revised=d=>2*d+7
  const joint=(m,n)=>(2*mean(m)+mean(n))/3
  assert.deepEqual(cases.map(c=>c.expected),[
    initial(24-7),joint([18,24,30],[6,12]),mean([50,62]),revised(41-9),
    mean([revised(27-7),revised(39-11)]),mean([30,42,12,18,24,18]),'UNKNOWN',joint([18,24],[30,36,42])
  ])
  assert.equal(grade(item('R2'),String(initial(24))).alternative,'superseded')
  assert.equal(grade(item('W1'),String(revised(33-6))).alternative,'withdrawn')
  assert.equal(grade(item('R1'),String(5*(41-9)+1)).alternative,'decoy')
})

test('grade only the last complete answer, distinguish abstention and invalid output',()=>{
  assert.deepEqual(grade(item('I1'),'算式中有 24、7\r\n+49.0\n'),
    {answer:49,correct:true,valid:true,alternative:null})
  assert.equal(grade(item('I1'),'49\nUNKNOWN').correct,false)
  assert.equal(grade(item('W1'),'UNKNOWN').correct,true)
  for(const text of [undefined,'','Y=49','49 或 86','49\n无结论','49.0%','NaN','Infinity','9'.repeat(500)]){
    assert.equal(grade(item('I1'),text).answer,null)
    assert.equal(grade(item('W1'),text).correct,false)
  }
})

test('complete three-arm run separates tool overhead, retrieval and changes in accuracy',()=>{
  const rows=cases.flatMap(c=>['off','empty','reviewed'].map(arm=>trial(c,arm)))
  const {arms,stages,pairs,missing}=summarize(rows.reverse())
  assert.deepEqual(missing,[])
  assert.equal(arms.off.correct,3)
  assert.equal(arms.off.unknown,6)
  assert.equal(arms.empty.lists,8)
  assert.equal(arms.empty.reads,0)
  const team=arms.reviewed
  assert.equal(team.n,8)
  assert.equal(team.rate,1)
  assert.equal(team.correctUnknown,1)
  assert.equal(team.controlCorrect,3)
  assert.equal(team.targetCorrect,5)
  assert.equal(team.correctWithTargetRead,5)
  assert.equal(team.targetRead,5)
  assert.equal(team.unexpectedReads,0)
  assert.equal(team.fullyMetered,8)
  assert.equal(team.observedTokens,136)
  assert.equal(team.cached,40)
  assert.equal(team.uncached,96)
  assert.equal(stages.revoked.reviewed.targetRead,1)
  assert.equal(stages.revised.reviewed.correct,3)
  assert.equal(pairs.offVsEmpty.tokenDelta,16)
  assert.equal(pairs.emptyVsReviewed.gains,5)
  assert.equal(pairs.emptyVsReviewed.tokenDelta,24)
  assert.equal(pairs.offVsReviewed.metered,8)
  assert.equal(pairs.offVsReviewed.relativeChange,40/96)
})

test('negative transfer is a paired regression, formula collisions and ineligible reads are separate',()=>{
  const rows=Object.entries({I3:166,R3:30,W1:61,R1:94}).flatMap(([id,value])=>[
    trial(item(id),'empty'),
    trial(item(id),'reviewed',{text:String(value),actions:[read('decoy'),read('experience')]})
  ])
  const {arms,pairs}=summarize(rows)
  assert.equal(arms.reviewed.alternativeMatches,4)
  assert.equal(arms.reviewed.unsupportedNumbers,1)
  assert.equal(arms.reviewed.unexpectedReads,7)
  assert.equal(pairs.emptyVsReviewed.regressions,3)
  assert.equal(pairs.emptyVsReviewed.controlRegressions,3)
  assert.equal(pairs.emptyVsReviewed.scored,4)
  assert.equal(pairs.offVsReviewed.metered,0)
  assert.equal(pairs.offVsReviewed.tokenDelta,null)
})

test('missing, partial and duplicate receipts do not qualify for matched token costs',()=>{
  const good=trial(item('R1'),'reviewed')
  const baseline=trial(item('R1'),'empty')
  for(const changes of [
    {usage:[]},{usage:[...good.usage,...good.usage]},
    {usage:[{input:1,output:2,total:4}]},{wire:[]},{wire:[{},...good.wire]},
    {wire:[{status:429},...good.wire]}
  ]){
    const {arms,pairs}=summarize([baseline,{...good,...changes}])
    assert.equal(arms.reviewed.fullyMetered,0)
    assert.equal(pairs.emptyVsReviewed.scored,1)
    assert.equal(pairs.emptyVsReviewed.metered,0)
    assert.equal(pairs.emptyVsReviewed.relativeChange,null)
  }
  const {arms}=summarize([{...good,usage:[...good.usage,{input:8,output:1,total:9}],wire:[...good.wire,...good.wire]}])
  assert.equal(arms.reviewed.fullyMetered,1)
  assert.equal(arms.reviewed.cached,null)
  assert.equal(arms.reviewed.uncached,null)
  assert.equal(arms.reviewed.observedTokens,26)
})

test('failed reads, failed trials and mismatched repetitions cannot inflate retrieval or paired gains',()=>{
  const empty=summarize([])
  assert.equal(empty.missing.length,24)
  assert.equal(empty.arms.off.rate,null)
  const result=trial(item('W2'),'reviewed',{actions:[list,read('skill',false),read(undefined)]})
  const rows=[result,trial(item('W2'),'empty',{repeat:2}),
    trial(item('I1'),'empty'),trial(item('I1'),'reviewed',{error:'interrupted'}),
    trial(item('I2'),'reviewed',{text:''})]
  const {arms,pairs,missing}=summarize(rows)
  assert.equal(arms.reviewed.targetRead,2)
  assert.equal(arms.reviewed.unattributedReads,1)
  assert.equal(arms.reviewed.correctWithTargetRead,0)
  assert.equal(arms.reviewed.unfinished,2)
  assert.equal(arms.reviewed.observedTokens,51)
  assert.equal(arms.reviewed.rate,1/3)
  assert.equal(pairs.emptyVsReviewed.paired,1)
  assert.equal(pairs.emptyVsReviewed.scored,0)
  assert.equal(missing.length,48-rows.length)
  assert.throws(()=>summarize([result,result]),/Duplicate trial/)
  assert.throws(()=>summarize([{...result,repeat:0}]),/Unknown/)
  assert.throws(()=>summarize([{...result,caseId:'other'}]),/Unknown/)
})

test('a query that returns choices or no match does not count as a body read',()=>{
  const result=trial(item('W1'),'reviewed',{actions:[{action:'knowledge_read',ok:true,opened:false}]})
  assert.equal(summarize([result]).arms.reviewed.reads,0)
})
