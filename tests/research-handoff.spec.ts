import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog } from '#roppo-harness'
import { initialize, openProject, type ResearchStore } from '../packages/research-mcp/store.ts'
import { note, type Run } from '../packages/research-mcp/schema.ts'

let dir:string, path:string, db:ResearchStore
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'handoff-'))
  path=join(dir,'study.db')
  initialize(path,'evidence')
  db=openProject(path)
})
afterEach(()=>{
  if(db.db.isOpen) db.db.close()
  rmSync(dir,{recursive:true,force:true})
})

const protocol={request_id:'p',metric:'loss',unit:'s',dataset:'d',split:'dev',evaluator:'v1',
  conditions:'seed 1',direction:'minimize' as const}
const setup=()=>{
  const protocol_id=db.append(protocol).id
  const measure=(request_id:string,value:number,extra:Partial<Run>={})=>db.append({
    request_id,protocol_id,outcome:'measured',value,observation:'trial',evidence:['private.log'],
    cases:[{id:'a',value,status:'measured'}],...extra
  }).id
  const reference_id=measure('base',3)
  const baseline=db.append({request_id:'baseline',label:'old',version_ref:'v1',run_ids:[reference_id]}).id
  const candidate_id=db.append({request_id:'candidate',label:'new',version_ref:'v2',source_ids:[baseline]}).id
  const run_id=measure('r',0,{candidate_id})
  const handoff={candidate_id,run_id,reference_id,report_ref:'job/abc/report'}
  const finding={request_id:'n',interpretation:'Lower loss',limits:'one trial',handoff}
  return {measure,protocol_id,baseline,finding,handoff}
}
const page=(id?:string,limit=5,cursor?:string)=>db.read({view:'handoffs',id,limit,cursor})
it('reads linked handoffs including reverse bindings, stable pages and counterevidence',()=>{
  const {measure,protocol_id,baseline,finding,handoff}=setup()
  const idea_id=db.append({request_id:'q',statement:'Does this generalize?'}).id
  const negative=measure('negative',8)
  const input={...finding,idea_id,handoff:{...handoff,counterexample_ids:[negative]}}
  const first=db.append(input)
  const second=db.append({...finding,request_id:'n2'})
  db.append({request_id:'plain',interpretation:'related',evidence_ids:[handoff.run_id]})
  db.append({request_id:'late',label:'other',version_ref:'v3',run_ids:[negative]})
  expect(db.append(input)).toEqual({...first,replayed:true})
  expect(page(undefined,1)).toMatchObject({records:[{id:second.id}],next_cursor:second.id})
  expect(page(undefined,1,second.id)).toMatchObject({records:[{id:first.id}],next_cursor:null})
  for(const id of [first.id,negative,idea_id]){
    expect(page(id).records).toMatchObject([{id:first.id,counterexample_ids:[negative],report_ref:handoff.report_ref,
      candidate:{candidate_id:handoff.candidate_id,run_id:handoff.run_id,version_ref:'v2',protocol_id,value:0},
      reference:{candidate_id:baseline,version_ref:'v1',unit:'s',direction:'minimize',value:3},
      reasons:[],delta:-3,paired:{paired:1,wins:1}}])
  }
  expect(page(baseline).records).toHaveLength(2)
  expect(page(protocol_id).records).toHaveLength(2)
  expect(JSON.stringify(page())).not.toContain('private.log')
  expect(db.read({view:'detail',id:first.id}).record.evidence_ids).toEqual(
    expect.arrayContaining([negative,protocol_id,baseline,handoff.candidate_id,handoff.run_id,handoff.reference_id]))
  expect(()=>db.append({...input,handoff:{...input.handoff,report_ref:'other'}})).toThrow(/request_id/)
})

it('retains corrected evidence, suppresses stale deltas and leaves other findings alone',()=>{
  const {measure,finding,handoff}=setup()
  const a=db.append(finding)
  const alternate=measure('other',4,{candidate_id:handoff.candidate_id})
  const b=db.append({...finding,request_id:'b',handoff:{...handoff,run_id:alternate}})
  const fix=measure('fix',7,{candidate_id:handoff.candidate_id,corrects_id:handoff.run_id})
  db.db.close()
  db=openProject(path)
  expect(db.append(finding)).toEqual({...a,replayed:true})
  expect(page().records).toMatchObject([{id:b.id,delta:1},{id:a.id,delta:null,candidate:{value:0},
    corrected_evidence:[{id:handoff.run_id,corrected_by:fix}]}])
  const revised=db.append({...finding,request_id:'rev',supersedes_id:b.id,handoff:{...handoff,run_id:fix}})
  expect(page(b.id).records).toMatchObject([{id:b.id,delta:null,paired:null,superseded_by:revised.id,reasons:['revised_note']}])
  expect(page(revised.id).records).toMatchObject([{delta:4}])
  measure('baseline-fix',4,{corrects_id:handoff.reference_id})
  expect(page(revised.id).records).toMatchObject([{delta:null,reasons:expect.arrayContaining(['corrected_evidence'])}])
})

it('rejects wrong candidate, missing, ambiguous and cross-project links atomically',()=>{
  const {measure,finding,handoff,baseline}=setup()
  const unbound=measure('unbound',10)
  const otherPath=join(dir,'other.db')
  initialize(otherPath,'other')
  const other=openProject(otherPath)
  try{
    const foreign=other.append({request_id:'r',outcome:'observed',observation:'x',evidence:['log']}).id
    for(const changes of [{candidate_id:baseline},{run_id:unbound},{reference_id:unbound},{run_id:baseline},
      {run_id:foreign},{counterexample_ids:[foreign]},{counterexample_ids:[handoff.reference_id]},
      {reference_id:handoff.run_id},{candidate_id:'missing'}]){
      expect(()=>db.append({...finding,handoff:{...handoff,...changes}})).toThrow()
    }
  }finally{ other.db.close() }
  expect(note.safeParse({...finding,handoff:{...handoff,verified:true}}).success).toBe(false)
  expect(note.safeParse({request_id:'z',interpretation:'x'}).success).toBe(false)
  expect(page().records).toEqual([])
  expect(db.append(finding).replayed).toBe(false)
})

it('guards comparisons against partial pairs, invalid outcomes and different protocols',()=>{
  const {measure,finding,handoff}=setup()
  const {candidate_id}=handoff
  const p=db.append({...protocol,request_id:'p2',conditions:'seed 2'}).id
  const diff=measure('diff',1,{candidate_id,protocol_id:p})
  const part=measure('part',0,{candidate_id,cases:[{id:'a',status:'failed'},{id:'b',status:'measured',value:0}]})
  const bad=db.append({request_id:'invalid',candidate_id,outcome:'invalid',observation:'missing',evidence:['log']}).id
  for(const run_id of [diff,part,bad])db.append({...finding,request_id:'note-'+run_id,handoff:{...handoff,run_id}})
  expect(page().records).toMatchObject([
    {delta:null,reasons:expect.arrayContaining(['unmeasured'])},
    {delta:null,reasons:['partial_coverage'],paired:{paired:0,only_sample:1,failed_pairs:1}},
    {delta:null,reasons:['different_protocol'],differences:['conditions']}])
  const qualitative=db.append({...finding,request_id:'qual',handoff:{candidate_id,run_id:bad}})
  expect(page(qualitative.id).records).toMatchObject([{delta:null,candidate:{outcome:'invalid'}}])
  expect(()=>db.read({view:'handoffs',kind:'run'})).toThrow(/Handoffs/)
})

it('exposes handoffs to an independent read-only MCP client, without extra tools',async()=>{
  const {finding}=setup()
  const cli=fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
  const open=(...flags:string[])=>openMcpCatalog({transport:{kind:'stdio',command:process.execPath,
    args:[cli,'serve',path,...flags]},allowTools:['research_read','research_note']})
  const clients=await Promise.all([open(),open('--read-only')])
  try{
    const [writer,reader]=clients
    expect(reader!.actions.has('research_note')).toBe(false)
    const signal=new AbortController().signal
    const output=await writer!.actions.get('research_note')!.invoke(finding,signal)
    expect(output.isError).not.toBe(true)
    const out=await reader!.actions.get('research_read')!.invoke({view:'handoffs'},signal)
    expect(JSON.parse((out.content[0] as {text:string}).text).records).toMatchObject([{delta:-3}])
  }finally{await Promise.all(clients.map(c=>c.close()))}
},20000)

it('distinguishes no case tables from one-sided coverage and withdraws old paired statistics',()=>{
  const {measure,finding,handoff,baseline}=setup()
  const {candidate_id}=handoff
  const run_id=measure('aggregate',2,{candidate_id,cases:undefined})
  const reference_id=measure('aggregate-base',3,{candidate_id:baseline,cases:undefined})
  const oneSided=db.append({...finding,handoff:{...handoff,run_id}})
  const totals=db.append({...finding,request_id:'totals',handoff:{...handoff,run_id,reference_id}})
  expect(page(oneSided.id).records).toMatchObject([{delta:null,reasons:['partial_coverage']}])
  expect(page(totals.id).records).toMatchObject([{delta:-1,paired:{reason:'missing_cases'}}])
  const negative=measure('negative',8)
  const n=db.append({...finding,request_id:'another',handoff:{...handoff,counterexample_ids:[negative]}})
  measure('correction',0,{corrects_id:negative})
  expect(page(n.id).records).toMatchObject([{delta:null,paired:null,reasons:['corrected_evidence']}])
  expect(page(totals.id).records).toMatchObject([{delta:-1}])
})
