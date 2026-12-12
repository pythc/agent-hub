import { expect, it } from 'vitest'
import { bot, timelineAssistants, transcript } from '../src/live/projection.ts'
import { groupProcessEntries } from '../src/components/preserved/process-groups.ts'
import type { Call, Message, Snapshot } from '../src/live/contracts.ts'

it('groups tool calls at the start of each streamed commentary using the recorded event order', () => {
  const runId = 'turn'
  const commentary = (id: string, sequence: number, timelineAt: number): Message => ({
    id, runId, sequence, timelineAt, createdAt: 150, role: 'assistant',
    text: id, status: 'streaming', commentary: true,
  })
  const tool = (id: string, timelineAt: number): Call => ({
    id, runId, timelineAt, startedAt: 150, kind: 'tool', name: 'direct_read', state: 'running',
  })
  const state: Snapshot = {
    conversation: { id: 'chat', title: 'Tools', executionMode: 'direct', sequence: 4, createdAt: 100, updatedAt: 150 },
    messages: [commentary('first commentary', 1, 110)],
    calls: [tool('read', 120), tool('search', 130)],
    run: { id: runId, state: 'running', createdAt: 100 },
    hasMore: false, assistants: [], harnessCards: [], approvals: [], schedules: [], deliveries: [],
  }
  const groups = () => groupProcessEntries(transcript(state).at(-1)!.processActivity!.entries)
    .filter(item => item.kind === 'tools')
  expect(groups()).toMatchObject([{ key: 'read', secondary: [{ key: 'search' }] }])
  expect(groups()[0]?.closedBy).toBeUndefined()

  state.messages.push(commentary('next commentary', 2, 140))
  state.calls.push(tool('edit', 145), tool('verify', 146))
  expect(groups()).toMatchObject([
    { key: 'read', closedBy: 'next commentary', secondary: [{ key: 'search' }] },
    { key: 'edit', secondary: [{ key: 'verify' }] },
  ])
  expect(groups()[1]?.closedBy).toBeUndefined()

  state.messages[1] = { ...state.messages[1]!, text: 'The same commentary after another delta' }
  expect(groups()[0]?.closedBy).toBe('next commentary')
})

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
    name: 'roppo', conversationTitle: row.title, displayTitle: row.title, preview: row.preview, forkedFrom: row.forkedFrom,
  })
})

it('uses the named agent as the default label and displays an explicitly edited conversation title', () => {
  const row = {
    id: 'named', title: '请更新进度 · Slack 经理', agentName: 'Slack 经理',
    executionMode: 'direct' as const, sequence: 2, createdAt: 1, updatedAt: 2,
  }
  expect(bot(row, undefined, undefined, 0)).toMatchObject({ name: 'Slack 经理', displayTitle: 'Slack 经理' })
  expect(bot({ ...row, title: '发布协作', titleEdited: true }, undefined, undefined, 0))
    .toMatchObject({ name: 'Slack 经理', displayTitle: '发布协作' })
})
