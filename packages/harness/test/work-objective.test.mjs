import test from 'node:test'
import assert from 'node:assert/strict'
import { admitObjectiveStep, appendReportCheckpoint, checkpointReport, createReportCheckpointTool,
  runHarness, SqliteRunStore } from '../dist/index.js'

test('replayed reservations and concurrent heirs share one budget with a coordinator closeout', async () => {
  let saved = {limit:5, admitted:{}}
  const phases = await Promise.all(['a','b','a','c','d'].map(async key => admitObjectiveStep(saved,key,false)))
  assert.deepEqual(phases, ['work','work','work','work','report'])
  saved = JSON.parse(JSON.stringify(saved))
  assert.equal(admitObjectiveStep(saved,'b',false),'work')
  assert.throws(()=>admitObjectiveStep(saved,'another child',false),/exhausted/)
  assert.equal(admitObjectiveStep(saved,'replacement coordinator',true),'report')
  assert.throws(()=>admitObjectiveStep(saved,'more',true),/exhausted/)
})

test('holds part of the original work budget for an explicit follow-up',()=>{
  const budget={limit:7,admitted:{}}
  assert.deepEqual(['a','b','c','d'].map(id=>admitObjectiveStep(budget,id,true,3)),['work','work','work','report'])
  assert.throws(()=>admitObjectiveStep(budget,'first wants more',true,3),/exhausted/)
  assert.equal(admitObjectiveStep(budget,'d',true,3),'report')
  assert.deepEqual(['e','f','g'].map(id=>admitObjectiveStep(budget,id,true)),['work','work','report'])
  assert.throws(()=>admitObjectiveStep(budget,'more',true),/exhausted/)
})

test('a replacement runner receives a tool-free final step and the original evidence is still readable', async t => {
  const budget = {limit:3, admitted:{}}, notes=[]
  const store = new SqliteRunStore(':memory:')
  t.after(()=>store.close())
  const tools=[createReportCheckpointTool(async entry=>{
    notes.splice(0,notes.length,...appendReportCheckpoint(notes,entry))
    return {saved:notes.length}
  })]
  const run=(requestId, step)=>runHarness({requestId,principal:'team',store,scopeKey:'case',prompt:'check the source',
    tools,objective:{admit:id=>admitObjectiveStep(budget,id,true)}, provider:{id:'model',step}})
  const first=await run('first',({messages})=>messages.at(-1).role==='tool'
    ? {text:'Hand back remaining question',calls:[]} : {text:'',calls:[{id:'publish',name:'report_checkpoint',arguments:JSON.stringify({report:'Verified A',sources:['p. 4'],unresolved:'B?'})}]})
  assert.equal(first.status,'completed')
  const next=await run('replacement',({messages,tools,reportOnly})=>{
    assert.equal(reportOnly,true)
    assert.equal(tools.length,0)
    assert.match(messages.at(-1).content,/report/)
    return {text:checkpointReport(notes),calls:[]}
  })
  assert.equal(next.output,'Verified A\np. 4\nB?')
  assert.equal(appendReportCheckpoint(notes,{...notes[0]}),notes)
  assert.throws(()=>appendReportCheckpoint(notes,{...notes[0],report:'different'}),/reused/)
})


test('a delivery acknowledgement keeps distinct checkpoint evidence and deduplicates an inline final',()=>{
  const stages=[{id:'a',report:'Verified section four',sources:['source A'],unresolved:'Check the date'}]
  assert.equal(checkpointReport(stages,'Delivered'), 'Delivered\n\n[Saved checkpoint 1]\nVerified section four\nsource A\nCheck the date')
  const complete='Verified section four; source A. Check the date.'
  assert.equal(checkpointReport([...stages,...stages],complete),complete)
  assert.equal(checkpointReport([],complete),complete)
})

test('optional artifact metadata survives partial and final reports and is bound to checkpoint identity',async()=>{
  const {artifactCheckpointInput,reportCheckpointInput}=await import('../dist/index.js')
  const artifact={version_ref:'rev-2',baseline_ref:'rev-1',conditions:'seed 7'}
  const data={report:'Result',artifact,sources:['log'],unresolved:'One trial'}
  const entry={id:'a',...artifactCheckpointInput.parse(data)}
  const line=JSON.stringify({reportedArtifact:artifact,report:data.report,sources:data.sources,unresolved:data.unresolved})
  assert.equal(checkpointReport([entry]),line)
  const other={...entry,id:'b',artifact:{version_ref:'rev-3'}}
  const final=checkpointReport([entry,other],'Result')
  const parts=final.split('\n').filter(x=>x.startsWith('{')).map(x=>JSON.parse(x))
  assert.deepEqual(parts.map(x=>[x.report,x.reportedArtifact.version_ref,x.sources]),[['Result','rev-2',['log']],['Result','rev-3',['log']]])
  assert.equal(checkpointReport([entry,other],final),final)
  assert.equal(checkpointReport([entry],'Done').split(line).length,2)
  const notes=[entry]
  assert.equal(appendReportCheckpoint(notes,{...entry,artifact:{conditions:'seed 7',baseline_ref:'rev-1',version_ref:'rev-2'}}),notes)
  assert.throws(()=>appendReportCheckpoint(notes,{...entry,artifact:{version_ref:'other'}}),/reused/)
  assert.throws(()=>appendReportCheckpoint(notes,{id:'a',report:data.report,sources:data.sources,unresolved:data.unresolved}),/reused/)
  assert.equal(reportCheckpointInput.safeParse(data).success,false)
  for(const bad of [{version_ref:'  '},{...artifact,verified:true},{...artifact,conditions:'a'.repeat(321)}])
    assert.equal(artifactCheckpointInput.safeParse({...data,artifact:bad}).success,false)
})
