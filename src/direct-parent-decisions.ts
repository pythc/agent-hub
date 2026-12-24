import { stableDigest } from './sources.ts'

export interface DecisionQuestion {
  decisionId: string
  taskId: string
  question: string
  expiresAt: number
}
type Outcome = { status: 'answered'; answer: string } | { status: 'expired' | 'cancelled' }
export type DecisionRecord = DecisionQuestion & {
  parent: string
  state: 'pending' | 'presented' | Outcome['status']
  answer?: string
}
interface Entry {
  record: DecisionRecord
  result: Promise<Outcome>
  finish: (outcome: Outcome) => void
}

// The live waiter is scoped to one run. Persist transitions on the private work row,
// never recreate a waiter or replay a reply on a new activation.
export class ParentDecisions {
  private entries = new Map<string, Entry>()
  constructor(
    private changed: () => void,
    private save: (record: DecisionRecord) => void,
    private timeoutMs = 90_000,
  ) {}

  ask(parent: string, taskId: string, callId: string, question: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const decisionId = stableDigest(['parent-decision', parent, taskId, callId])
    const prior = this.entries.get(decisionId)
    if (prior) {
      if (prior.record.question !== question) throw Error('Decision call ID reused with different content')
      return prior.result
    }
    const record: DecisionRecord = {
      parent,
      taskId,
      decisionId,
      question,
      expiresAt: Date.now() + this.timeoutMs,
      state: 'pending',
    }
    this.save({ ...record })
    let complete!: (outcome: Outcome) => void
    let fail!: (error: unknown) => void
    const result = new Promise<Outcome>((resolve, reject) => {
      complete = resolve
      fail = reject
    })
    const cancel = () => finish({ status: 'cancelled' })
    const timer = setTimeout(() => finish({ status: 'expired' }), this.timeoutMs)
    const finish = (outcome: Outcome) => {
      if (record.state !== 'pending' && record.state !== 'presented') return
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      record.state = outcome.status
      if (outcome.status === 'answered') record.answer = outcome.answer
      try {
        this.save({ ...record })
      } catch (error) {
        record.state = 'cancelled'
        delete record.answer
        fail(error)
        // Abort listeners and timers must not throw out of band.
        if (outcome.status === 'answered') throw error
        return
      }
      complete(outcome)
    }
    this.entries.set(decisionId, { record, result, finish })
    signal.addEventListener('abort', cancel, { once: true })
    this.changed()
    return result
  }
  pending(parent: string) {
    return [...this.entries.values()].filter(({ record: r }) => r.parent === parent && r.state === 'pending')
  }
  async take(parent: string, check: (taskId: string) => Promise<void>) {
    const questions: DecisionQuestion[] = []
    const batch = this.pending(parent)
    for (const { record: r } of batch) {
      if (r.state !== 'pending') continue
      try {
        await check(r.taskId)
      } catch (error) {
        if (r.state === 'pending') throw error
      }
    }
    for (const { record: r } of batch) {
      if (r.state !== 'pending' || r.expiresAt <= Date.now()) continue
      this.save({ ...r, state: 'presented' })
      r.state = 'presented'
      questions.push({ decisionId: r.decisionId, taskId: r.taskId, question: r.question, expiresAt: r.expiresAt })
    }
    return questions
  }
  async reply(parent: string, id: string, message: string, check: (taskId: string) => Promise<void>) {
    const entry = this.entries.get(id)
    if (!entry || entry.record.parent !== parent) throw Error('Unknown decision for this parent')
    const r = entry.record
    if (r.state === 'answered' && r.answer === message) return
    if (r.state !== 'presented') throw Error('Decision unavailable or already answered')
    await check(r.taskId)
    if (r.state !== 'presented' || Date.now() >= r.expiresAt) throw Error('Decision no longer pending')
    entry.finish({ status: 'answered', answer: message })
  }
}
