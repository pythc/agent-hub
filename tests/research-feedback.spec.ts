import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog } from '#roppo-harness'
import { initialize, openProject, upgrade, type ResearchStore } from '../packages/research-mcp/store.ts'
import { idea, note } from '../packages/research-mcp/schema.ts'
import { makeManifest, stage, restoreFiles } from '../packages/research-mcp/artifacts.ts'
import { parseTeamTemplate, teamPrompt } from '../src/direct-team-template.ts'
import { CapabilityLibrary } from '../src/capability-library.ts'
import { skillText } from '../src/capability-data.ts'
import type { Runtime } from '../src/runtime.ts'

let dir:string, path:string, db:ResearchStore
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'research-feedback-'))
  path=join(dir,'study.db')
  initialize(path,'feedback')
  db=openProject(path)
})
afterEach(()=>{
  if(db.db.isOpen) db.db.close()
  rmSync(dir,{recursive:true,force:true})
})

const question={request_id:'q',statement:'Is the difference reproducible?'}
const result={request_id:'r',observation:'no change',outcome:'observed' as const,evidence:['table.csv']}
const finding=(id:string)=>({request_id:'n',interpretation:'No gain on this split.',evidence_ids:[id]})
const detail=(id:string)=>db.read({view:'detail',id}).record
const related=(id:string)=>db.read({view:'related',id}).records?.map(x=>x.id)

it('keeps question branches separate from versions, retries, and evidence links',()=>{
  const q=db.append(question).id
  const child=db.append({...question,request_id:'followup',parent_id:q}).id
  const candidate=db.append({request_id:'v',label:'baseline',version_ref:'v1'}).id
  const first=db.append({...result,idea_id:child,candidate_id:candidate}).id
  const retry=db.append({...result,request_id:'rr',prior_run_id:first,idea_id:child}).id
  const n=db.append({...finding(first),idea_id:q,evidence_ids:[first,retry,candidate]}).id
  expect(related(q)).toEqual([n,child])
  expect(related(child)).toEqual([retry,first,q])
  expect(related(first)).toEqual([n,retry,candidate,child])
  expect(related(n)).toEqual([retry,first,candidate,q])
  expect(related(candidate)).toEqual([n,first])
  const filter={view:'related' as const,kind:'run' as const,id:child,limit:1}
  const page=db.read(filter)
  expect(page.records).toMatchObject([{id:retry,idea_id:child}])
  expect(db.read({...filter,cursor:page.next_cursor!}).records).toMatchObject([{id:first}])
  expect(detail(q)).toMatchObject(question)
})

it('flags corrected measurements without silently editing the note or selecting a winner',()=>{
  const protocol_id=db.append({request_id:'p',metric:'loss',unit:'u',dataset:'d',split:'s',evaluator:'v1',
    conditions:'fixed',direction:'minimize'}).id
  const original={...result,protocol_id,outcome:'measured' as const,value:0}
  const r=db.append(original).id
  const data={...finding(r),limits:'one trial'}
  const first=db.append(data)
  expect(detail(first.id).corrected_evidence).toEqual([])
  const fix=db.append({...original,value:3,request_id:'fix',corrects_id:r}).id
  db.db.close()
  db=openProject(path)
  const changes=[{id:r,corrected_by:fix}]
  expect(detail(first.id)).toMatchObject({...data,corrected_evidence:changes,superseded_by:null})
  expect(db.read({view:'summary',kind:'note'}).records).toMatchObject([{corrected_evidence:changes}])
  expect(db.read({view:'related',id:r,kind:'note'}).records).toMatchObject([{corrected_evidence:changes}])
  expect(db.append(data)).toEqual({...first,replayed:true})
  expect(detail(r).value).toBe(0)
  const revised={...finding(fix),request_id:'rev',interpretation:'gain not supported',supersedes_id:first.id}
  const n=db.append(revised)
  expect(detail(first.id)).toMatchObject({...data,superseded_by:n.id})
  expect(detail(n.id)).toMatchObject({...revised,corrected_evidence:[]})
  expect(related(n.id)).toEqual([fix,first.id])
  expect(db.append(revised)).toEqual({...n,replayed:true})
  expect(()=>db.append({...revised,request_id:'stale'})).toThrow(/already revised/)
  const other=db.append({...finding(r),request_id:'independent'}).id
  expect(detail(other).superseded_by).toBeNull()
  expect(db.append({...revised,request_id:'later',supersedes_id:n.id}).replayed).toBe(false)
})

it('rejects invalid, duplicate, wrong-kind or cross-project references before committing',()=>{
  const q=db.append(question).id
  const r=db.append(result).id
  const n=db.append({...finding(r),idea_id:q}).id
  const second=join(dir,'other.db')
  initialize(second,'other')
  const other=openProject(second)
  try {
    expect(()=>other.append({...question,parent_id:q})).toThrow(/idea/)
    expect(()=>other.append(finding(r))).toThrow(/record/)
  } finally { other.db.close() }
  expect(idea.safeParse({...question,statement:'  '} ).success).toBe(false)
  expect(note.safeParse({...finding(r),evidence_ids:[]}).success).toBe(false)
  expect(note.safeParse({...finding(r),score:1}).success).toBe(false)
  for(const data of [
    {...question,parent_id:r},{...result,idea_id:n},finding(q),finding(n),{...finding(r),evidence_ids:[]},
    {...finding(r),idea_id:r},{...finding(r),evidence_ids:[r,r]},
    {...finding(r),supersedes_id:n},{...finding(r),supersedes_id:q},
    {...finding(r),idea_id:q,evidence_ids:[r,'absent']}
  ]) expect(()=>db.append({...data,request_id:'fail'})).toThrow()
  expect(db.read({view:'summary'}).records).toHaveLength(3)
  expect(db.append({...finding(r),request_id:'fail'}).replayed).toBe(false)
})

it('preserves v2 chunks and links and can still add snapshots after upgrading a copy',async()=>{
  writeFileSync(join(dir,'pred.csv'),'a,3')
  const shot=stage(db,dir,makeManifest(dir,'v1',['predictions=pred.csv']))
  const r=db.append(result).id
  const c=db.append({request_id:'c',label:'C',version_ref:'v1',snapshot_id:shot.id,run_ids:[r]}).id
  // Only v2 record and link types have been used. Remove the v3-only index.
  db.db.exec('DROP INDEX one_revision_per_note; PRAGMA user_version=2')
  db.db.close()
  const old=readFileSync(path)
  const next=join(dir,'v3')
  await upgrade(path,next)
  expect(readFileSync(path)).toEqual(old)
  db=openProject(next)
  expect(detail(r).candidate_id).toBe(c)
  expect(related(c)).toEqual([r,shot.id])
  expect(db.db.prepare('PRAGMA foreign_key_list(chunks)').get()?.table).toBe('records')
  const out=restoreFiles(db,dir,{candidate_id:c,request_id:'retrieve'})
  expect(readFileSync(join(out.directory,'pred.csv'),'utf8')).toBe('a,3')
  const newShot=stage(db,dir,makeManifest(dir,'v2',['predictions=pred.csv']))
  expect(db.append(finding(newShot.id)).replayed).toBe(false)
  expect(db.db.prepare('PRAGMA foreign_key_check').get()).toBeUndefined()
  expect(()=>openProject(path)).toThrow(/upgrade/)
})

it('rejects a broken migration and leaves the source and version untouched',async()=>{
  db.db.exec("PRAGMA foreign_keys=OFF; DROP INDEX one_revision_per_note; PRAGMA user_version=2; INSERT INTO links VALUES('r','c','candidate')")
  db.db.close()
  const before=readFileSync(path)
  const next=join(dir,'attempt')
  await expect(upgrade(path,next)).rejects.toThrow(/Invalid migrated/)
  expect(readFileSync(path)).toEqual(before)
  const copy=new DatabaseSync(next,{readOnly:true})
  try { expect(copy.prepare('PRAGMA user_version').get()?.user_version).toBe(2) }
  finally { copy.close() }
})

it('keeps one revision under competing stdio writers and permits read-only discovery',async()=>{
  const signal=new AbortController().signal
  const cli=fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
  const connect=(...flags:string[])=>openMcpCatalog({transport:{kind:'stdio',command:process.execPath,
    args:[cli,'serve',path,...flags]},allowTools:['research_read','research_idea','research_note']})
  const clients=await Promise.all([connect(),connect(),connect('--read-only')])
  const [a,b,ro]=clients
  const parse=(res:{content:unknown[]})=>JSON.parse((res.content[0] as {text:string}).text)
  try {
    expect([...ro!.actions.keys()]).toEqual(['research_read'])
    const q=parse(await a!.actions.get('research_idea')!.invoke(question,signal)).id
    const r=db.append({...result,idea_id:q}).id
    const data={...finding(r),idea_id:q}
    const supersedes_id=parse(await b!.actions.get('research_note')!.invoke(data,signal)).id
    const replies=await Promise.all([a!,b!].map((client,i)=>client.actions.get('research_note')!.invoke(
      {...data,request_id:'rev-'+i,interpretation:'revision '+i,supersedes_id},signal)))
    expect(replies.filter(res=>res.isError)).toHaveLength(1)
    const current=parse(replies.find(res=>!res.isError)!).id
    const out=await ro!.actions.get('research_read')!.invoke({view:'related',kind:'note',id:q},signal)
    expect(parse(out).records).toMatchObject([{id:current,supersedes_id},{id:supersedes_id,superseded_by:current}])
  } finally { await Promise.all(clients.map(c=>c.close())) }
},20000)

it('loads both role skills in the optional team without requiring MCP, models, stages or approval gates',async()=>{
  const example=(s:string)=>fileURLToPath(new URL('../examples/'+s,import.meta.url))
  const team=parseTeamTemplate(readFileSync(example('teams/roppo-research-exploration.yaml'),'utf8'))
  const skills:Record<string,string>={}
  for (const key of ['roppo-research-explore','roppo-research-check']) {
    const content=skillText(example('skills/'+key+'/SKILL.md'))
    expect(content).toContain('name: '+key)
    skills[key]=content!
  }
  const host={config:{prompts:{skills}}} as Runtime
  const lib=new CapabilityLibrary()
  expect(team.root.skills).toEqual(['roppo-research-explore'])
  expect(team.root.children.find(x=>x.id==='research-checker')?.skills).toEqual(['roppo-research-check'])
  for(const node of [team.root,...team.root.children]){
    expect([node.model,node.backendId,node.stages,node.validator,node.tools]).toEqual(Array(5).fill(undefined))
    expect(teamPrompt(node,undefined)).not.toContain('Required stages')
    for(const key of node.skills??[]){
      const skill=await lib.roleSkill(host,'',undefined,key)
      expect(skill?.instructions).toBe(skills[key])
    }
  }
})
