import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openMcpCatalog, WorkspaceManager } from '#roppo-harness'
import { initialize, openProject, upgrade, type ResearchStore } from '../packages/research-mcp/store.ts'
import { candidate, restore } from '../packages/research-mcp/schema.ts'
import { makeManifest, stage, verify, restoreFiles } from '../packages/research-mcp/artifacts.ts'
import { stageSubmitted } from '../packages/research-mcp/workspace.ts'

const cli = fileURLToPath(new URL('../packages/research-mcp/cli.ts',import.meta.url))
const cmd = (...args:string[])=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8',stdio:'pipe'})
const base = {label:'base',version_ref:'v1',request_id:'candidate-a'}
const entries = ['code=train.py','weights=model/w.bin','predictions=out.csv','config=empty']
let dir:string, src:string, target:string, path:string, store:ResearchStore
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'rs-archive-'))
  path=join(dir,'lab.sqlite')
  src=join(dir,'source')
  target=join(dir,'dest')
  mkdirSync(join(src,'model'),{recursive:true})
  mkdirSync(target)
  writeFileSync(join(src,'train.py'),'print(1)\n')
  writeFileSync(join(src,'model/w.bin'),Buffer.from([0,1,254,255]))
  writeFileSync(join(src,'out.csv'),'id,value\r\nA,1\r\n')
  writeFileSync(join(src,'empty'),'')
  initialize(path,'fixture')
  store=openProject(path)
})
afterEach(()=>{
  if (store.db.isOpen) store.db.close()
  rmSync(dir,{recursive:true,force:true})
})
function setup() {
  const manifest=makeManifest(src,'v1',entries)
  const shot=stage(store,src,manifest)
  const c=store.append({...base,snapshot_id:shot.id})
  return {manifest,shot,c,request:{request_id:'restore1',candidate_id:c.id}}
}

it('restores binary chunks, nested paths and empty files after deleting the source',()=>{
  const weight=Buffer.alloc(2*1024*1024+23,33)
  weight[weight.length-1]=0
  writeFileSync(join(src,'model/w.bin'),weight)
  const {request,manifest}=setup()
  rmSync(src,{recursive:true})
  const r=restoreFiles(store,target,request)
  expect(r.verified).toBe(4)
  expect(readFileSync(join(r.directory,'model/w.bin')).equals(weight)).toBe(true)
  expect(readFileSync(join(r.directory,'empty'))).toHaveLength(0)
  expect(verify(r.directory,manifest).verified).toBe(4)
  expect(restoreFiles(store,target,{candidate_id:request.candidate_id,request_id:'restore1'})).toEqual({...r,replayed:true})
})
it('keeps versions side by side and never replaces a previous delivery',()=>{
  const {request}=setup()
  writeFileSync(join(src,'out.csv'),'changed')
  const shot=stage(store,src,makeManifest(src,'v2',entries))
  const other=store.append({label:'second',version_ref:'v2',request_id:'B',snapshot_id:shot.id})
  const first=restoreFiles(store,target,request)
  expect(()=>restoreFiles(store,target,{...request,candidate_id:other.id})).toThrow(/Conflicting/)
  const second=restoreFiles(store,target,{request_id:'second',candidate_id:other.id})
  expect(readFileSync(join(second.directory,'out.csv'),'utf8')).toBe('changed')
  expect(readFileSync(join(first.directory,'out.csv'),'utf8')).toBe('id,value\r\nA,1\r\n')
})
it('does not treat extra or changed files as a valid replay',()=>{
  const {request}=setup()
  const {directory}=restoreFiles(store,target,request)
  const extra=join(directory,'extra')
  writeFileSync(extra,'keep me')
  expect(()=>restoreFiles(store,target,request)).toThrow(/Unexpected files/)
  expect(readFileSync(extra,'utf8')).toBe('keep me')
  unlinkSync(extra)
  writeFileSync(join(directory,'out.csv'),'user edit')
  expect(()=>restoreFiles(store,target,request)).toThrow(/integrity/)
  expect(readFileSync(join(directory,'out.csv'),'utf8')).toBe('user edit')
})
it('keeps many-to-one source links and never fabricates files for a reference',()=>{
  const a=store.append(base)
  const b=store.append({...base,label:'B',request_id:'B'})
  const combo=store.append({...base,request_id:'both',source_ids:[a.id,b.id],artifacts:['output.csv']})
  expect(store.read({view:'related',id:combo.id}).records?.map(x=>x.id)).toEqual([b.id,a.id])
  expect(store.read({view:'related',id:a.id}).records?.[0]?.id).toBe(combo.id)
  expect(()=>restoreFiles(store,target,{request_id:'none',candidate_id:combo.id})).toThrow(/References only/)
  expect(readdirSync(target)).toHaveLength(0)
  expect(()=>store.append({...base,request_id:'dup',source_ids:[a.id,a.id]})).toThrow(/Duplicate/)
})
it('links both historical and new runs, prevents reassignment and retains the links in comparisons',()=>{
  const {id}=store.append({request_id:'p',dataset:'v',split:'dev',evaluator:'e',metric:'m',direction:'maximize',unit:'u',conditions:'c'})
  const data={request_id:'r',outcome:'measured' as const,value:0,protocol_id:id,observation:'ok',evidence:['a']}
  const before=store.append(data)
  const c=store.append({...base,run_ids:[before.id]})
  const after=store.append({...data,request_id:'r2',candidate_id:c.id})
  expect(store.read({view:'detail',id:before.id}).record.candidate_id).toBe(c.id)
  expect(store.read({view:'related',id:c.id,kind:'run'}).records).toHaveLength(2)
  expect(store.compare({reference_id:before.id,run_ids:[after.id]})).toMatchObject({
    reference:{candidate_id:c.id},comparisons:[{candidate_id:c.id,delta:0}]
  })
  expect(()=>store.append({...base,request_id:'no',run_ids:[after.id]})).toThrow(/already linked/)
  expect(()=>store.append({...data,request_id:'wrong',candidate_id:id})).toThrow(/candidate/)
})
it('pins snapshot version and change set and rejects cross-project IDs',()=>{
  const manifest={...makeManifest(src,'v1',entries),change_set_id:'change'}
  const shot=stage(store,src,manifest)
  const input={...base,snapshot_id:shot.id,change_set_id:'change'}
  expect(()=>store.append({...input,version_ref:'not-v1'})).toThrow(/version/)
  expect(()=>store.append({...input,change_set_id:'other'})).toThrow(/change set/)
  const c=store.append(input)
  expect(store.read({view:'related',id:shot.id}).records?.[0]?.id).toEqual(c.id)
  const file=join(dir,'second.sqlite')
  initialize(file,'other')
  const other=openProject(file)
  try { expect(()=>other.append(input)).toThrow(/snapshot/) } finally { other.db.close() }
})
it('rolls back failed imports and only replays committed snapshots',()=>{
  const manifest=makeManifest(src,'v1',entries)
  const file=join(src,'out.csv')
  const original=readFileSync(file)
  unlinkSync(file)
  expect(()=>stage(store,src,manifest)).toThrow()
  writeFileSync(file,'id,value\r\nA,2\r\n')
  expect(()=>stage(store,src,manifest)).toThrow(/integrity/)
  expect(store.db.prepare('SELECT count(*) AS n FROM chunks').get()?.n).toBe(0)
  expect(store.read({view:'summary'}).records).toHaveLength(0)
  writeFileSync(file,original)
  const receipt=stage(store,src,manifest)
  expect(stage(store,src,manifest)).toEqual({...receipt,replayed:true})
})
it('fails closed if the archived bytes or file list have been damaged',()=>{
  const {request}=setup()
  store.db.exec('DELETE FROM chunks WHERE file=1')
  expect(()=>restoreFiles(store,target,request)).toThrow(/integrity/)
  expect(readdirSync(target)).toHaveLength(0)
})
it('rejects unsafe paths, duplicate files, special links and arbitrary MCP path inputs',()=>{
  for (const p of ['../escape','/absolute','x\\..\\z','d//a','.git/config','./file','D:/test']) {
    expect(()=>makeManifest(src,'v1',['code='+p])).toThrow()
  }
  expect(()=>makeManifest(src,'v1',['code=train.py','other=train.py'])).toThrow(/Duplicate/)
  symlinkSync(join(src,'model'),join(src,'alias'))
  expect(()=>makeManifest(src,'v1',['weights=alias/w.bin'])).toThrow()
  linkSync(join(src,'train.py'),join(src,'linked'))
  expect(()=>makeManifest(src,'v1',['code=linked'])).toThrow()
  expect(candidate.safeParse({...base,cwd:src}).success).toBe(false)
  expect(restore.safeParse({request_id:'r',candidate_id:'c',path:target}).success).toBe(false)
})
it('copies and upgrades a v1 file once, preserving old rows, keys and rollback path',async()=>{
  const old=join(dir,'v1'), next=join(dir,'v2')
  const legacy=new DatabaseSync(old)
  legacy.exec(`PRAGMA application_id=0x52504c42; PRAGMA user_version=1;
    CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
    INSERT INTO project VALUES('legacy','research');
    CREATE TABLE records (seq INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,kind TEXT NOT NULL,
      request_id TEXT UNIQUE NOT NULL,recorded_at TEXT NOT NULL,payload TEXT NOT NULL,
      protocol_id TEXT REFERENCES records(id),previous_id TEXT REFERENCES records(id),
      prior_run_id TEXT REFERENCES records(id),corrects_id TEXT UNIQUE REFERENCES records(id)) STRICT;
    CREATE INDEX protocol_runs ON records(protocol_id,seq);
    CREATE INDEX versions ON records(previous_id,seq);
    CREATE INDEX attempts ON records(prior_run_id,seq);`)
  const payload={request_id:'a',outcome:'observed' as const,observation:'original',evidence:['x']}
  legacy.prepare("INSERT INTO records VALUES(1,'R1','run','a','then',?,NULL,NULL,NULL,NULL)").run(JSON.stringify(payload))
  legacy.close()
  const bytes=readFileSync(old)
  expect(()=>openProject(old)).toThrow(/unsupported/)
  await upgrade(old,next)
  expect(readFileSync(old).equals(bytes)).toBe(true)
  await expect(upgrade(old,next)).rejects.toThrow()
  const migrated=openProject(next)
  try {
    expect(migrated.append(payload)).toMatchObject({id:'R1',replayed:true})
    expect(migrated.append({...base,run_ids:['R1']}).replayed).toBe(false)
  } finally { migrated.db.close() }
  await expect(upgrade(next,join(dir,'again'))).rejects.toThrow(/unsupported/)
})
it('backs up bytes with the project and verifies the recovered CLI export',()=>{
  const manifest=join(dir,'manifest.json'), backup=join(dir,'backup.db')
  writeFileSync(manifest,cmd('manifest',src,'v1',...entries))
  const shot=JSON.parse(cmd('stage',path,src,manifest))
  const c=store.append({...base,snapshot_id:shot.id})
  cmd('backup',path,backup)
  rmSync(src,{recursive:true})
  const output=JSON.parse(cmd('restore',backup,c.id,target,'once'))
  expect(JSON.parse(cmd('verify',backup,c.id,output.directory)).verified).toBe(4)
  expect(()=>cmd('restore',backup,c.id,target,'once','overwrite')).toThrow()
},20000)
it('only exposes delivery by explicit opt-in and restores over real stdio',async()=>{
  const {request}=setup()
  for (const extra of [[],['--read-only'],['--restore-root',target]]) {
    const client=await openMcpCatalog({transport:{kind:'stdio',command:process.execPath,args:[cli,'serve',path,...extra]},
      allowTools:['research_restore','research_candidate','research_read']})
    try {
      expect(client.actions.has('research_candidate')).toBe(extra[0]!=='--read-only')
      const deliver=client.actions.get('research_restore')
      expect(!!deliver).toBe(extra[0]==='--restore-root')
      if (deliver) {
        const response=await deliver.invoke(request,new AbortController().signal)
        expect(response.isError).not.toBe(true)
        expect(readdirSync(target)).toHaveLength(1)
      }
    } finally { await client.close() }
  }
},20000)
it('archives a pinned Roppo submission even if the live workspace changes',async()=>{
  const manager=new WorkspaceManager(join(dir,'host'),async(cwd,dest)=>cpSync(cwd,dest,{recursive:true}))
  const signal=new AbortController().signal
  const root=await manager.allocate('test',src,src,signal)
  const child=await manager.fork('test',randomUUID(),root.checkpoint,signal)
  writeFileSync(join(child.cwd,'out.csv'),'submitted')
  const saved=await manager.submit('test',child.id,signal)
  writeFileSync(join(child.cwd,'out.csv'),'later')
  const source={session:'test',changeSetId:child.id,checkpoint:saved.submitted!,request_id:'s',label:'model',entries}
  await expect(stageSubmitted(store,manager,{...source,checkpoint:'stale'},signal)).rejects.toThrow(/checkpoint/)
  const shot=await stageSubmitted(store,manager,source,signal)
  const c=store.append({...base,version_ref:source.checkpoint,change_set_id:child.id,snapshot_id:shot.id})
  const {directory}=restoreFiles(store,target,{candidate_id:c.id,request_id:'deliver'})
  expect(readFileSync(join(directory,'out.csv'),'utf8')).toBe('submitted')
},20000)

it('refuses an unfinished delivery and leaves it intact for inspection',()=>{
  const {request}=setup()
  const {directory}=restoreFiles(store,target,request)
  unlinkSync(join(directory,'..','receipt.json'))
  expect(()=>restoreFiles(store,target,request)).toThrow(/verified|incomplete/)
  const retry=restoreFiles(store,target,{...request,request_id:'new-key'})
  expect(retry.directory).not.toBe(directory)
  expect(readFileSync(join(directory,'out.csv'))).toEqual(readFileSync(join(src,'out.csv')))
})

it('verifies delivered predictions against the selected version, not just the size',()=>{
  const {request}=setup()
  const {directory}=restoreFiles(store,target,request)
  const predictions=join(directory,'out.csv')
  writeFileSync(predictions,'id,value\r\nA,2\r\n')
  expect(()=>cmd('verify',path,request.candidate_id,directory)).toThrow(/integrity mismatch/)
  unlinkSync(predictions)
  expect(()=>cmd('verify',path,request.candidate_id,directory)).toThrow()
},20000)
