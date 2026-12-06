import { readTodos, todoReceipt, todoTools, writeTodos, type TodoBoard } from '#roppo-harness'
import type { ChatPlan } from './chat-workflow.ts'
import type { ToolSpec } from './model.ts'
import { stableDigest } from './sources.ts'
import type { Store } from './store.ts'
import type { WorkOwner } from './work.ts'

export const directTodoTools: ToolSpec[] = todoTools.map(tool => ({ ...tool, type: 'function' }))
type Scope = Pick<WorkOwner, 'assignmentId' | 'agentId'>
type Link = { todoId: string; assistantId: string }
interface SavedTodos {
  runId: string
  board: TodoBoard
  links: Link[]
  createdAt: number
  updatedAt: number
}

// A tool call cannot select another turn or another agent's checklist.
function key({ assignmentId, agentId }: Scope) {
  return agentId ? stableDigest(['agent-todos', assignmentId, agentId]) : assignmentId
}

export function directTodoCall(store: Store, scope: Scope, name: string, args: unknown, callId: string, canDelegate: boolean) {
  const id = key(scope)
  if (name === 'todo_read') return readTodos(store.get<SavedTodos>('direct-todo', id)?.board, args)
  return store.atomic(() => {
    const operation = stableDigest([id, callId])
    const digest = stableDigest(args)
    const prior = store.get<{digest: string; receipt: ReturnType<typeof todoReceipt>}>('direct-todo-write', operation)
    if (prior) {
      if (prior.digest !== digest) throw Error('Todo call ID reused with different arguments')
      return prior.receipt
    }
    const saved = store.get<SavedTodos>('direct-todo', id)
    const board = writeTodos(saved?.board, args)
    const now = Date.now()
    const links = saved?.links.filter(link => board.items.some(item => item.id === link.todoId)) ?? []
    store.put('direct-todo', id, {
      runId: scope.assignmentId, board, links, createdAt: saved?.createdAt ?? now, updatedAt: now,
    } satisfies SavedTodos)
    const receipt = todoReceipt(board, canDelegate)
    store.put('direct-todo-write', operation, { runId: scope.assignmentId, receipt, digest })
    return receipt
  })
}

// Only an explicit direct_delegate call can bind actual work. Its reservation and
// these links commit together. Reporting completion is always the parent's decision.
export function linkDirectTodos(store: Store, scope: Scope, links: Link[]) {
  if (!links.length) return
  const id = key(scope)
  const saved = store.get<SavedTodos>('direct-todo', id)
  if (!saved) return
  // A missing or stale reference has no bearing on the actual assignment.
  // Retain all real participants when a single item needs several assistants.
  const next = [...saved.links]
  for (const link of links) {
    if (!saved.board.items.some(item => item.id === link.todoId)) continue
    if (!next.some(old => old.todoId === link.todoId && old.assistantId === link.assistantId)) next.push(link)
  }
  if (next.length !== saved.links.length)
    store.put('direct-todo', id, { ...saved, links: next, updatedAt: Date.now() } satisfies SavedTodos)
}

type VisiblePlan = Omit<ChatPlan, 'conversationId' | 'activityId'> & { live: boolean }

// Load only root boards on the transcript page. Local child notes and write
// receipts never enter the user's card or the parent model's context.
export function directTodoPlans(store: Store, runIds: Set<string>, liveRuns: Set<string>): VisiblePlan[] {
  if (!runIds.size) return []
  const rows = store.db.prepare(`SELECT body FROM records WHERE kind='direct-todo'
    AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify([...runIds]))
  return rows.flatMap(row => {
    const { board, links, runId, createdAt, updatedAt } = JSON.parse(String(row.body)) as SavedTodos
    if (!board.items.length) return []
    const assignments = new Map<string, string[]>()
    for (const {todoId, assistantId} of links) {
      const ids = assignments.get(todoId) ?? []
      ids.push(assistantId)
      assignments.set(todoId, ids)
    }
    return [{
      id: 'todo:' + runId, todo: true, runId, title: 'Todo', createdAt, updatedAt, live: liveRuns.has(runId),
      steps: board.items.map(({ id, title, after, status }) => {
        const ids = assignments.get(id)
        return { id, title, after, state: status, assistantId: ids?.[0], ...(ids && ids.length > 1 && {assistantIds: ids}) }
      }),
    }]
  })
}
