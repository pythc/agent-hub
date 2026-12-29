import { expect, it } from 'vitest'
import { reduceDrafts } from '../src/live/conversation-drafts.ts'

const sent = {
  text: 'Review the previous version',
  quote: { messageId:'user:445', role:'user' as const, speaker:'Ada', text:'A' },
  skill: { id:'one', name:'one', source:'personal', description:'skill one', promptHint:'use it' },
  planMode: true,
}
const edit = (id: string, text: string) => ({ type:'edit' as const, id, update:()=>({ ...sent, text }) })

it('isolates quotes, plan and skill across conversation jumps, clear and deletion',()=>{
  const a = reduceDrafts(new Map(), edit('a','first'))
  const both = reduceDrafts(a, edit('b','second'))
  expect(both.get('a')).toEqual({ ...sent, text:'first' })
  expect(a.get('b')).toBeUndefined()
  expect(both.get('c')).toBeUndefined()
  const remaining = reduceDrafts(both, {type:'remove', id:'a'})
  expect([...remaining.keys()]).toEqual(['b'])
  expect(reduceDrafts(remaining,{type:'clear'}).size).toBe(0)
})

it('migrates a first attachment draft exactly once, and preserves input during in-flight sends',()=>{
  const blank=reduceDrafts(new Map(),edit('','file'))
  const first=reduceDrafts(blank,{type:'create',id:'a'})
  expect(first.get('a')?.text).toBe('file')
  expect(reduceDrafts(first,{type:'create',id:'b'}).has('b')).toBe(false)
  const waiting=reduceDrafts(first,edit('a',''))
  const different=reduceDrafts(waiting,edit('b','new'))
  const failure={type:'settle' as const,id:'a',sent,received:false}
  expect(reduceDrafts(different,failure).get('a')?.text).toBe(sent.text)
  expect(reduceDrafts(different,failure).get('b')?.text).toBe('new')
  const next=reduceDrafts(different,edit('a','next'))
  expect(reduceDrafts(next,failure).get('a')?.text).toBe('next')
  expect(reduceDrafts(next,{...failure,received:true}).get('a')).toEqual({text:'next',quote:null,skill:null,planMode:false})
  expect(reduceDrafts(different,{...failure,received:true}).has('a')).toBe(false)
})

it('keeps rejected text separate from the next draft, including every later edit and its quote',()=>{
  const newer=reduceDrafts(new Map(),edit('a','next'))
  const rejected=reduceDrafts(newer,{type:'settle',id:'a',sent,received:false})
  expect(rejected.get('a')).toEqual({...sent,text:'next',rejected:[sent.text]})
  const edited=reduceDrafts(rejected,{type:'edit',id:'a',update:current=>({...current,text:'newest'})})
  const other=reduceDrafts(edited,edit('b','untouched'))
  const action={type:'rejectAction' as const,id:'a',text:sent.text,insert:true}
  const restored=reduceDrafts(other,action)
  expect(restored.get('a')).toEqual({...sent,text:sent.text+'\n\nnewest'})
  expect(restored.get('b')).toBe(other.get('b'))
  expect(reduceDrafts(restored,action)).toBe(restored)
  expect(reduceDrafts(other,{...action,insert:false}).get('a')).toEqual({...sent,text:'newest'})
})

it('does not lose earlier refusals when a second post succeeds or a blank chat acquires its first id',()=>{
  const blank=reduceDrafts(new Map(),edit('','next'))
  const failed=reduceDrafts(blank,{type:'settle',id:'',sent,received:false})
  const pending=reduceDrafts(failed,{type:'create',id:'created-by-model'})
  const next=reduceDrafts(pending,{type:'settle',id:'created-by-model',sent,received:true})
  expect(next.has('')).toBe(false)
  expect(next.get('created-by-model')).toEqual({text:'next',quote:null,skill:null,planMode:false,rejected:[sent.text]})
  const more=reduceDrafts(next,{type:'settle',id:'created-by-model',sent:{...sent,text:'another'},received:false})
  expect(more.get('created-by-model')?.rejected).toEqual([sent.text,'another'])
  const recovered=reduceDrafts(more,{type:'rejectAction',id:'created-by-model',text:'another',index:1,insert:true})
  expect(recovered.get('created-by-model')?.text).toBe('another\n\nnext')
  expect(recovered.get('created-by-model')?.rejected).toEqual([sent.text])
  const dismissed=reduceDrafts(more,{type:'rejectAction',id:'created-by-model',text:sent.text,insert:false})
  expect(dismissed.get('created-by-model')?.rejected).toEqual(['another'])
})
