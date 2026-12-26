import { randomUUID } from 'node:crypto'
import {
  createSharedTask, sharedTaskInput, sharedTaskPatch, updateSharedTask, type SharedTaskVersion,
} from '#roppo-harness'
import { projectPage, isProjectText } from './project-page.ts'
import { stableDigest } from './sources.ts'
import type { Store } from './store.ts'

type Project = { key:string; actor:string; reviewer:boolean }
type Version = SharedTaskVersion
type Conflict = Extract<ReturnType<typeof updateSharedTask>,{kind:'conflict'}> & {conflict:string}
type Event = Conflict | {kind:'version'; version:Version}
const headKind='project-task', eventKind='project-task-event', requestKind='project-task-request'
const brief=(v:Version)=>{
  const {id,revision,actor,at,from,data:{title,status,parent,assignee}}=v
  return {id,revision,actor,at,title,status,parent,assignee,from}
}
const full=(v:Version)=>({...brief(v),...v.data})
function conflictSummary(head:Version, proposal:Conflict){
  const {conflict,baseRevision,fields}=proposal
  const changed=Object.fromEntries(proposal.changed.map(key=>{
    const raw=head.data[key]
    const value=Array.isArray(raw) ? raw.slice(0,3) :
      typeof raw==='string' && raw.length>160 ? raw.slice(0,156)+'…' : raw
    const truncated=Array.isArray(raw) ? raw.length>3 : value!==raw
    return [key,{...head.changed[key],value,...(truncated && {truncated:true})}]
  }))
  return {id:head.id,revision:head.revision,conflict,baseRevision,fields,changed}
}

const projectId=(scope:Project)=>stableDigest(['project-tasks',scope.key])
export function hasSharedTasks(store:Store,scope:Project){
  const project=projectId(scope)
  return !!store.db.prepare('SELECT 1 FROM records WHERE kind=? AND id>=? AND id<? LIMIT 1')
    .get(headKind,project+'/',project+'0')
}

/** A caller supplies a live host grant, never a project name or actor from tool arguments. */
export function projectTasks(store:Store,scope:Project,input:unknown) {
  if(!scope.key || !scope.actor)throw Error('Project identity required')
  const cmd=sharedTaskInput.parse(input)
  const project=projectId(scope)
  const path=(id:string)=>project+'/'+id
  const head=(id:string)=>{
    const task=store.get<Version>(headKind,path(id))
    if(!task)throw Error('Task unavailable')
    return task
  }
  const version=(id:string,n:number)=>{
    const entry=store.get<Event>(eventKind,path(id)+'/v'+n)
    if(entry?.kind!=='version')throw Error('Task revision unavailable')
    return entry.version
  }
  const proposal=(id:string,conflict:string)=>{
    const entry=store.get<Event>(eventKind,path(id)+'/c'+conflict)
    if(entry?.kind!=='conflict')throw Error('Task conflict unavailable')
    return entry
  }
  const validateParent=(id:string,parent?:string|null)=>{
    const seen=new Set([id])
    while(parent){
      if(seen.has(parent))throw Error('Task parent cycle')
      seen.add(parent)
      parent=head(parent).data.parent
    }
  }
  const save=(task:Version)=>{
    validateParent(task.id,task.data.parent)
    const key=path(task.id)
    store.put(eventKind,key+'/v'+task.revision,{kind:'version',version:task})
    store.put(headKind,key,task)
    return brief(task)
  }
  // The same BEGIN IMMEDIATE covers scope-local reads, CAS, history and deduplication.
  return store.atomic(()=>{
    if(cmd.action==='task_list' || cmd.action==='task_history'){
      const history=cmd.action==='task_history'
      const prefix=history ? path(head(cmd.id).id) : project
      // Insertion order keeps offset pages stable while new revisions arrive.
      const rows=store.db.prepare('SELECT body FROM records WHERE kind=? AND id>=? AND id<? ORDER BY rowid LIMIT ? OFFSET ?')
        .all(history?eventKind:headKind,prefix+'/',prefix+'0',cmd.limit+1,cmd.offset)
      const items=rows.map(row=>{
        const data=JSON.parse(String(row.body))
        if(!history)return brief(data)
        const event:Event=data
        if(event.kind==='conflict'){
          const {actor,at,conflict,baseRevision,revision,fields}=event
          return {conflict,baseRevision,revision,actor,at,fields}
        }
        const {revision,actor,at,changed,from}=event.version
        const fields=Object.entries(changed).filter(([,v])=>v.revision===revision).map(([k])=>k)
        return {revision,actor,at,fields,...(revision===1 && {from})}
      })
      return projectPage(items,cmd.offset,cmd.limit)
    }
    if(cmd.action==='task_read'){
      if(cmd.conflict){
        const saved=proposal(cmd.id,cmd.conflict)
        const base=version(cmd.id,saved.baseRevision)
        const {patch,...receipt}=saved
        return {id:cmd.id,...receipt,edited:Object.keys(patch),proposed:{...base.data,...patch}}
      }
      return full(cmd.revision ? version(cmd.id,cmd.revision) : head(cmd.id))
    }
    const patch=sharedTaskPatch(cmd)
    // Parent is an already validated UUID, occasionally ending in a long
    // string of digits. Only check free text for sensitive content.
    const {parent,...content}=patch
    for(const value of Object.values(content).flat()){
      if(typeof value==='string' && !isProjectText(value))throw Error('Remove private or restricted material before sharing')
    }
    const {actor}=scope,author={actor,at:Date.now()}
    const request=cmd.requestId && stableDigest([project,actor,cmd.requestId])
    if(request){
      const prior=store.get<{digest:string;result:unknown}>(requestKind,request)
      if(prior){
        if(prior.digest!==stableDigest(cmd))throw Error('Request ID already used with different task arguments')
        return prior.result
      }
    }
    const write=()=>{
      if(cmd.action==='task_create')return save(createSharedTask(randomUUID(),{...patch,title:cmd.title},author))
      const current=head(cmd.id)
      if(cmd.action==='task_fork'){
        const saved=cmd.conflict ? proposal(cmd.id,cmd.conflict) : undefined
        const n=saved?.baseRevision ?? cmd.revision ?? current.revision
        const data={...version(cmd.id,n).data,...saved?.patch,...patch}
        return save(createSharedTask(randomUUID(),data,author,{id:cmd.id,revision:n,conflict:cmd.conflict}))
      }
      const result=updateSharedTask(current,cmd.revision,patch,author)
      if(result.kind==='unchanged')return brief(current)
      if(result.kind==='updated')return save(result.version)
      if(parent)validateParent(cmd.id,parent)
      const dedup=stableDigest([project,cmd.id,actor,cmd.revision,patch])
      const previous=store.get<string>('project-task-conflict',dedup)
      const conflict=previous ?? randomUUID()
      if(!previous){
        store.put(eventKind,path(cmd.id)+'/c'+conflict,{...result,conflict})
        store.put('project-task-conflict',dedup,conflict)
      }
      return conflictSummary(current,{...result,conflict})
    }
    const result=write()
    if(request)store.put(requestKind,request,{digest:stableDigest(cmd),result})
    return result
  })
}
