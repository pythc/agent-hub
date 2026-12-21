import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it,expect } from 'vitest'
import { DirectAssistantSessions } from '../src/direct-assistant-sessions.ts'
import { collectSubagents,formatSubagents } from '../src/backends/subagent-checkpoint.ts'
import { Store } from '../src/store.ts'
import { withDirectToolSurface } from '../src/direct-tool-surface.ts'
import type { ModelRequest } from '../src/model.ts'

const agent=(id:string,createdAt:number)=>({id,kind:'agent' as const,state:'completed' as const,createdAt})
it('OpenCode selects up to ten recent idle children and at most twenty total, running first',()=>{
 const idle=Array.from({length:25},(_,i)=>agent('idle'+i,i))
 const running=Array.from({length:25},(_,i)=>({...agent('busy'+i,i),state:'running' as const}))
 const some=collectSubagents([...idle,...running.slice(0,2)])
 expect(some).toHaveLength(12)
 expect(some.map(s=>s.id).slice(0,3)).toEqual(['busy1','busy0','idle24'])
 const all=collectSubagents([...idle,...running])
 expect(all).toHaveLength(20)
 expect(all.every(e=>e.status==='running')).toBe(true)
 expect(formatSubagents([])).toBe('')
})

it('OpenCode projects only direct sessions in this chat and counts unfinished descendants as running',()=>{
 const root=mkdtempSync(join(tmpdir(),'agent-checkpoint-'))
 const db=new Store(join(root,'state.sqlite'))
 try{
  const sessions=new DirectAssistantSessions(db)
  for(const id of ['first','later','other'])db.put('chat-run',id,{id,conversationId:id==='other'?'different':'here'})
  const put=<T extends {id:string}>(job:T,assignmentId='first')=>db.put('work',job.id,{...job,ticketId:'direct:'+assignmentId,assignmentId,prompt:'PRIVATE'})
  put({...agent('old',1),assistantId:'parent',assistantName:'Obsolete'})
  put({...agent('new',2),assistantId:'parent',assistantName:'Review',timelineTitle:' Test   \n'+ '🪶'.repeat(120)},'later')
  put({...agent('child',3),agentId:'old'})
  put({...agent('process',4),kind:'shell',state:'running',agentId:'child'})
  put(agent('foreign',5),'other')
  const root=sessions.checkpoint('here')
  expect(root).toEqual([{id:'parent',agent:'Review',title:'Test '+'🪶'.repeat(114)+'…',status:'running'}])
  expect(sessions.checkpoint('here','parent')).toEqual([{id:'child',status:'running'}])
  const output=formatSubagents(root)
  expect(output).toContain('parent (Review, running)')
  expect(output).not.toMatch(/child|foreign|PRIVATE|Obsolete/)
  put({...agent('process',4),kind:'shell',state:'completed',agentId:'child'})
  expect(sessions.checkpoint('here')[0]!.status).toBe('idle')
 }finally{db.db.close();rmSync(root,{recursive:true,force:true})}
})

it('Pi replay is declared on the built-in discovery control only when enabled',()=>{
 const base:ModelRequest={cwd:process.cwd(),input:'x',schema:{},instructions:'',directTurn:true,
   tools:[{type:'function',effect:'read',name:'custom_test',description:'Lookup',inputSchema:{type:'object'}}],
   onTool:async()=>({success:true,contentItems:[]})}
 const current=withDirectToolSurface({...base,toolReplay:'pi'}).tools!
 expect(current.filter(t=>t.replay==='safe').map(t=>t.name)).toEqual(['tool_search'])
 expect(withDirectToolSurface(base).tools!.every(t=>t.replay===undefined)).toBe(true)
})
