import { describe, expect, it } from 'vitest'
import { permissionCard } from '../src/chat-permissions.ts'
import { publicApproval } from '../src/chat-workflow.ts'
import { editFacts } from '../src/direct-files.ts'
import {
  approvalMessage, harnessQuestion, planningCard, questionCommand,
} from '../web/workspace-ui/src/live/request-cards.ts'

const chat = { conversationId: 'chat', runId: 'turn', workerId: 'worker' }

describe('workspace permission and question cards', () => {
  function permission(tool: string, facts: Record<string, string>) {
    const result = approvalMessage(permissionCard({
      actor: { ...chat, mode: 'ask', triggerId: 'trigger' }, id: 'permission', phase: 'pending',
      tool, args: {}, facts, createdAt: 0, automatic: false,
    }))
    return result.approvalCard!
  }
  it('shows the durable MCP scope, tool subset and blocks incomplete grants',()=>{
    const facts={action:'share',server:'archive',scope:'project',tools:'lookup'}
    expect(permission('mcp_manage',facts)).toMatchObject({title:'共享 MCP 服务',scope:'当前项目',blocked:false})
    expect(permission('mcp_manage',facts).command).toContain('lookup')
    expect(permission('mcp_manage',{...facts,scope:''}).blocked).toBe(true)
  })
  it('distinguishes file creation, move and delete using the host facts', () => {
    const create = permission('direct_edit', editFacts({ path: 'one.txt', revision: 'new', oldText: '', newText: 'example' }))
    expect(create).toMatchObject({ title: '新建文件', blocked: false })
    expect(create.command).toContain('one.txt')
    expect(create.command).toContain('example')
    const move = permission('file_change', { action: 'move', path: 'one.txt', to: 'two.txt' })
    expect(move).toMatchObject({ title: '移动文件', blocked: false })
    expect(move.command).toContain('one.txt')
    expect(move.command).toContain('two.txt')
    expect(permission('file_change', { action: 'delete', path: 'one.txt' })).toMatchObject({ title: '删除文件', blocked: false })
    expect(permission('file_change', { action: 'move', path: 'one.txt' }).blocked).toBe(true)
    expect(permission('file_patch', { path: 'one.txt' }).blocked).toBe(true)
    expect(permission('workspace_shell', { command: 'pwd', cwd: '/project' }).command).toContain('pwd')
  })

  it('preserves private fields and submits one answer per native question ID, never an approval', () => {
    const result = approvalMessage(publicApproval({
      id: 'request-1', chat, ticketId: 'worker-1', createdAt: 0, status: 'pending', expiresAt: Date.now() + 60_000,
      native: { id: 'q1', method: 'item/tool/requestUserInput', params: { questions: [
        { id: 'name', question: 'Name?', isSecret: true },
        { id: 'color', question: 'Color?', options: [{ label: 'Green' }, { label: 'Red' }] },
      ] } },
    }))
    expect(result.approvalCard).toBeUndefined()
    const card = result.questionCard!
    expect(card.fields[0]).toMatchObject({ secret: true, custom: true })
    expect(questionCommand(card, ['Alex'])).toBeUndefined()
    expect(questionCommand(card, ['Alex', 'Other'])).toBeUndefined()
    expect(questionCommand(card, [' Alex ', 'Red'])).toEqual({
      route: '/approvals', body: { id: 'request-1', value: { name: { answers: ['Alex'] }, color: { answers: ['Red'] } } },
    })
  })

  it('binds free and custom answers to the original harness question, respecting expiration and choice limits', () => {
    const first = harnessQuestion({ id: 'ask', runId: 'turn', kind: 'question', request: { question: 'Color?' } })
    expect(first.fields[0]).toMatchObject({ custom: true, options: [] })
    expect(questionCommand(first, ['   '])).toBeUndefined()
    expect(questionCommand(first, [' Blue '])).toEqual({
      route: '/harness-cards', body: { runId: 'turn', id: 'ask', kind: 'question', answer: 'Blue' },
    })
    expect(questionCommand({ ...first, expiresAt: 1 }, ['Blue'])).toBeUndefined()
    for (const allowCustom of [false, true]) {
      const card = harnessQuestion({ id: 'ask2', runId: 'turn', kind: 'question', request: {
        question: 'Color?', options: [{ label: 'Green' }], allowCustom,
      } })
      expect(questionCommand(card, ['Green'])?.body).toMatchObject({ id: 'ask2', answer: 'Green' })
      expect(!!questionCommand(card, ['Blue'])).toBe(allowCustom)
    }
  })

  it('offers confirmation only on the current proposed Team message, and options only on current questions', () => {
    const review = { id: 'plan', state: 'review', messageId: 'latest' }
    const proposal = { id: 'latest', planProposal: 'proposed' as const }
    expect(planningCard(review, proposal)?.planCard).toMatchObject({ id: 'latest', planId: 'plan' })
    expect(planningCard(review, { ...proposal, id: 'old' })).toBeUndefined()
    expect(planningCard(review, { ...proposal, planProposal: 'confirmed' })).toBeUndefined()
    for (const state of ['approved', 'cancelled', 'drafting']) {
      expect(planningCard({ ...review, state }, proposal)).toBeUndefined()
    }
    const question = { id: 'latest', decision: { planId: 'plan', question: 'Who?', options: [{ label: 'A' }, { label: 'B' }] } }
    expect(planningCard({ ...review, state: 'question' }, question)?.choiceCard?.options).toHaveLength(2)
    expect(planningCard({ ...review, state: 'question', id: 'other' }, question)).toBeUndefined()
  })
})
