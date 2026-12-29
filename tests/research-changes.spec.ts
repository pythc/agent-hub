import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog, type JsonObject } from '#roppo-harness'
import { initialize, openProject, type ResearchStore } from '../packages/research-mcp/store.ts'
import { read } from '../packages/research-mcp/schema.ts'

let dir:string, path:string, writer:ResearchStore, reader:ResearchStore
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'research-changes-'))
  path=join(dir,'test.sqlite')
  initialize(path,'synthetic')
  writer=openProject(path)
  reader=openProject(path,true)
})
afterEach(()=>{
  if(reader.db.isOpen)reader.db.close()
  if(writer.db.isOpen)writer.db.close()
  rmSync(dir,{recursive:true,force:true})
})

const changes=(ids:string[],cursor?:string,limit?:number)=>
  reader.read({view:'changes',ids,cursor,limit}).changes!
const detail=(id:string)=>reader.read({view:'detail',id,watch:true})
const setup=()=>{
  const protocol_id=writer.append({request_id:'protocol',metric:'latency',unit:'s',dataset:'d',split:'dev',
    evaluator:'clock',conditions:'one trial',direction:'minimize'}).id
  const measure=(request_id:string,value:number,candidate_id?:string,corrects_id?:string)=>writer.append({
    request_id,protocol_id,outcome:'measured',value,candidate_id,corrects_id,
    observation:'Private untrusted content',evidence:['private.log']
  }).id
  const reference_id=measure('base',10)
  const baseline=writer.append({request_id:'old',label:'baseline',version_ref:'v1',run_ids:[reference_id]}).id
  const candidate_id=writer.append({request_id:'new',label:'new',version_ref:'v2',source_ids:[baseline]}).id
  const run_id=measure('r',8,candidate_id)
  const counter=measure('outlier',13)
  const handoff={candidate_id,run_id,reference_id,counterexample_ids:[counter]}
  const claim=writer.append({request_id:'note',interpretation:'2 s faster',handoff}).id
  return {measure,baseline,claim,counter,handoff,protocol_id}
}

it('allows a reader to subscribe to exactly the returned handoffs and detect a correction outside the newest page',()=>{
  const {measure,claim,handoff}=setup()
  const {candidate_id,run_id,reference_id}=handoff
  const newer=writer.append({request_id:'another',interpretation:'Different observation',
    handoff:{candidate_id,run_id:measure('another-run',9,candidate_id),reference_id}}).id
  const first=reader.read({view:'handoffs',watch:true,limit:1})
  const page=reader.read({view:'handoffs',watch:true,cursor:first.next_cursor!,limit:1})
  expect(first.changeWatch?.ids).toEqual([newer])
  expect(page.changeWatch?.ids).toEqual([claim])
  expect(page.records).toMatchObject([{delta:-2}])
  const {ids,cursor}=page.changeWatch!
  expect(read.safeParse({view:'changes',ids,cursor}).success).toBe(true)
  expect(changes(ids,cursor)).toMatchObject({events:[],cursor,more:false,reset:false})
  measure('noise',9,candidate_id)
  const quiet=changes(ids,cursor)
  expect(quiet).toMatchObject({reset:false,events:[],more:false})
  expect(quiet.cursor).not.toBe(cursor)
  const replacement=measure('fix',12,candidate_id,run_id)
  expect(reader.read({view:'handoffs',limit:1}).records).toEqual(first.records)
  expect(changes([newer],first.changeWatch!.cursor).events).toEqual([])
  const feed=changes(ids,cursor)
  expect(feed).toMatchObject({source:reader.project.id,reset:false,more:false,events:[
    {kind:'run_corrected',id:replacement,replacement,replaced:run_id,affected:[claim]}
  ]})
  expect(changes(ids,quiet.cursor)).toEqual(feed)
  expect(JSON.stringify(feed)).not.toMatch(/private.log|Private untrusted content|2 s faster/)
  expect(reader.read({view:'handoffs',watch:true,id:claim})).not.toHaveProperty('changeWatch')
  expect(reader.read({view:'handoffs',id:claim}).records).toMatchObject([{delta:null,corrected_evidence:[{corrected_by:replacement}]}])
  const revised=writer.append({request_id:'revised',interpretation:'2 s slower',supersedes_id:claim,
    handoff:{...handoff,run_id:replacement}}).id
  expect(changes(ids,feed.cursor).events).toEqual([
    {kind:'note_revised',id:revised,replacement:revised,replaced:claim,affected:[claim]}
  ])
  expect(reader.read({view:'handoffs',watch:true,id:revised})).toMatchObject({records:[{delta:2}],changeWatch:{ids:[revised]}})
})

it('follows both link directions, note and correction chains with stable pagination across restart and unrelated writes',()=>{
  const {baseline,claim,handoff,counter,measure}=setup()
  const {candidate_id,run_id,reference_id}=handoff
  const plain=writer.append({request_id:'plain',interpretation:'seed',evidence_ids:[run_id]}).id
  const ids=[baseline,claim,run_id,candidate_id,plain]
  const initial=changes(ids)
  expect(initial).toMatchObject({reset:true,more:false,events:[]})
  const b=measure('fix-base',13,baseline,reference_id)
  const c=measure('fix-1',14,candidate_id,run_id)
  const d=measure('fix-2',15,candidate_id,c)
  const e=measure('fix-outlier',16,undefined,counter)
  const page=changes(ids,initial.cursor,1)
  expect(page).toMatchObject({reset:false,more:true,events:[{id:b,affected:[baseline,claim].sort()}]})
  expect(changes(ids.toReversed(),initial.cursor,1)).toEqual(page)
  reader.db.close()
  reader=openProject(path,true)
  const f=writer.append({request_id:'rev1',interpretation:'revision',evidence_ids:[d],supersedes_id:plain}).id
  const g=writer.append({request_id:'rev2',interpretation:'another',evidence_ids:[d],supersedes_id:f}).id
  const next=changes(ids,page.cursor,2)
  const matched=[claim,run_id,candidate_id,plain].sort()
  expect(next).toMatchObject({reset:false,more:true,events:[
    {id:c,affected:matched,replaced:run_id},{id:d,affected:matched,replaced:c}
  ]})
  const last=changes(ids,next.cursor,3)
  expect(last).toMatchObject({reset:false,more:false,events:[
    {id:e,affected:[claim]},{id:f,affected:[plain]},{id:g,affected:[plain],replaced:f}
  ]})
  expect(changes(ids,last.cursor)).toMatchObject({events:[],cursor:last.cursor,reset:false})
  expect(changes(ids).events).toEqual([...page.events,...next.events,...last.events])
  expect(changes([c]).events.map(row=>row.id)).toEqual([d])
  const firstResetPage=changes([plain],undefined,1)
  expect(firstResetPage).toMatchObject({reset:true,more:true,events:[{id:c}]})
  expect(changes([plain],firstResetPage.cursor,1)).toMatchObject({reset:false,more:true,events:[{id:d}]})
  expect(detail(plain)).not.toHaveProperty('changeWatch')
})

it('does not subscribe stale or unrequested rows and does not change legacy results',()=>{
  const {handoff,measure,claim,protocol_id}=setup()
  const {run_id,reference_id}=handoff
  const query={reference_id,run_ids:[run_id]}
  const legacy=reader.compare(query)
  const current=reader.compare({...query,watch:true})
  expect(current.changeWatch?.ids).toEqual([run_id,reference_id].sort())
  expect(legacy).not.toHaveProperty('changeWatch')
  const {changeWatch,...comparison}=current
  expect(legacy).toEqual(comparison)
  expect(reader.read({view:'detail',request_id:'note',watch:true}).changeWatch?.ids).toEqual([claim])
  expect(detail(protocol_id)).not.toHaveProperty('changeWatch')
  expect(detail(handoff.candidate_id).changeWatch?.ids).toEqual([handoff.candidate_id])
  expect(reader.read({view:'detail',id:claim})).not.toHaveProperty('changeWatch')
  const replacement=measure('fix',20,undefined,run_id)
  expect(detail(run_id)).not.toHaveProperty('changeWatch')
  expect(detail(claim)).not.toHaveProperty('changeWatch')
  expect(changes(changeWatch!.ids,changeWatch!.cursor).events).toMatchObject([{id:replacement,affected:[run_id]}])
  expect(reader.compare({...query,watch:true})).toMatchObject({changeWatch:{ids:[reference_id]},comparisons:[{delta:null}]})
  expect(reader.read({view:'handoffs',watch:true})).not.toHaveProperty('changeWatch')
})

it('resets an expired or forked cursor and rejects foreign project positions, duplicate IDs and incompatible filters',()=>{
  const {measure,claim,handoff,protocol_id}=setup()
  const {run_id}=handoff
  const checkpoint=changes([claim])
  const clone=join(dir,'copy.sqlite')
  copyFileSync(path,clone)
  const fix=measure('fix',30,undefined,run_id)
  const processed=changes([claim],checkpoint.cursor)
  expect(changes([claim],processed.cursor.replace(/\.\d+\./,'.999999.'))).toMatchObject({reset:true,events:[{id:fix}]})
  expect(changes([run_id],processed.cursor)).toMatchObject({reset:true,events:[{id:fix}]})
  const branch=openProject(clone)
  try{
    const other=branch.append({request_id:'different',outcome:'invalid',observation:'bad instrument',
      evidence:['log'],corrects_id:run_id}).id
    expect(branch.read({view:'changes',ids:[claim],cursor:processed.cursor}).changes)
      .toMatchObject({reset:true,events:[{id:other}]})
  }finally{branch.db.close()}
  expect(()=>changes([claim],processed.cursor.replace(reader.project.id,'another-project'))).toThrow(/different project/)
  expect(()=>changes(['unknown'])).toThrow(/project/)
  expect(()=>changes([protocol_id])).toThrow(/project/)
  expect(()=>changes([])).toThrow(/distinct/)
  expect(()=>changes([run_id,run_id])).toThrow(/distinct/)
  expect(()=>reader.read({view:'detail',id:run_id,ids:[claim]})).toThrow(/ids/)
  expect(()=>reader.read({view:'related',id:run_id,watch:true})).toThrow(/watch/)
  expect(()=>reader.read({view:'changes',id:run_id,ids:[claim]})).toThrow(/Changes/)
  const many=Array.from({length:64},(_,i)=>measure('trial-'+i,i))
  expect(changes(many)).toMatchObject({reset:true,events:[]})
  expect(read.safeParse({view:'changes',ids:many.concat(run_id)}).success).toBe(false)
})

it('lets a read-only MCP client replay a change from a watch cursor without registering any server-side state',async()=>{
  const {handoff,claim,measure}=setup()
  const cli=fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
  const client=await openMcpCatalog({transport:{kind:'stdio',command:process.execPath,
    args:[cli,'serve',path,'--read-only']},allowTools:['research_read','research_compare','research_run']})
  const call=async(input:JsonObject)=>{
    const result=await client.actions.get('research_read')!.invoke(input,new AbortController().signal)
    const text=(result.content[0] as {text:string}).text
    expect(result.isError,text).not.toBe(true)
    return JSON.parse(text)
  }
  try{
    expect(client.actions.has('research_run')).toBe(false)
    const {changeWatch}=await call({view:'handoffs',watch:true})
    expect(changeWatch.ids).toEqual([claim])
    const replacement=measure('correct',15,handoff.candidate_id,handoff.run_id)
    const page=await call({view:'changes',ids:changeWatch.ids,cursor:changeWatch.cursor})
    expect(page).toEqual({project:reader.project,changes:changes(changeWatch.ids,changeWatch.cursor)})
    expect(page.changes.events[0]).toMatchObject({id:replacement,affected:[claim]})
    expect(reader.read({view:'summary'}).records).toHaveLength(8)
  }finally{await client.close()}
},20000)
