import { expect, it } from 'vitest'
import { timelineAssistants } from '../src/live/projection.ts'

it('supplies a presentation avatar for assistant records returned by Harness', () => {
  const records = [
    { id: 'child-1', runId: 'root', task: 'Verify the result', state: 'completed' as const,
      createdAt: 100, startedAt: 120, endedAt: 330, collectedAt: 350 },
    { id: 'child-2', runId: 'root', task: 'Check the evidence', state: 'running' as const,
      createdAt: 110, startedAt: 130 },
  ]
  const [first, second] = timelineAssistants(records)
  expect(first).toMatchObject({ ...records[0], variant: 'slack-manager' })
  expect(second).toMatchObject({ ...records[1], variant: 'harness-audit' })
})
