import { expect, it } from 'vitest'
import type { Assistant, Call, Message } from '../src/live/contracts.ts'
import { collaborationTimeline } from '../src/live/timeline.ts'

function member(id: string, state: Assistant['state'] = 'completed', runId = 'team'): Assistant {
  return { id, name: id, runId, task: id, state, createdAt: 12 }
}
function message(runId: string, createdAt: number, assistants: Assistant[] = []): Message {
  return { id: runId, runId, role: 'user', sequence: createdAt, text: runId, createdAt, assistants }
}
const call = (runId: string, startedAt: number, kind = 'direct'): Call => ({
  id: runId + startedAt, runId, name: kind, kind, state: 'completed', startedAt, endedAt: startedAt + 5,
})
const team = message('team', 10, [member('coupon'), member('display')])
const solo = {
  run: { id: 'merge', state: 'completed', createdAt: 20 }, assistants: [],
  messages: [message('merge',20)], calls: [call('merge',21), call('merge',22,'tool')],
}

it('keeps team history after integration and switches the lead clock, calls and usage key together', () => {
  const all = { ...solo, messages: [team, ...solo.messages], calls: [...solo.calls, call('team',12,'tool'), call('team',11)] }
  const result = collaborationTimeline(all)!
  expect(result).toMatchObject({ id:'team', autoId:'team', start:11, end:16, running:false, assistants:team.assistants })
  expect(result.choices.map(r => r.id)).toEqual(['merge','team'])
  expect(result.calls.map(c => c.id)).toEqual(['team11','team12'])
  expect(collaborationTimeline(all,'merge')).toMatchObject({
    id:'merge', autoId:'team', start:21, end:26, assistants:[], calls:solo.calls,
  })
  expect(collaborationTimeline(solo,'team')?.id).toBe('merge')
})

it('follows a background team outside the message page while the lead timer stays stopped', () => {
  const background = { id:'busy', createdAt:1, jobs:1, assistants:[member('worker','running','busy')] }
  const view = { ...solo, messages:[team,...solo.messages], backgroundRuns:[background], calls:[
    ...solo.calls, {...call('busy',2), state:'running' as const, foregroundEndedAt:4},
  ] }
  expect(collaborationTimeline(view)).toMatchObject({
    id:'busy', running:true, leadRunning:false, start:2, end:4, assistants:background.assistants,
  })
  const lead = {id:'live', createdAt:30, state:'running'}
  expect(collaborationTimeline({...view, run:lead, assistants:[member('new','starting','live')]}))
    .toMatchObject({id:'live', running:true, leadRunning:true, end:undefined})
})

it('merges paginated history once and prefers the latest call receipt for the same id', () => {
  const view = {...solo, calls:[...solo.calls, call('team',11)]}
  const older = [{...call('team',11), state:'running' as const}, call('team',12,'tool')]
  const result = collaborationTimeline(view,undefined,[team,...solo.messages],older)!
  expect(result.choices).toHaveLength(2)
  expect(result).toMatchObject({id:'team', running:false, end:16, calls:[call('team',11),call('team',12,'tool')]})
  expect(collaborationTimeline({ run:null, messages:[], assistants:[], calls:[] })).toBeUndefined()
})
