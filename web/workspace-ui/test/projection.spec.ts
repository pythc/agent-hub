import { expect, it } from 'vitest'
import { bot, timelineAssistants } from '../src/live/projection.ts'

it('supplies a presentation avatar for assistant records returned by Harness', () => {
  const records = [
    { id: 'child-1', runId: 'root', task: 'Verify the result', name: 'Reviewer', title: 'Verify marker', state: 'completed' as const,
      createdAt: 100, startedAt: 120, endedAt: 330, collectedAt: 350 },
    { id: 'child-2', runId: 'root', task: 'Check the evidence', title: 'Evidence check', state: 'running' as const,
      createdAt: 110, startedAt: 130 },
  ]
  const [first, second] = timelineAssistants(records)
  expect(first).toMatchObject({ ...records[0], variant: 'slack-manager', name: 'Reviewer' })
  expect(second).toMatchObject({ ...records[1], variant: 'harness-audit', name: 'Evidence check' })
})

it('shows the agent name separately from a checkpoint conversation title', () => {
  const row = {
    id: 'branch', title: 'Checkpoint branch', executionMode: 'direct' as const,
    sequence: 0, createdAt: 1, updatedAt: 1, preview: 'The last checkpoint reply',
    forkedFrom: { conversation: 'parent', point: 'checkpoint' },
  }
  expect(bot(row, undefined, undefined, 0)).toMatchObject({
    name: 'roppo', conversationTitle: row.title, preview: row.preview, forkedFrom: row.forkedFrom,
  })
})
