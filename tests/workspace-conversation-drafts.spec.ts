import { expect, it } from 'vitest'
import { reduceDrafts } from '../web/workspace-ui/src/live/conversation-drafts.ts'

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
