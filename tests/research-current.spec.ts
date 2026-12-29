import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog } from '#roppo-harness'
import type { Run } from '../packages/research-mcp/schema.ts'
import { initialize, openProject, type ResearchStore } from '../packages/research-mcp/store.ts'

let dir:string, path:string, db:ResearchStore, reader:ResearchStore
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'research-current-'))
  path=join(dir,'project.sqlite')
  initialize(path,'synthetic')
  db=openProject(path)
  reader=openProject(path,true)
})
afterEach(()=>{
  reader.db.close()
  db.db.close()
  rmSync(dir,{recursive:true,force:true})
})

const read=(id?:string)=>reader.read({view:'handoffs',id,watch:true})
const setup=()=>{
  const protocol={metric:'accuracy',unit:'%',direction:'maximize' as const,dataset:'d',split:'dev',
    evaluator:'v1',conditions:'fixed',request_id:'p'}
  const protocol_id=db.append(protocol).id
  const measure=(request_id:string,value:number,candidate_id?:string,corrects_id?:string,extra?:Partial<Run>)=>
    db.append({request_id,protocol_id,candidate_id,corrects_id,outcome:'measured',value,
      observation:'untrusted observation',evidence:['private.csv'],...extra}).id
  const reference_id=measure('ref',84)
  const baseline=db.append({request_id:'a',label:'ref',version_ref:'A',run_ids:[reference_id]}).id
  const candidate_id=db.append({request_id:'b',label:'candidate',version_ref:'B'}).id
  const run_id=measure('trial',89,candidate_id)
  const handoff={candidate_id,run_id,reference_id}
  const note={request_id:'claim',interpretation:'Initial result',handoff}
  const id=db.append(note).id
  return {protocol,protocol_id,measure,baseline,candidate_id,reference_id,run_id,note,id}
}

it('keeps the original claim and computes both corrected endpoints from the exact handoff only',()=>{
  const {id,protocol_id,measure,candidate_id,baseline,run_id,reference_id}=setup()
  const initial=read(id)
  expect(initial.records[0]).not.toHaveProperty('current')
  expect(initial.records[0].delta).toBe(5)
  const intermediate=measure('fix1',93,candidate_id,run_id)
  const corrected=measure('fix2',79,candidate_id,intermediate)
  const reference=measure('baseFix',82,baseline,reference_id)
  measure('unrelated',99,candidate_id,undefined,{prior_run_id:corrected})
  const result=read(id)
  expect(result).not.toHaveProperty('changeWatch')
  expect(result.records[0]).toMatchObject({
    candidate:{run_id,value:89},reference:{run_id:reference_id,value:84},
    interpretation:'Initial result',delta:null,paired:null,reasons:['corrected_evidence','superseded']
  })
  expect(result.records[0].current).toEqual({
    candidate:{run_id:corrected,value:79,via:[intermediate]},reference:{run_id:reference,value:82},
    metric:'accuracy',unit:'%',direction:'maximize',protocol_id,delta:-3,reasons:[]
  })
  expect(JSON.stringify(result)).not.toMatch(/untrusted|private.csv|winner/)
  for(const filter of [undefined,candidate_id,reference_id,protocol_id])
    expect(read(filter).records[0]).not.toHaveProperty('current')
  const {ids,cursor}=initial.changeWatch!
  expect(reader.read({view:'changes',ids,cursor}).changes.events.map(e=>e.id))
    .toEqual([intermediate,corrected,reference])
  expect(reader.read({view:'detail',id}).record).not.toHaveProperty('current')
  expect(reader.compare({reference_id,run_ids:[run_id]}).comparisons[0]!.delta).toBeNull()
})

it('never compares a run against itself when the original handoff mixed revisions',()=>{
  const {measure,candidate_id,run_id}=setup()
  const reference_id=measure('replacement',79,candidate_id,run_id)
  const id=db.append({request_id:'mixed',interpretation:'mixed revisions',
    handoff:{candidate_id,run_id,reference_id}}).id
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['same_run']})
})

it('does not transfer a numerical comparison to another candidate or an unbound replacement',()=>{
  const {id,measure,baseline,run_id}=setup()
  const unbound=measure('fix',55,undefined,run_id)
  expect(read(id).records[0].current).toMatchObject({
    candidate:{run_id:unbound,candidate_id:null},delta:null,reasons:['candidate_changed']
  })
  db.append({request_id:'another',label:'other',version_ref:'C',run_ids:[unbound]})
  const wrong=measure('wrong',65,baseline,unbound)
  expect(read(id).records[0].current).toMatchObject({
    candidate:{run_id:wrong,candidate_id:baseline},delta:null,reasons:['candidate_changed']
  })
})

it('protects corrected comparisons from coverage, numeric and protocol changes',()=>{
  const {id,measure,protocol,candidate_id,run_id,baseline,reference_id}=setup()
  const partial=measure('partial',20,candidate_id,run_id,{cases:[{id:'x',status:'measured',value:20}]})
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['partial_coverage']})
  const next=measure('huge',Number.MAX_VALUE,candidate_id,partial)
  const base=measure('tiny',-Number.MAX_VALUE,baseline,reference_id)
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['numeric_overflow']})
  const protocol_id=db.append({...protocol,request_id:'p2',direction:'minimize'}).id
  measure('other',15,candidate_id,next,{protocol_id})
  const current=read(id).records[0].current
  expect(current).toMatchObject({delta:null,reasons:['different_protocol','protocol_changed']})
  expect(current).not.toHaveProperty('unit')
  measure('also',19,baseline,base,{protocol_id})
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['protocol_changed']})
})

it('stops on invalidated outcomes and supports a single corrected measurement without a baseline',()=>{
  const {id,candidate_id,run_id,measure}=setup()
  const solo=db.append({request_id:'solo',interpretation:'one',handoff:{candidate_id,run_id}}).id
  const valid=measure('valid',0,candidate_id,run_id)
  expect(read(solo).records[0].current).toMatchObject({candidate:{run_id:valid,value:0},delta:null,reasons:[]})
  const invalid=db.append({request_id:'withdrawn',candidate_id,corrects_id:valid,
    outcome:'invalid',observation:'withdrawn',evidence:['file']}).id
  for(const key of [id,solo])expect(read(key).records[0].current).toMatchObject({
    candidate:{run_id:invalid,outcome:'invalid',value:null},delta:null,reasons:expect.arrayContaining(['unmeasured'])
  })
})

it('respects revised notes and unresolved counterevidence',()=>{
  const {measure,candidate_id,run_id,note}=setup()
  const counter=measure('counter',11,candidate_id)
  const id=db.append({...note,request_id:'withCounter',handoff:{...note.handoff,counterexample_ids:[counter]}}).id
  measure('counterFix',12,candidate_id,counter)
  expect(read(id).records[0]).not.toHaveProperty('current')
  measure('fix',79,candidate_id,run_id)
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['other_corrected_evidence']})
  const revision=db.append({request_id:'revision',interpretation:'Changed scope',supersedes_id:id,evidence_ids:[counter]}).id
  expect(read(id).records[0]).toMatchObject({superseded_by:revision,delta:null})
  expect(read(id).records[0]).not.toHaveProperty('current')
})

it('bounds path output and never presents a traversal cutoff as the latest run',()=>{
  const {id,run_id,candidate_id,measure}=setup()
  let head=run_id
  for(let i=1;i<=128;i++)head=measure('fix'+i,i,candidate_id,head)
  const projected=read(id).records[0].current
  expect(projected).toMatchObject({candidate:{run_id:head,omitted:123},delta:44})
  expect(projected.candidate.via).toHaveLength(4)
  const next=measure('more',129,candidate_id,head)
  expect(read(id).records[0].current).toMatchObject({delta:null,reasons:['chain_limit'],candidate_next:next})
})

it('returns an updated pair in one read-only MCP call without adding an action',async()=>{
  const {id,measure,baseline,reference_id}=setup()
  const fix=measure('base-fix',95,baseline,reference_id)
  const cli=fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
  const client=await openMcpCatalog({transport:{kind:'stdio',command:process.execPath,
    args:[cli,'serve',path,'--read-only']},allowTools:['research_read']})
  try{
    const result=await client.actions.get('research_read')!.invoke({view:'handoffs',id},new AbortController().signal)
    expect(result.isError).not.toBe(true)
    const text=(result.content[0] as {text:string}).text
    expect(JSON.parse(text).records[0]).toMatchObject({delta:null,current:{
      reference:{run_id:fix,value:95},candidate:{value:89},delta:-6,reasons:[]
    }})
  }finally{await client.close()}
},20000)
