import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { projectPage, fitsProjectPage, isProjectText } from './project-page.ts'
import { stableDigest } from './sources.ts'
import type { Store } from './store.ts'

// Bound by the host on each call. A shared item is an explicit text submission,
// never a reference into the author's private memory, files or executable methods.
type Scope = { key:string; actor:string; reviewer:boolean }
const text = (max:number) => z.string().trim().min(1).max(max)
  .refine(isProjectText,'Use plain shareable project text only')
const id = z.uuid()
const revision = z.number().int().positive()
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const paging = {offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(10).default(5)}
const material = z.strictObject({
  kind:z.enum(['experience','skill']), title:text(96), when:text(240),
  body:text(2400), exception:text(360), evidence:z.array(text(160)).min(1).max(8),
})
const target = {id,revision}
const reason = text(240).optional()
const query=z.string().trim().min(1).max(128)
const operations = z.discriminatedUnion('action',[
  material.extend({action:z.literal('knowledge_propose'),id:id.optional(),revision:revision.optional(),
    requestId:z.string().trim().min(1).max(160).optional()}),
  z.strictObject({action:z.literal('knowledge_list'),view:z.enum(['published','pending','mine']).default('published'),
    query:query.optional(),...paging}),
  z.strictObject({action:z.literal('knowledge_read'),id:id.optional(),revision:revision.optional(),query:query.optional()})
    .refine(x=>x.query ? !x.id && !x.revision : !!x.id,'Supply id (optionally revision) or query'),
  z.strictObject({action:z.literal('knowledge_history'),id,...paging}),
  z.strictObject({action:z.literal('knowledge_review'),...target,digest,decision:z.enum(['approve','reject']),reason}),
  z.strictObject({action:z.literal('knowledge_revoke'),...target,digest,reason}),
  z.strictObject({action:z.literal('knowledge_feedback'),...target,
    outcome:z.enum(['used','helpful','harmful','skipped']),reason}),
])

type Status = 'pending' | 'published' | 'rejected' | 'superseded' | 'revoked'
type Decision = {by:string; at:number; reason?:string}
type Version = {
  id:string; revision:number; author:string; createdAt:number; material:z.infer<typeof material>
  digest:string; status:Status; review?:Decision; revocation?:Decision
}
type Card = Pick<Version,'id'|'revision'|'status'> & Pick<Version['material'],'kind'|'title'|'when'>
type Head = {author:string; latest:Card; published?:Card}
type Inspection = Pick<Version,'digest'|'status'> & {reviewer:boolean}
const heads='project-knowledge', versions='project-knowledge-version'
const reads='project-knowledge-read', feedback='project-knowledge-feedback'
const unavailable = () => new Error('Project knowledge not available')
const receipt = ({id,revision,status,digest}:Version) => ({id,revision,status,digest})
const card = ({id,revision,status,material:{kind,title,when}}:Version):Card => ({id,revision,status,kind,title,when})
const present = (v:Version) => ({...receipt(v),author:v.author,createdAt:v.createdAt,...v.material})
const fingerprint = (space:string,{id,revision,author,createdAt,material}:Omit<Version,'digest'|'status'>) =>
  stableDigest([space,id,revision,author,createdAt,material])

function list(store:Store,space:string,scope:Scope,input:Extract<z.infer<typeof operations>,{action:'knowledge_list'}>){
  if(input.view==='pending' && !scope.reviewer)throw Error('Only a project reviewer can inspect pending submissions')
  // Filter the visible card before matching. A private pending title must not
  // change whether the current published version appears in a query.
  const filter=input.view==='mine' ? "AND json_extract(body,'$.author')=?"
    : input.view==='pending' ? "AND json_extract(body,'$.latest.status')='pending'" : ''
  const path=input.view==='published' ? '$.published' : '$.latest'
  const query=input.query?.toLowerCase()??''
  const rows=store.db.prepare(`
    SELECT summary FROM (
      SELECT json_extract(body,?) AS summary,rowid FROM records
      WHERE kind=? AND id>=? AND id<? `+filter+`
    ) WHERE summary IS NOT NULL AND
        (?='' OR instr(lower(json_extract(summary,'$.title')),?) OR instr(lower(json_extract(summary,'$.when')),?))
    ORDER BY rowid DESC LIMIT ? OFFSET ?`)
    .all(path,heads,space+'/',space+'0',...(input.view==='mine'?[scope.actor]:[]),
      query,query,query,input.limit+1,input.offset)
  return projectPage(rows.map(row=>JSON.parse(String(row.summary)) as Card),input.offset,input.limit)
}

const projectId=(scope:Scope)=>stableDigest(['project-knowledge',scope.key])
export function hasPublishedMethods(store:Store,scope:Scope){
  const space=projectId(scope)
  return !!store.db.prepare("SELECT 1 FROM records WHERE kind=? AND id>=? AND id<? AND json_extract(body,'$.published') IS NOT NULL LIMIT 1")
    .get(heads,space+'/',space+'0')
}

export function projectKnowledge(store:Store,scope:Scope,input:unknown) {
  if(!scope.key || !scope.actor || typeof scope.reviewer!=='boolean')throw unavailable()
  const x=operations.parse(input)
  const {actor,reviewer}=scope
  const space=projectId(scope)
  return store.atomic(()=>{
    const options={action:'knowledge_list',view:'published',offset:0,limit:5} as const
    const alternatives=()=>{
      const visible=list(store,space,scope,options)
      if(!visible.items.length)return {items:[],publishedEmpty:true}
      return {items:[],noMatch:true,choices:visible.items,...(visible.nextOffset && {nextOffset:visible.nextOffset})}
    }
    if(x.action==='knowledge_list'){
      const result=list(store,space,scope,x)
      return x.view==='published' && x.query && !x.offset && !result.items.length ? alternatives() : result
    }
    // Only a unique literal match opens a body. Fall back to visible cards,
    // never draft titles or a guessed best match. Resolve and read atomically.
    let key=x.id
    if(x.action==='knowledge_read' && x.query){
      const matches=list(store,space,scope,{...options,query:x.query})
      const [match]=matches.items
      if(!match)return alternatives()
      if(matches.items.length>1 || matches.nextOffset)return matches
      key=match.id
    }
    key??=randomUUID()
    const root=space+'/'+key
    const head=store.get<Head>(heads,root)
    const versionKey=(rev:number)=>root+'/'+rev
    const load=(rev:number)=>{
      const v=store.get<Version>(versions,versionKey(rev))
      if(!v || v.id!==key || v.revision!==rev || v.author!==head?.author || fingerprint(space,v)!==v.digest)
        throw unavailable()
      return v
    }
    const save=(v:Version)=>store.put(versions,versionKey(v.revision),v)
    if(x.action==='knowledge_propose'){
      const {action,id,revision,requestId,...content}=x
      const request=requestId && stableDigest([space,actor,requestId])
      if(request){
        const prior=store.get<{digest:string;result:ReturnType<typeof receipt>}>('project-knowledge-request',request)
        if(prior){
          if(prior.digest!==stableDigest(x))throw Error('Request ID already used with different proposal arguments')
          return prior.result
        }
      }
      if((id===undefined)!==(revision===undefined))throw Error('Revisions require both id and latest revision')
      if(id && (!head || head.author!==actor))throw unavailable()
      if(head && (head.latest.revision!==revision || head.latest.kind!==content.kind))
        throw Error('Stale revision or changed kind. Check your latest submission.')
      const draft={id:key,revision:(revision??0)+1,author:actor,createdAt:Date.now(),material:content}
      const v:Version={...draft,digest:fingerprint(space,draft),status:'pending'}
      // A status transition must not push a previously readable item over budget.
      if(!fitsProjectPage(present({...v,status:'superseded'})))throw Error('Shorten the shared text and references to fit one 3072-byte review page')
      if(head?.latest.status==='pending')save({...load(head.latest.revision),status:'superseded'})
      save(v)
      store.put(heads,root,{...head,author:actor,latest:card(v)})
      const result=receipt(v)
      if(request)store.put('project-knowledge-request',request,{digest:stableDigest(x),result})
      return result
    }
    if(!head)throw unavailable()
    const privileged=reviewer || actor===head.author
    if(x.action==='knowledge_history'){
      if(!privileged)throw unavailable()
      const rows=[]
      for(let n=head.latest.revision-x.offset;n>0 && rows.length<=x.limit;n--){
        const v=load(n)
        const prefix=versionKey(n)
        const counts=store.db.prepare(`SELECT json_extract(body,'$.outcome') AS outcome,count(*) AS n
          FROM records WHERE kind=? AND id>=? AND id<? GROUP BY outcome`)
          .all(feedback,prefix+'/',prefix+'0')
        rows.push({revision:n,status:v.status,title:v.material.title,createdAt:v.createdAt,
          ...(counts.length && {feedback:Object.fromEntries(counts.map(r=>[r.outcome,r.n]))}),
          ...(v.review && {review:v.review}),...(v.revocation && {revocation:v.revocation})})
      }
      return projectPage(rows,x.offset,x.limit)
    }
    const rev=x.revision??head.published?.revision
    if(!rev || (!privileged && rev!==head.published?.revision))throw unavailable()
    const v=load(rev)
    const person=versionKey(rev)+'/'+stableDigest(actor)
    if(x.action==='knowledge_read'){
      if(!privileged && v.status!=='published')throw unavailable()
      store.put(reads,person,{digest:v.digest,status:v.status,reviewer})
      return present(v)
    }
    const read=store.get<Inspection>(reads,person)
    if(!read || read.digest!==v.digest || read.status!==v.status)
      throw Error('Read this version in its current state first')
    if(x.action==='knowledge_feedback'){
      if(head.published?.revision!==rev || v.status!=='published')throw unavailable()
      const row={id:key,revision:rev,actor,outcome:x.outcome,reason:x.reason,at:Date.now()}
      // An actor can revise their own assessment. Repeated reports do not
      // amplify it or grant the item precedence over other approaches.
      store.put(feedback,person,row)
      return {id:key,revision:rev,outcome:x.outcome}
    }
    if(!reviewer || !read.reviewer || actor===v.author)throw Error('An independent project reviewer must read this version')
    if(v.digest!==x.digest)throw Error('Review digest mismatch')
    const decision={by:actor,at:Date.now(),reason:x.reason}
    if(x.action==='knowledge_review'){
      if(head.latest.revision!==rev || v.status!=='pending')throw Error('The submission is no longer pending')
      v.status=x.decision==='approve'?'published':'rejected'
      v.review=decision
      if(v.status==='published'){
        if(head.published)save({...load(head.published.revision),status:'superseded'})
        head.published=card(v)
      }
      head.latest=card(v)
    }else{
      if(head.published?.revision!==rev || v.status!=='published')throw Error('The submission is no longer published')
      v.status='revoked'
      v.revocation=decision
      delete head.published
      if(head.latest.revision===rev)head.latest=card(v)
    }
    save(v)
    store.put(heads,root,head)
    return receipt(v)
  })
}
