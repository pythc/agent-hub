import { expect, it } from 'vitest'
import { attachmentDrafts as apply } from '../src/live/draft-attachments.ts'

const file = (id: string, conversationId='a') => ({ id, name: id+'.txt', sizeBytes: 10, conversationId })

it('merges a list with newer uploads and never revives sent or explicitly removed attachments',()=>{
  const id='a'
  const initial=apply(new Map(),{type:'read',id})
  const cached=apply(initial,{type:'loaded',id,files:[file('sent'),file('removed')]})
  const reading=apply(cached,{type:'read',id})
  expect(reading.get(id)?.status).toBe('loading')
  expect(reading.get(id)?.files).toEqual(cached.get(id)?.files)
  const uploaded=apply(reading,{type:'add',id,files:[file('latest')]})
  const detached=apply(uploaded,{type:'remove',id,ids:['sent','removed']})
  const stale=[file('other'),file('sent'),file('removed'),file('latest')]
  const ready=apply(detached,{type:'loaded',id,files:stale})
  expect(ready.get(id)).toEqual({status:'ready',files:[file('other'),file('latest')]})
  expect(cached.get(id)?.files).toEqual([file('sent'),file('removed')])
})

it('isolates drafts and requires a fresh list or an explicit decision after a failed read',()=>{
  const a=apply(new Map(),{type:'loaded',id:'a',files:[file('cached')]})
  const b=apply(a,{type:'read',id:'b'})
  const failed=apply(b,{type:'failed',id:'b'})
  expect(failed.get('b')).toEqual({status:'failed',files:[]})
  expect(apply(failed,{type:'useShown',id:'b'}).get('b')?.status).toBe('ready')
  const retry=apply(failed,{type:'read',id:'b'})
  const ready=apply(retry,{type:'loaded',id:'b',files:[file('other','b')]})
  expect(ready.get('b')).toEqual({status:'ready',files:[file('other','b')]})
  expect(ready.get('a')).toBe(a.get('a'))
  const removed=apply(ready,{type:'forget',id:'b'})
  expect(apply(removed,{type:'remove',id:'b',ids:['other']}).has('b')).toBe(false)
})
