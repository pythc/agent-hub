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
  member?: true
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

// A team owns a stable checklist per identity. Keep a separate snapshot per
// activation so returning to an old turn never shows changes from the future.
export function activateTeamTodos(store: Store, scope: Scope, conversationId: string, identity?: string) {
  const head = stableDigest(['team-todos', conversationId, identity ?? null])
  const id = key(scope)
  const snapshot=store.get<{ snapshot: string }>('direct-team-todo', head)?.snapshot
  if (snapshot && snapshot !== id && !store.get('direct-todo',id)) {
    const saved = store.get<SavedTodos>('direct-todo', snapshot)
    // Links address work items in one timeline, not the agent's durable identity.
    if (saved) store.put('direct-todo', id, { ...saved, runId: scope.assignmentId, links: [] } satisfies SavedTodos)
  }
  return head
}

// A parked turn can wake after another turn has updated the same identity.
// Always patch the most recent committed board, never the parked snapshot.
export function currentTodos(store: Store, scope: Scope, head?: string) {
  const snapshot=head && store.get<{snapshot:string}>('direct-team-todo', head)?.snapshot
  return store.get<SavedTodos>('direct-todo', snapshot || key(scope))?.board
}

export function directTodoCall(store: Store, scope: Scope, name: string, args: unknown, callId: string, canDelegate: boolean, head?: string) {
  const id = key(scope)
  if (name === 'todo_read') return readTodos(currentTodos(store,scope,head), args)
  return store.atomic(() => {
    const operation = stableDigest([id, callId])
    const digest = stableDigest(args)
    const prior = store.get<{digest: string; receipt: ReturnType<typeof todoReceipt>}>('direct-todo-write', operation)
    if (prior) {
      if (prior.digest !== digest) throw Error('Todo call ID reused with different arguments')
      return prior.receipt
    }
    const saved = store.get<SavedTodos>('direct-todo', id)
    const board = writeTodos(head ? currentTodos(store,scope,head) : saved?.board, args)
    const now = Date.now()
    const links = saved?.links.filter(link => board.items.some(item => item.id === link.todoId)) ?? []
    store.put('direct-todo', id, {
      ...(head && scope.agentId && { member: true as const }),
      runId: scope.assignmentId, board, links, createdAt: saved?.createdAt ?? now, updatedAt: now,
    } satisfies SavedTodos)
    if (head) store.put('direct-team-todo', head, { runId: scope.assignmentId, snapshot: id })
    const receipt = todoReceipt(board, canDelegate)
    store.put('direct-todo-write', operation, { runId: scope.assignmentId, receipt, digest })
    return receipt
  })
}

// Only an actual assignment or message can bind work. Reporting completion is the parent's decision.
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

export type DirectTodoPlan = Omit<ChatPlan, 'conversationId' | 'activityId'> & { live: boolean }

// Load only root boards on the transcript page. Local child notes and write
// receipts never enter the user's card or the parent model's context.
export function directTodoPlans(store: Store, runIds: Set<string>, liveRuns: Set<string>): DirectTodoPlan[] {
  if (!runIds.size) return []
  const rows = store.db.prepare(`SELECT body FROM records WHERE kind='direct-todo'
    AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(JSON.stringify([...runIds]))
  return rows.flatMap(row => {
    const saved = JSON.parse(String(row.body)) as SavedTodos
    return project(saved, liveRuns.has(saved.runId), saved.runId) ?? []
  })
}

// Only team members opt into a public detail card. Non-team subagent boards
// remain private, and no member board is added to the root transcript.
export function memberTodoPlans(store: Store, members: { runId: string; id: string; state: string }[]) {
  const plans = new Map<string, DirectTodoPlan>()
  if (!members.length) return plans
  const byKey = new Map(members.map(m => [key({assignmentId:m.runId,agentId:m.id}), m]))
  const rows = store.db.prepare(`SELECT id,body FROM records WHERE kind='direct-todo'
    AND id IN (SELECT value FROM json_each(?)) AND json_extract(body,'$.member')=1`).all(JSON.stringify([...byKey.keys()]))
  for (const row of rows) {
    const member = byKey.get(String(row.id))!
    const plan = project(JSON.parse(String(row.body)), member.state === 'running', member.id)
    if (plan) plans.set(member.id,plan)
  }
  return plans
}

function project({ board, links, runId, createdAt, updatedAt }: SavedTodos, live: boolean, id: string): DirectTodoPlan | undefined {
  if (!board.items.length) return
  const assignments = new Map<string, string[]>()
  for (const {todoId, assistantId} of links) {
    const ids = assignments.get(todoId) ?? []
    ids.push(assistantId)
    assignments.set(todoId, ids)
  }
  return {
    id: 'todo:' + id, todo: true, runId, title: 'Todo', createdAt, updatedAt, live,
    steps: board.items.map(({ id, title, after, status }) => {
      const ids = assignments.get(id)
      return { id, title, after, state: status, assistantId: ids?.[0], ...(ids && ids.length > 1 && {assistantIds: ids}) }
    }),
  }
}
