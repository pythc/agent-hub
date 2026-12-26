import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.ts'
import { projectTasks } from '../src/project-tasks.ts'

const cleanup:(()=>void)[]=[]
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close()})
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'roppo-project-tasks-'))
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
  const open=()=>{
    const store=new Store(join(dir,'state.sqlite'))
    cleanup.push(()=>store.close())
    return store
  }
  const first=open(), second=open()
  const agent=(store:Store,actor:string,key='study')=>(input:object):any=>
    projectTasks(store,{key,actor,reviewer:false},input)
  return {first,a:agent(first,'alice'),b:agent(second,'bob'),other:agent(second,'alice','elsewhere'),
    reopen:()=>agent(open(),'bob')}
}

it('persists both sides of a revision race and forks the pinned proposal after a restart',()=>{
  const {a,b,reopen}=fixture()
  const {id}=a({action:'task_create',title:'Review',status:'open',links:['problem:12','protocol:3']})
  const base=b({action:'task_read',id})
  const winner=a({action:'task_update',id,revision:base.revision,links:['candidate:1'],status:'review'})
  const loser={action:'task_update',id,revision:base.revision,links:['candidate:2'],body:'Needs replication'}
  const conflict=b(loser)
  expect(winner.revision).toBe(2)
  expect(conflict).toMatchObject({revision:2,baseRevision:1,fields:['links'],changed:{
    links:{actor:'alice',revision:2,value:['candidate:1']},status:{actor:'alice',value:'review',revision:2}
  }})
  expect(b(loser).conflict).toBe(conflict.conflict)
  const restored=reopen()
  expect(restored({action:'task_read',id,conflict:conflict.conflict})).toMatchObject({
    actor:'bob',edited:['body','links'],proposed:{title:'Review',links:['candidate:2'],body:'Needs replication',status:'open'}
  })
  a({action:'task_update',id,revision:2,title:'Final'})
  const fork=restored({action:'task_fork',id,conflict:conflict.conflict})
  expect(fork).toMatchObject({actor:'bob',revision:1,title:'Review',from:{id,revision:1,conflict:conflict.conflict}})
  expect(a({action:'task_read',id:fork.id})).toMatchObject({status:'open',links:['candidate:2'],body:'Needs replication'})
  expect(a({action:'task_read',id})).toMatchObject({revision:3,title:'Final',links:['candidate:1']})
  expect(a({action:'task_read',id,revision:1})).toEqual(base)
  const history=a({action:'task_history',id,limit:2})
  expect(history.items.map((x:{revision:number})=>x.revision)).toEqual([1,2])
  expect(a({action:'task_history',id,offset:history.nextOffset}).items)
    .toMatchObject([{actor:'bob',conflict:conflict.conflict},{actor:'alice',revision:3}])
})

it('isolates projects, rejects impersonation, detects cycles and never treats assignees as grants',()=>{
  const {a,b,other}=fixture()
  const {id}=a({action:'task_create',title:'Root',assignee:'alice'})
  const child=b({action:'task_create',title:'Review',parent:id})
  const third=a({action:'task_create',title:'Parallel review',parent:id})
  expect(b({action:'task_update',id,revision:1,status:'done'})).toMatchObject({actor:'bob',assignee:'alice'})
  expect(()=>a({action:'task_update',id,revision:2,parent:child.id})).toThrow(/cycle/)
  expect(()=>a({action:'task_update',id,revision:2,parent:id})).toThrow(/cycle/)
  expect(a({action:'task_read',id}).revision).toBe(2)
  expect(a({action:'task_update',id:child.id,revision:1,parent:null})).toMatchObject({parent:null})
  expect(a({action:'task_read',id:third.id}).parent).toBe(id)
  const conflict=b({action:'task_update',id,revision:1,status:'blocked'}).conflict
  for(const input of [{action:'task_read',id},{action:'task_read',id,revision:1},{action:'task_read',id,conflict},
    {action:'task_update',id,revision:2,body:'edit'},{action:'task_history',id},{action:'task_fork',id,conflict},
    {action:'task_create',title:'Foreign',parent:id}]){
    expect(()=>other(input)).toThrow(/unavailable/)
  }
  expect(other({action:'task_list'})).toEqual({items:[]})
  expect(()=>a({action:'task_read',id:third.id,conflict})).toThrow()
  expect(()=>b({action:'task_create',title:'Spoof',actor:'alice'})).toThrow()
  expect(()=>b({action:'task_create',title:'Secret',body:'private only'})).toThrow()
  expect(()=>b({action:'task_create',title:'Secret',body:'请勿分享'})).toThrow()
  const foreign=other({action:'task_create',title:'Independent'})
  expect(()=>a({action:'task_update',id,revision:1,parent:foreign.id})).toThrow(/unavailable/)
})

it('deduplicates write receipts per actor and rejects changed arguments',()=>{
  const {a,b,other}=fixture()
  const create={action:'task_create',title:'Compare',requestId:'req-1'}
  const one=a(create)
  expect(a(create)).toEqual(one)
  expect(()=>a({...create,title:'Changed'})).toThrow(/Request ID/)
  expect(b(create).id).not.toBe(one.id)
  expect(other(create).id).not.toBe(one.id)
  const update={action:'task_update',id:one.id,revision:1,status:'done',requestId:'req-2'}
  const two=b(update)
  expect(b(update)).toEqual(two)
  expect(a({action:'task_history',id:one.id}).items).toHaveLength(2)
  const fork={action:'task_fork',id:one.id,revision:1,requestId:'fork',title:'Separate'}
  expect(b(fork)).toEqual(b(fork))
  expect(a({action:'task_list'}).items).toHaveLength(3)
})

it('bounds list and history data and preserves page order across edits and new tasks',()=>{
  const {a,b}=fixture()
  const tasks=Array.from({length:7},(_,i)=>a({
    action:'task_create',title:'T'+i,body:'large'.repeat(400),links:['file:path-'+i],
  }))
  const page=a({action:'task_list'})
  expect(page.items).toHaveLength(5)
  expect(JSON.stringify(page)).not.toMatch(/large|file:path/)
  expect(JSON.stringify(page).length).toBeLessThan(1200)
  const id=tasks[0].id
  b({action:'task_update',id,revision:1,body:'replace'.repeat(250)})
  const stale=a({action:'task_update',id,revision:1,title:'Proposed'})
  expect(stale.fields).toEqual([])
  expect(stale.changed.body.truncated).toBe(true)
  expect(JSON.stringify(stale).length).toBeLessThan(700)
  expect(JSON.stringify(a({action:'task_history',id}))).not.toMatch(/replace|large/)
  const another=b({action:'task_create',title:'more'})
  const rest=a({action:'task_list',offset:page.nextOffset})
  expect(rest.items.map((v:{id:string})=>v.id)).toEqual([tasks[5].id,tasks[6].id,another.id])
  expect(rest.nextOffset).toBeUndefined()
})

it('rolls back both the head and the history if recording the write receipt fails',()=>{
  const {a,first}=fixture()
  const {id}=a({action:'task_create',title:'T'})
  first.db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON records WHEN new.kind='project-task-request' BEGIN SELECT RAISE(ABORT,'abort receipt'); END")
  const edit={action:'task_update',id,revision:1,title:'New',requestId:'once'}
  expect(()=>a(edit)).toThrow(/abort receipt/)
  expect(a({action:'task_read',id}).revision).toBe(1)
  expect(a({action:'task_history',id}).items).toHaveLength(1)
  first.db.exec('DROP TRIGGER fail_receipt')
  expect(a(edit).revision).toBe(2)
})

it('keeps wide multilingual listings inside one receipt and resumes at the first omitted task',()=>{
  const {a}=fixture()
  const expected=Array.from({length:9},(_,i)=>a({action:'task_create',
    title:'项'.repeat(150)+i,assignee:'责'.repeat(120),status:'复'.repeat(64)}).id)
  let offset=0
  const got=[]
  do{
    const page=a({action:'task_list',offset,limit:20})
    expect(Buffer.byteLength(JSON.stringify({success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]}))).toBeLessThanOrEqual(3072)
    got.push(...page.items.map((item:{id:string})=>item.id))
    offset=page.nextOffset
  }while(offset)
  expect(got).toEqual(expected)
})
