import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog, type McpCatalog } from '#roppo-harness'
import { initialize, openProject, type ResearchStore } from '../packages/research-mcp/store.ts'
import { protocol, run, type Run } from '../packages/research-mcp/schema.ts'

const cli = fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
const command = (...args: string[]) => execFileSync(process.execPath,[cli,...args],{encoding:'utf8',stdio:'pipe'})
const conditions = { request_id:'p', dataset:'v1', split:'dev', evaluator:'eval-v1', metric:'MAE', unit:'ms',
  direction:'minimize' as const, conditions:'seed 1' }
const sample = (request_id:string, protocol_id:string, value:number):Run => ({
  request_id,protocol_id,value,outcome:'measured',observation:'observed',evidence:['output.log']
})
let dir:string, path:string, db:ResearchStore
const sessions:McpCatalog[] = []
const allowTools = ['research_read','research_protocol','research_run','research_trial','research_compare','research_candidate','research_restore','research_idea','research_note']
async function connect(...options:string[]) {
  const client = await openMcpCatalog({transport:{kind:'stdio',command:process.execPath,args:[cli,'serve',path,...options]},allowTools})
  sessions.push(client)
  return client
}
beforeEach(()=>{
  dir = mkdtempSync(join(tmpdir(),'roppo-lab-'))
  path = join(dir,'test.db')
  initialize(path,'Nova')
  db = openProject(path)
})
afterEach(async()=>{
  await Promise.all(sessions.splice(0).map(session=>session.close()))
  if (db.db.isOpen) db.db.close()
  rmSync(dir,{recursive:true,force:true})
})

it('survives a restart and recovers a receipt by the project write key',()=>{
  const {id} = db.append(conditions)
  const data = {...sample('run',id,0),resources:[{name:'time',unit:'seconds',value:0,source:'timer'}]}
  const saved = db.append(data)
  db.db.close()
  db = openProject(path)
  expect(db.read({view:'detail',request_id:'run'}).record).toMatchObject({...data,id:saved.id})
  expect(db.append(data)).toEqual({...saved,replayed:true})
  expect(db.read({view:'summary'}).records).toHaveLength(2)
})

it('rejects write key collisions and rolls back failed writes',()=>{
  const {id} = db.append(conditions)
  expect(()=>db.append({...conditions,metric:'loss'})).toThrow(/request_id/)
  expect(()=>db.append(sample('p',id,1))).toThrow(/request_id/)
  expect(()=>db.append(sample('retry','missing',1))).toThrow(/protocol/)
  expect(db.append(sample('retry',id,1)).replayed).toBe(false)
})

it('keeps project and record types isolated',()=>{
  const path2 = join(dir,'second.db')
  initialize(path2,'Nova')
  const other = openProject(path2)
  try {
    const {id} = other.append(conditions)
    expect(()=>db.append(sample('x',id,1))).toThrow(/protocol/)
    expect(()=>db.read({view:'detail',id})).toThrow(/record/)
    const own = db.append(conditions)
    expect(()=>db.append({...sample('x',own.id,1),prior_run_id:own.id})).toThrow(/run/)
    expect(()=>db.compare({reference_id:own.id,run_ids:[id]})).toThrow(/run/)
    expect(other.project.id).not.toBe(db.project.id)
  } finally { other.db.close() }
})

it('distinguishes zero, negative, missing and invalid measurements',()=>{
  const {id} = db.append(conditions)
  const a = db.append(sample('a',id,0))
  const b = db.append(sample('b',id,-2.5))
  const c = db.append({request_id:'c',protocol_id:id,outcome:'invalid',observation:'bad log',evidence:['X']})
  const result = db.compare({reference_id:a.id,run_ids:[b.id,c.id]})
  expect(result.comparisons).toMatchObject([{delta:-2.5,value:-2.5},{delta:null,reasons:['unmeasured']}])
  expect(result.protocols[id]).toMatchObject({unit:'ms',direction:'minimize'})
  expect(()=>db.append({...sample('d',id,0),outcome:'interrupted'})).toThrow(/Only measured/)
  expect(()=>db.append({...sample('d',id,0),value:undefined})).toThrow(/finite/)
  expect(()=>db.append({...sample('d',id,0),protocol_id:undefined})).toThrow(/protocol_id/)
})
it.each([Infinity,-Infinity,NaN])('rejects non-finite numbers (%s)',value=>{
  expect(run.safeParse(sample('x','P',value)).success).toBe(false)
})
it('guards overflow without discarding either measurement',()=>{
  const p = db.append(conditions)
  const a = db.append(sample('a',p.id,-Number.MAX_VALUE))
  const b = db.append(sample('b',p.id,Number.MAX_VALUE))
  expect(db.compare({reference_id:a.id,run_ids:[b.id]}).comparisons[0]).toMatchObject({delta:null,reasons:['numeric_overflow']})
})
it('compares unrounded values and lists protocol differences without ranking or conversion',()=>{
  const p = db.append({...conditions,direction:'maximize',unit:'ratio'})
  const q = db.append({...conditions,request_id:'q',previous_id:p.id,split:'test'})
  const a = db.append(sample('a',p.id,0.81234))
  const b = db.append(sample('b',p.id,0.81235))
  const c = db.append(sample('c',q.id,0.91))
  const {comparisons} = db.compare({reference_id:a.id,run_ids:[c.id,b.id]})
  expect(comparisons[0]).toMatchObject({delta:null,reasons:['different_protocol'],differences:['split','unit','direction']})
  expect(comparisons[1]?.delta).toBeCloseTo(0.00001,10)
  expect(db.read({view:'related',id:p.id,kind:'protocol'}).records).toMatchObject([{id:q.id}])
})
it('keeps the old run, follows corrections and rejects conflicting changes',()=>{
  const {id} = db.append(conditions)
  const a = db.append(sample('a',id,10))
  const b = db.append({...sample('b',id,8),corrects_id:a.id})
  const c = db.append(sample('c',id,6))
  expect(db.read({view:'detail',id:a.id}).record).toMatchObject({value:10,corrected_by:b.id})
  expect(db.compare({reference_id:c.id,run_ids:[a.id,b.id]}).comparisons).toMatchObject([
    {reasons:['superseded'],delta:null},{delta:2}
  ])
  expect(db.compare({reference_id:a.id,run_ids:[c.id]}).comparisons[0]?.delta).toBeNull()
  expect(()=>db.append({...sample('d',id,7),corrects_id:a.id})).toThrow(/Already corrected/)
  expect(db.read({view:'related',id:b.id,kind:'run'}).records).toMatchObject([{id:a.id}])
})
it('links resumptions without invalidating earlier observations',()=>{
  const a = db.append({request_id:'a',outcome:'interrupted',observation:'disconnected',evidence:['job:81']})
  const b = db.append({request_id:'b',outcome:'observed',prior_run_id:a.id,observation:'still live',evidence:['job:81']})
  expect(db.read({view:'related',id:a.id}).records).toMatchObject([{id:b.id}])
  expect(db.read({view:'related',id:b.id}).records).toMatchObject([{id:a.id,corrected_by:null}])
})
it('paginates newest first even across new writes',()=>{
  const p = db.append(conditions)
  const ids = [1,2,3].map(n=>db.append(sample('run'+n,p.id,n)).id)
  const first = db.read({view:'summary',kind:'run',limit:2})
  expect(first.records?.map(r=>r.id)).toEqual([ids[2],ids[1]])
  db.append(sample('next',p.id,4))
  expect(db.read({view:'summary',kind:'run',cursor:first.next_cursor!,limit:2})).toMatchObject({
    records:[{id:ids[0]}],next_cursor:null
  })
})
it('refuses to replace existing files or open unrelated and newer databases',()=>{
  const other = join(dir,'other')
  expect(()=>openProject(other)).toThrow()
  expect(existsSync(other)).toBe(false)
  writeFileSync(other,'important')
  expect(()=>initialize(other,'other')).toThrow()
  expect(()=>command('backup',path,other)).toThrow()
  expect(readFileSync(other,'utf8')).toBe('important')
  const unrelated = join(dir,'foreign.db')
  new DatabaseSync(unrelated).close()
  expect(()=>openProject(unrelated)).toThrow(/unsupported/)
  const upgraded = new DatabaseSync(path)
  upgraded.exec('PRAGMA user_version=4')
  upgraded.close()
  expect(()=>db.append(conditions)).toThrow(/unsupported/)
  expect(()=>openProject(path)).toThrow(/unsupported/)
  expect(()=>initialize(path,'again')).toThrow()
})
it('backs up a live project, verifies it, and exports an independent readable snapshot',()=>{
  const p = db.append(conditions)
  db.append(sample('a',p.id,0))
  const copy = join(dir,'copy.db')
  command('backup',path,copy)
  db.append(sample('b',p.id,3))
  const lines = command('export',copy).trim().split('\n').map(line=>JSON.parse(line))
  expect(lines).toMatchObject([{project:db.project},{id:p.id},{request_id:'a',value:0}])
  const restored=openProject(copy)
  try {
    expect(restored.append(sample('a',p.id,0)).replayed).toBe(true)
    expect(restored.append(sample('c',p.id,1)).replayed).toBe(false)
  } finally { restored.db.close() }
  expect(()=>db.read({view:'detail',request_id:'c'})).toThrow()
})
it('strictly validates input and treats evidence as data only',()=>{
  expect(protocol.safeParse({...conditions,project:'override'}).success).toBe(false)
  expect(run.safeParse({...sample('a','p',0),evidence:[]}).success).toBe(false)
  expect(run.safeParse({...sample('a','p',0),evidence:['  ']}).success).toBe(false)
  expect(run.safeParse({...sample('a','p',0),command:'exec'}).success).toBe(false)
  const r = db.append({request_id:'a',outcome:'observed',observation:'text',evidence:['not/a/file']})
  expect(db.read({view:'detail',id:r.id}).record.evidence).toEqual(['not/a/file'])
})
it('uses real stdio with two clients, atomic replay and a read-only reconnect',async()=>{
  const [a,b] = await Promise.all([connect(),connect()])
  const signal = new AbortController().signal
  const put = (c:McpCatalog)=>c.actions.get('research_protocol')!.invoke(conditions,signal)
  const parse = (res:{content:unknown[]})=>JSON.parse((res.content[0] as {text:string}).text)
  const receipts = (await Promise.all([put(a),put(b)])).map(parse)
  expect(receipts[0].id).toBe(receipts[1].id)
  expect(receipts.map(x=>x.replayed).sort()).toEqual([false,true])
  const write = a.actions.get('research_run')!
  expect(write.accepts({...sample('x','p',0),project:'other'})).toBe(false)
  expect((await write.invoke({...sample('x','p',0)},signal)).isError).toBe(true)
  const saved = parse(await write.invoke({...sample('x',receipts[0].id,0)},signal))
  const client = await connect('--read-only')
  expect([...client.actions.keys()].sort()).toEqual(['research_compare','research_read'])
  const out = await client.actions.get('research_read')!.invoke({view:'detail',id:saved.id},signal)
  expect(parse(out).record).toMatchObject({value:0})
  expect(db.read({view:'summary'}).records).toHaveLength(2)
},20000)

it('refuses writes in read-only mode even if called outside the advertised catalog',()=>{
  const readOnly = openProject(path,true)
  try {
    expect(()=>readOnly.append(conditions)).toThrow(/read-only/)
    expect(readOnly.read({view:'summary'}).records).toHaveLength(0)
  } finally { readOnly.db.close() }
})

it('rejects ambiguous lookups and absent pages rather than returning unrelated rows',()=>{
  const {id} = db.append(conditions)
  expect(()=>db.read({view:'detail',id,request_id:'p'})).toThrow(/Detail/)
  expect(()=>db.read({view:'related'})).toThrow(/Related/)
  expect(()=>db.read({view:'summary',cursor:'unknown'})).toThrow(/record/)
  expect(()=>db.read({view:'summary',id})).toThrow(/Summary/)
})

it.each(['minimize','maximize'] as const)('pairs only valid shared samples by ID (%s)',direction=>{
  const p=db.append({...conditions,direction})
  const a=db.append(run.parse({...sample('a',p.id,12),cases:[
    {id:'slow',status:'measured',value:2,elapsed_ms:0},{id:'tie',status:'measured',value:5},
    {id:'fail-b',status:'measured',value:9},{id:'a',status:'measured',value:1},
    {id:'fail-a',status:'timeout',reason:'budget'}]}))
  const b=db.append(run.parse({...sample('b',p.id,8),cases:[
    {id:'b',status:'invalid'},{id:'tie',status:'measured',value:5,elapsed_ms:9},
    {id:'slow',status:'measured',value:0,elapsed_ms:20},{id:'fail-b',status:'failed'},
    {id:'fail-a',status:'measured',value:1}]}))
  const query={reference_id:a.id,run_ids:[b.id]}
  expect(db.compare(query).comparisons[0]).not.toHaveProperty('paired')
  expect(db.compare({...query,paired:true}).comparisons[0]).toMatchObject({delta:-4,paired:{
    shared:4,paired:2,ties:1,failed_pairs:2,only_sample:1,only_reference:1,
    reference_failures:1,sample_failures:2,wins:direction==='minimize'?1:0,losses:direction==='minimize'?0:1,
    timing:{paired:1,reference_mean_ms:0,sample_mean_ms:20}}})
  const other=db.append({...conditions,request_id:'p2'})
  const mismatched=db.append(sample('other',other.id,2))
  const unpaired=db.append(sample('no_cases',p.id,3))
  const invalid=db.append({request_id:'bad',outcome:'invalid',observation:'bad',evidence:['log'],protocol_id:p.id})
  expect(db.compare({reference_id:a.id,run_ids:[mismatched.id,unpaired.id,invalid.id],paired:true}).comparisons).toMatchObject([
    {paired:null,reasons:['different_protocol']},{paired:{reason:'missing_cases'}},{paired:null,reasons:['unmeasured']}])
  db.append({...sample('correction',p.id,6),corrects_id:b.id})
  expect(db.compare({...query,paired:true}).comparisons[0]).toMatchObject({paired:null,reasons:['superseded']})
})

it('rejects ambiguous or missing case measurements',()=>{
  const a={id:'first',status:'measured',value:1}
  for(const cases of [[a,a],[{...a,status:'failed'}],[{...a,value:undefined}],[{...a,value:Infinity}],[{...a,elapsed_ms:-1}]]){
    expect(run.safeParse({...sample('q','p',1),cases}).success).toBe(false)
  }
  expect(()=>db.append(run.parse({request_id:'x',outcome:'observed',observation:'x',evidence:['log'],cases:[a]}))).toThrow(/protocol_id/)
})

it('round trips case evidence, provenance and paired metrics across independent MCP clients',async()=>{
  const writer=await connect(),reader=await connect('--read-only')
  const call=async(name:string,args:any,client=writer)=>{
    const result=await client.actions.get(name)!.invoke(args,new AbortController().signal)
    const text=(result.content[0] as {text:string}).text
    expect(result.isError,text).not.toBe(true)
    return JSON.parse(text)
  }
  const base=await call('research_trial',record('combined','bytes1',[3]))
  const other=await call('research_trial',record('combined2','bytes2',[2]))
  expect((await call('research_compare',{reference_id:base.id,run_ids:[other.id],focus:1},reader)).contrasts.by_run[0].gains).toMatchObject([{gain:1}])
  const p=await call('research_protocol',conditions)
  const c=await call('research_candidate',{request_id:'c',label:'first',version_ref:'v1'})
  const c2=await call('research_candidate',{request_id:'c2',label:'second',version_ref:'v2',source_ids:[c.id]})
  const data={...sample('r',p.id,4),candidate_id:c.id,execution:{command:'sample',environment:'host',parameters:'n=1',case_evidence:'metrics.json'},cases:[{id:'x',status:'measured',value:4}]}
  const r=await call('research_run',data)
  expect(await call('research_run',data)).toMatchObject({id:r.id,replayed:true})
  const r2=await call('research_run',{...sample('r2',p.id,2),candidate_id:c2.id,cases:[{id:'x',status:'measured',value:2}]})
  expect((await call('research_read',{view:'detail',id:r.id},reader)).record).toMatchObject(data)
  expect((await call('research_compare',{reference_id:r.id,run_ids:[r2.id],paired:true},reader)).comparisons[0]).toMatchObject({candidate_id:c2.id,paired:{wins:1,paired:1}})
},20000)

const record = (request_id:string, version_ref:string, values:(number|null)[]) => {
  const {request_id:_, ...protocol}=conditions
  return {request_id,candidate:{label:'model',version_ref},protocol,
    measurement:{outcome:'measured' as const,value:5,observation:'trial',evidence:['results.tsv'],
      cases:values.map((value,i)=>value===null
        ?{id:'i'+i,status:'timeout' as const}
        :{id:'i'+i,status:'measured' as const,value})}}
}

it('records and replays an inline protocol, version and measurement atomically via CLI and store',()=>{
  const input=record('first','v1',[1,2,3])
  const data=join(dir,'trial.json')
  writeFileSync(data,JSON.stringify(input))
  const saved=JSON.parse(command('record',path,data))
  expect(saved).toMatchObject({replayed:false})
  expect(db.recordTrial(input)).toEqual({...saved,replayed:true})
  expect(db.recordTrial({...input,protocol:saved.protocol_id})).toEqual({...saved,replayed:true})
  const second=db.recordTrial({...input,request_id:'repeat',measurement:{...input.measurement,prior_run_id:saved.id}})
  expect(second).toMatchObject({candidate_id:saved.candidate_id,protocol_id:saved.protocol_id,replayed:false})
  expect(db.read({view:'summary'}).records).toHaveLength(4)
  expect(()=>db.recordTrial(record('first','v3',[1,2,3]))).toThrow(/request_id/)
  expect(()=>db.recordTrial({...record('bad','v2',[0]),protocol:'missing'})).toThrow()
  expect(()=>db.recordTrial({...record('bad','v2',[0]),protocol:{...input.protocol,split:'other'},
    measurement:{...input.measurement,value:undefined}})).toThrow(/measurement/)
  expect(db.read({view:'summary'}).records).toHaveLength(4)
  const reader=openProject(path,true)
  try{expect(()=>reader.recordTrial(input)).toThrow(/read-only/)}
  finally{reader.db.close()}
})

it('contrasts by stable case ID, bounds examples, counts unique gains only with complete evidence',()=>{
  const base=db.recordTrial(record('base','v1',[5,5,5,5,5,5,5,null]))
  const first=record('one','v2',[1,12,5,3,4,1,0,0])
  first.measurement.cases.reverse()
  const a=db.recordTrial(first)
  const b=db.recordTrial(record('two','v3',[5,1,5,2,7,null]))
  const query={reference_id:base.id,run_ids:[a.id,b.id],focus:1}
  expect(db.compare(query)).toMatchObject({
    comparisons:[{paired:{wins:5,losses:1,failed_pairs:1},reasons:['partial_coverage']},
      {paired:{wins:2,losses:1,failed_pairs:1,only_reference:2}}],
    contrasts:{complete_cases:5,overflow_pairs:0,by_run:[
      {id:a.id,unique_count:2,unique:[{id:'i0',gain:4}],gains:[{id:'i6',gain:5}],regressions:[{id:'i1',gain:-7}]},
      {id:b.id,unique_count:1,unique:[{id:'i1',gain:4}],regressions:[{id:'i4',gain:-2}]}]}
  })
  const one=db.compare({...query,run_ids:[a.id]})
  expect(one.contrasts?.by_run[0]).not.toHaveProperty('unique_count')
  expect(()=>db.compare({...query,run_ids:[a.id,a.id]})).toThrow(/distinct/)
  expect(()=>db.compare({...query,focus:0})).toThrow()
  db.append({...sample('fixed',base.protocol_id,3),corrects_id:a.id,candidate_id:a.candidate_id})
  expect(db.compare(query)).toMatchObject({contrasts:null,comparisons:[{reasons:['superseded']},{}]})
})

it('distinguishes project reports from other live host measurements and excludes corrected repeats',()=>{
  const data=record('r1','v1',[2,4])
  const a=db.recordTrial(data)
  const b=db.recordEvaluation({...data,request_id:'r2'})
  const c=db.recordEvaluation({...data,request_id:'r3',measurement:{...data.measurement,value:4}})
  const query={reference_id:a.id,run_ids:[b.id],focus:2}
  expect(db.compare(query)).toMatchObject({reference:{context:{origin:'reported',version:{version_ref:'v1'},
    other_host_runs:{n:2,minimum:4,maximum:5}}},comparisons:[{gain:0,context:{origin:'host',other_host_runs:{n:1}}}]})
  const spoof={...data,measurement:{...data.measurement,host_evaluation:true}}
  expect(()=>db.recordTrial(spoof)).toThrow()
  expect(()=>db.append({...sample('spoof',a.protocol_id,4),...{host_evaluation:true}})).toThrow()
  db.append({...sample('fix',a.protocol_id,9),corrects_id:c.id,candidate_id:a.candidate_id})
  expect(db.compare(query)).toMatchObject({comparisons:[{context:{other_host_runs:{n:0}}}]})
})

it('respects maximization, refuses cross-protocol contrasts and leaves overflow explicit',()=>{
  const save=(key:string,v:number[])=>{
    const t=record(key,key,v)
    return db.recordTrial({...t,protocol:{...t.protocol,direction:'maximize'}})
  }
  const a=save('a',[1,-1e308]), b=save('b',[3,1e308]),c=db.recordTrial(record('c','other',[1,2]))
  expect(db.compare({reference_id:a.id,run_ids:[b.id],focus:2}).contrasts).toMatchObject({
    complete_cases:2,overflow_pairs:1,by_run:[{gains:[{id:'i0',gain:2}]}]})
  expect(db.compare({reference_id:a.id,run_ids:[c.id],focus:2})).toMatchObject({
    contrasts:null,comparisons:[{delta:null,reasons:['different_protocol']}]})
})
