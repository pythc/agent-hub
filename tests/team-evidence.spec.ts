import { expect, it } from 'vitest'
import { TeamEvidence } from '#roppo-harness'

const read = {source:'worker',connection:'c',tool:'read',binding:'scope',request:'private',text:'first'}

it('keeps a correction that arrives while the previous projection awaits acknowledgement', () => {
  const team=new TeamEvidence()
  team.record(read)
  const view=()=>team.preview(0,()=>true)
  const first=view()
  expect(view()).toEqual(first)
  expect(first.items).toEqual([{source:'worker',connection:'c',tool:'read',text:'first'}])
  team.record(read)
  expect(team.preview(first.cursor,()=>true).items).toEqual([])
  team.record({...read,text:'amended'})
  expect(team.preview(first.cursor,()=>true).items[0]?.text).toBe('amended')
  expect(view().items).toHaveLength(1)
  expect(team.preview(0,()=>false).items).toEqual([])
})
it('bounds shared evidence by bytes, rows and per-projection size', () => {
  const team=new TeamEvidence()
  team.record({...read,text:'界'.repeat(171)})
  expect(team.preview(0,()=>true).items).toHaveLength(0)
  for(let i=0;i<68;i++)team.record({...read,text:String(i),request:String(i)})
  expect(team.preview(0,()=>true).items.map(r=>r.text)).toEqual(['4','5','6','7'])
  expect(team.preview(0,()=>true,1536,true).items.map(r=>r.text)).toEqual(['67','66','65','64'])
  expect(team.preview(0,()=>true,5).cursor).toBe(0)
})

it('removes superseded text when the new value no longer fits', () => {
  const team=new TeamEvidence()
  team.record(read)
  team.record({...read,text:'x'.repeat(513)})
  expect(team.preview(0,()=>true).items).toEqual([])
})
