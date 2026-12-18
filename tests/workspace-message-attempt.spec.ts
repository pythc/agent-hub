import { expect, it } from 'vitest'
import { WorkspaceRequestError } from '../web/workspace-ui/src/live/api.ts'
import { messageAttempt, uncertainDelivery } from '../web/workspace-ui/src/live/message-attempt.ts'

it('retries only the same unacknowledged workspace draft, including its original planning turn', () => {
  const fields = { text: 'send', attachments: ['a'], quote: { messageId: 'm' }, skillId: 's' }
  const attempt = messageAttempt('a', fields, 'plan')
  expect(messageAttempt('a', { ...fields }, undefined, attempt)).toBe(attempt)
  for (const change of [{ text: 'edit' }, { attachments: [] }, { quote: null }, { skillId: 'other' },
    { teamTemplate: 'team' }, { startPlan: true }]) {
    expect(messageAttempt('a', { ...fields, ...change }, 'plan', attempt).clientMessageId).not.toBe(attempt.clientMessageId)
  }
  expect(messageAttempt('b', fields, 'plan', attempt).clientMessageId).not.toBe(attempt.clientMessageId)
  expect(messageAttempt('a', fields, 'plan').clientMessageId).not.toBe(attempt.clientMessageId)
})

it('keeps a request identity on lost or unreadable responses, and releases it on explicit refusal', () => {
  expect(uncertainDelivery(new TypeError('offline'))).toBe(true)
  expect(uncertainDelivery(new SyntaxError('truncated'))).toBe(true)
  for (const status of [408, 500, 502]) expect(uncertainDelivery(new WorkspaceRequestError(status, '', ''))).toBe(true)
  for (const status of [400, 409, 422]) expect(uncertainDelivery(new WorkspaceRequestError(status, '', ''))).toBe(false)
})
