import { expect, it } from 'vitest'
import { WorkspaceRequestError } from '../web/workspace-ui/src/live/api.ts'
import { hasMessageReceipt, messageAttempt, uncertainDelivery } from '../web/workspace-ui/src/live/message-attempt.ts'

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

it('keeps original route and body across turn changes, without turning regular input into steering', () => {
  const locale = {locale:'zh-CN', timeZone:'Asia/Shanghai'}
  const fields = {text:'message', attachments:['file'], quote:{messageId:'quote'}, teamTemplate:'fixture'}
  const original = messageAttempt('a',fields,'plan',undefined,locale)
  expect(original.route).toBe('/messages')
  expect(original.body).toEqual({...fields,clientMessageId:original.clientMessageId,planningId:'plan',...locale})
  const steering = {runId:'run', expectedTurnId:'turn'}
  const steer = messageAttempt('a',{text:fields.text,attachments:[],steering},undefined,original,locale)
  expect(steer.route).toBe('/steer')
  expect(steer.body).toEqual({...steering,text:fields.text,clientMessageId:steer.clientMessageId})
  expect(steer.clientMessageId).not.toBe(original.clientMessageId)
  expect(messageAttempt('a',fields,'new-plan',original)).toBe(original)
  fields.attachments.push('later-file')
  fields.quote.messageId='later-quote'
  expect(original.body).toMatchObject({attachments:['file'],quote:{messageId:'quote'}})
})

it('acknowledges exactly the matching user message within the original conversation',()=>{
  const attempt=messageAttempt('a',{text:'message',attachments:[]})
  const receipt={role:'user',clientMessageId:attempt.clientMessageId}
  const conversation={id:'a'}
  expect(hasMessageReceipt(attempt,{conversation,messages:[receipt]})).toBe(true)
  expect(hasMessageReceipt(attempt,{conversation:{id:'other'},messages:[receipt]})).toBe(false)
  expect(hasMessageReceipt(attempt,{conversation,messages:[{...receipt,role:'bot'}]})).toBe(false)
  expect(hasMessageReceipt(attempt,{conversation,messages:[{role:'user'},{...receipt,clientMessageId:'other'}]})).toBe(false)
  expect(hasMessageReceipt(attempt,undefined)).toBe(false)
})
