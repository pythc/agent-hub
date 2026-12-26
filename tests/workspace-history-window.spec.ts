import { expect, it } from 'vitest'
import { historyGap, joinHistory, unionById, type HistoryWindow } from '../web/workspace-ui/src/live/history-window.ts'

function windowFrom(start: number, size=100): HistoryWindow {
  return {
    messages:Array.from({length:size},(_,n)=>({
      id:'m'+(start+n), sequence:start+n, role:'user', text:'view '+start, runId:'r'+(start+n), createdAt:start+n,
    })),
    calls:[], hasMore:start>1,
  }
}

it('keeps a distant jump explicit until intervening pages have been requested',()=>{
  const anchor=windowFrom(5)
  const recent=windowFrom(300)
  expect(historyGap(anchor,recent)).toEqual({after:'m104',before:300})
  const middle=joinHistory(windowFrom(200),recent)
  expect(historyGap(anchor,middle)).toEqual({after:'m104',before:200})
  const tail=joinHistory(windowFrom(100),middle)
  expect(historyGap(anchor,tail)).toBeUndefined()
  const merged=joinHistory(anchor,tail)
  expect(merged.messages).toHaveLength(395)
  expect(merged.messages.find(row=>row.sequence===104)?.text).toBe('view 100')
  expect(merged.hasMore).toBe(true)
  expect(joinHistory(windowFrom(1,4),merged).hasMore).toBe(false)
})

it('does not use hidden commentary as a navigation element or count repeated calls twice',()=>{
  const visible=windowFrom(1)
  visible.messages.at(-1)!.commentary=true
  expect(historyGap(visible,windowFrom(400))).toEqual({after:'m99',before:400})
  expect(historyGap(visible,windowFrom(101))).toBeUndefined()
  expect(unionById([{id:'one',state:'pending'}],[{id:'one',state:'complete'}])).toEqual([{id:'one',state:'complete'}])
})
