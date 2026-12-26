import { expect, it } from 'vitest'
import { editPreview, matchesEdit, visibleProposal } from '../web/workspace-ui/src/live/edit-approval.ts'
import { approvalMessage } from '../web/workspace-ui/src/live/request-cards.ts'
import { resultLinks, mergeWorkPage, type ResultSnapshot } from '../web/workspace-ui/src/live/task-summary.ts'
import type { WorkEntry } from '../web/shared/task-center.ts'

it('links the last public, completed reply once, with scoped evidence instead of counting the paged snapshot', () => {
  const msg = (id:string,runId='a') => ({id,runId,role:'assistant',text:id,status:'complete'})
  const view = {
    calls: [{kind:'tool',state:'failed',runId:'a'},{kind:'status',state:'completed',runId:'b'}],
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
  expect(links.get('last')).toEqual({runId:'a',changed:true,failed:true,delivered:false})
  expect(links.get('files')).toMatchObject({runId:'c',delivered:true,changed:false,failed:false})
  expect(resultLinks({...view,reply:{runId:'a',state:'running'}}).has('last')).toBe(false)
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
