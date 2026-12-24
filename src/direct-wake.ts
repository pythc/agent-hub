import { randomUUID } from 'node:crypto'
import { stableDigest } from './sources.ts'
import type { ChatRun } from './chat.ts'
import type { Store } from './store.ts'
import type { WorkItem, WorkOwner } from './work.ts'
import type { ModelRequest, ModelResult } from './model.ts'

// One activation is immutable after completion. This metadata belongs to the
// work row, never to a model-visible tool result or the assistant's report.
export interface WakeDelivery {
  revision: string
  form: 'full' | 'preview' | 'status'
  requested?: { attempt: string; at: number }
  projected?: { step: string; at: number; acceptedAt?: number }
  returned?: { turn: string; at: number }
  publication?: { kind: 'chat' | 'assistant'; id: string; at: number }
}

type Receipt = { id: string; result?: unknown }
const revision = (job: WorkItem) => stableDigest([job.state, job.result, job.reportCheckpoints, job.error])
const belongs = (job: WorkItem | undefined, owner: WorkOwner): job is WorkItem =>
  !!job &&
  job.kind === 'agent' &&
  job.ticketId === owner.ticketId &&
  job.assignmentId === owner.assignmentId &&
  job.agentId === owner.agentId

export function recordWake(store: Store, owner: WorkOwner, receipts: readonly Receipt[]) {
  for (const { id, result } of receipts) {
    const job = store.get<WorkItem>('work', id)
    if (!belongs(job, owner) || job.notify !== 'collected') throw Error('Wake report ownership changed')
    if (job.wakeDelivery) continue
    const value = result as { partial?: boolean; report?: unknown } | undefined
    const form = typeof value?.report !== 'string' ? 'status' : value.partial ? 'preview' : 'full'
    store.put('work', id, { ...job, wakeDelivery: { revision: revision(job), form } })
  }
}

// Run only inside the original authorized turn. Older uninstrumented work
// cannot be inferred to be missing just because it has no confirmation.
export function pendingWake(store: Store, job: WorkItem, owner: WorkOwner) {
  const run = store.get<ChatRun>('chat-run', owner.assignmentId)
  return (
    !!run &&
    !run.cancelled &&
    !run.cancelRequested &&
    !!run.allowSubagents &&
    belongs(job, owner) &&
    !!job.wakeDelivery &&
    !job.wakeDelivery.publication &&
    !job.userStopped &&
    job.state !== 'cancelled' &&
    job.wakeDelivery.revision === revision(job)
  )
}

export async function runWake(
  store: Store,
  owner: WorkOwner,
  rows: readonly Receipt[],
  request: ModelRequest,
  infer: (request: ModelRequest) => Promise<ModelResult>,
) {
  if (!rows.length) return infer(request)
  request.signal?.throwIfAborted()
  const attempt = randomUUID()
  const change = (fn: (d: WakeDelivery) => WakeDelivery, start = false) =>
    store.atomic(() => {
      for (const { id } of rows) {
        const job = store.get<WorkItem>('work', id)
        const d = job?.wakeDelivery
        if (!belongs(job, owner) || !d || d.publication || d.revision !== revision(job)) {
          if (start) throw Error('Wake report changed before model entry')
          continue
        }
        if (!start && d.requested?.attempt !== attempt) continue
        store.put('work', id, { ...job, wakeDelivery: fn(d) })
      }
    })
  change((d) => ({ form: d.form, revision: d.revision, requested: { attempt, at: Date.now() } }), true)
  const result = await infer({
    ...request,
    onWakeInput(step, accepted) {
      change((d) => {
        if (d.projected?.acceptedAt !== undefined) return d
        if (!accepted) return { ...d, projected: { step, at: Date.now() } }
        if (d.projected?.step !== step) return d
        return { ...d, projected: { ...d.projected, acceptedAt: Date.now() } }
      })
    },
  })
  change((d) => ({ ...d, returned: { turn: result.turnId, at: Date.now() } }))
  return result
}

// Called in the transaction that writes the corresponding parent output.
// A reply may question or decline the evidence. Publication says nothing
// about endorsement, and a nested result is not a chat message.
export function publishWake(store: Store, run: string, parent: string | undefined, id: string) {
  const current = store.get<ChatRun>('chat-run', run)
  if (!current || current.cancelRequested || current.cancelled) return
  const rows = store.db
    .prepare(
      `SELECT body FROM records WHERE kind='work' AND json_extract(body,'$.ticketId')=?
    AND body->>'$.agentId' IS ? AND body->>'$.wakeDelivery.returned' IS NOT NULL
    AND body->>'$.wakeDelivery.publication' IS NULL`,
    )
    .all('direct:' + run, parent ?? null)
  for (const row of rows) {
    const job = JSON.parse(String(row.body)) as WorkItem
    const delivery = job.wakeDelivery
    if (job.assignmentId !== run || job.kind !== 'agent' || !delivery || delivery.revision !== revision(job)) continue
    const publication = { kind: parent ? ('assistant' as const) : ('chat' as const), id, at: Date.now() }
    store.put('work', job.id, { ...job, wakeDelivery: { ...delivery, publication } })
  }
}
