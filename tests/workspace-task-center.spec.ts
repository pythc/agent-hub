import { expect, it } from 'vitest'
import { editPreview, matchesEdit, visibleProposal } from '../web/workspace-ui/src/live/edit-approval.ts'
import { approvalMessage } from '../web/workspace-ui/src/live/request-cards.ts'
import { resultLinks, mergeWorkPage, type ResultSnapshot } from '../web/workspace-ui/src/live/task-summary.ts'
import type { WorkEntry } from '../web/shared/task-center.ts'

it('links the last public, completed reply once, with scoped evidence instead of counting the paged snapshot', () => {
  const msg = (id:string,runId='a') => ({id,runId,role:'assistant',text:id,status:'complete'})
  const view = {
    calls: [{kind:'tool',id:'failed',name:'read',state:'failed',runId:'a'},
      {kind:'status',id:'status',name:'idle',state:'completed',runId:'b'}],
    messages: [
      msg('first'),msg('last'),{...msg('worker'),speaker:{kind:'worker'}},
      {...msg('patch'),recipient:{id:'router'},fileChanges:[{id:'old',path:'test'}]},
      {...msg('aside'),commentary:true},{...msg('start'),opening:true},{...msg('incomplete'),status:'streaming'},
      msg('plain','b'),{...msg('files','c'),deliveries:[{id:'file'}]},msg('workflow','d'),
    ],
    workflowResults:{workflow:[{id:'flow'}]},
  } satisfies ResultSnapshot
  const links = resultLinks(view)
  expect([...links.keys()]).toEqual(['last','files','workflow'])
  expect(links.get('last')).toEqual({runId:'a',changed:true,note:'有调用失败',delivered:false})
  expect(links.get('files')).toMatchObject({runId:'c',delivered:true,changed:false})
  expect(resultLinks({...view,reply:{runId:'a',state:'running'}}).has('last')).toBe(false)
})

it('describes a call as observed, without turning declined, unresolved or cancelled work into failures', () => {
  const call = {id:'request',kind:'tool',name:'roppo_remote',state:'failed' as const,runId:'a'}
  const summary = (...calls:ResultSnapshot['calls']) => resultLinks({calls,messages:[
    {id:'reply',role:'assistant',text:'Answer',status:'complete',runId:'a'}
  ]}).get('reply')
  expect(summary(call)?.note).toBe('有调用失败')
  expect(summary({...call, permission:'uncertain'})?.note).toBe('调用时未确认结果')
  expect(summary({...call, permission:'cancelled'})?.note).toBe('有调用已取消')
  expect(summary({...call, permission:'denied'})?.note).toBe('有调用被拒绝')
  expect(summary({...call, permission:'pending'})?.note).toBe('调用曾等待审批')
  expect(summary(call,{...call, id:'other',permission:'uncertain'})?.note).toBe('有调用需留意')
  expect(summary({...call,state:'completed',webBatch:{items:[{status:'completed'},{status:'failed'}]}})?.note)
    .toBe('有调用部分完成')
  expect(summary({...call, name:'chat_status_update'})).toBeUndefined()
  expect(summary({...call, id:'capture:old'})).toBeUndefined()
})

it('merges pages without duplicate keys and removes no longer visible conversations',()=>{
  const entry = (conversationId:string,kind:WorkEntry['kind'],state='running'):WorkEntry=>({
    id:'id',conversationId,kind,state,group:'running',title:'item',at:1
  })
  const a = {id:'a',title:'A'}, b = {id:'b',title:'B'}
  const first = {items:[entry('a','task'),entry('a','run'),entry('b','task')],conversations:[a,b]}
  const next = {items:[entry('a','task','done')],conversations:[a]}
  expect(mergeWorkPage(first,next).items).toEqual([entry('a','task','done'),entry('a','run')])
})

it('requires a lossless, matching edit preview before an otherwise truncated change can be approved', () => {
  const change = JSON.stringify([{oldText:'á\\n',newText:'x'.repeat(1450),startLine:4,endLine:5}])
  const proposal = (content:string,path='report.txt',revision='a'.repeat(64)) => approvalMessage({
    id:'action', method:'roppo/tool', facts:{tool:'file_patch',path,revision,change:content}
  }).approvalCard!
  const short = proposal(change.slice(0,1000))
  expect(short.blocked).toBe(true)
  expect(proposal(change).blocked).toBe(false)
  expect(matchesEdit(short.edit!,proposal(change).edit)).toBe(true)
  expect(matchesEdit(short.edit!,proposal(change,'other.txt').edit)).toBe(false)
  expect(matchesEdit(short.edit!,proposal(change,'report.txt','new').edit)).toBe(false)
  expect(matchesEdit(short.edit!,proposal(change.replace('x','z')).edit)).toBe(false)
  expect(editPreview('[{"oldText":"a","newText":"b","options":true}]')).toBeUndefined()
  expect(editPreview('[{"oldText":"a"}]')).toBeUndefined()
  expect(editPreview('[]')).toBeUndefined()
})

it('keeps multilingual file names readable while exposing directional controls in proposals', () => {
  const original = '检查/\u202Etxt.exe\u2069\n\tA\rB'
  expect(visibleProposal(original)).toBe('检查/\\u202etxt.exe\\u2069\n\tA\\u000dB')
  expect(visibleProposal('مستند.txt')).toBe('مستند.txt')
})

it('links a completed text-only answer to its own turn updates, never an adjacent queued question', () => {
  const snapshot: ResultSnapshot = { calls: [], messages: [
    {id:'question',role:'user',runId:'one',text:'question'},
    {id:'future',role:'user',runId:'two',text:'question'},
    {id:'update',role:'user',runId:'one',text:'question',steeringState:'received'},
    {id:'answer',role:'assistant',runId:'one',text:'done',status:'complete'},
    {id:'other',role:'assistant',runId:'two',text:'done',status:'complete'},
  ] }
  expect(Array.from(resultLinks(snapshot).keys())).toEqual(['answer'])
  expect(resultLinks({...snapshot,reply:{runId:'one',state:'running'}}).size).toBe(0)
  expect(resultLinks({...snapshot,reply:{runId:'two',state:'running'}}).get('answer')?.runId).toBe('one')
})
