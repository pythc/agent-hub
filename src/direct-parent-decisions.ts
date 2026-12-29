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
  // A transient step observation must not consume the normal join notification.
  stepOnly?: boolean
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
  private awaitingJoin({ record: r, stepOnly }: Entry) {
    return r.state === 'pending' || (r.state === 'presented' && stepOnly === true)
  }
  pending(parent: string) {
    return [...this.entries.values()].filter(entry => entry.record.parent === parent && this.awaitingJoin(entry))
  }
  private question({ decisionId, taskId, question, expiresAt }: DecisionRecord): DecisionQuestion {
    return { decisionId, taskId, question, expiresAt }
  }
  private present(entry: Entry, stepOnly: boolean) {
    const r = entry.record
    if (r.expiresAt <= Date.now()) return false
    if (r.state === 'pending') {
      this.save({ ...r, state: 'presented' })
      r.state = 'presented'
    } else if (r.state !== 'presented' || !entry.stepOnly || stepOnly) return false
    entry.stepOnly = stepOnly
    return true
  }
  // Project complete questions once into an active parent's next request.
  // Until the adapter admits that request there is no delivery and no reply grant.
  async preview(parent: string, check: (taskId: string) => Promise<void>) {
    const batch: Entry[] = []
    let available = 8000
    for (const entry of this.pending(parent)) {
      const r = entry.record
      if (r.state !== 'pending' || r.expiresAt <= Date.now()) continue
      if (batch.length >= 4 || r.question.length > available) break
      try {
        await check(r.taskId)
      } catch {
        // A denied observation cannot expose a question or block unrelated work.
        continue
      }
      if (r.state !== 'pending' || r.expiresAt <= Date.now()) continue
      batch.push(entry)
      available -= r.question.length
    }
    const ready = batch.filter(({ record: r }) => r.state === 'pending' && r.expiresAt > Date.now())
    if (!ready.length) return
    return {
      questions: ready.map(e => this.question(e.record)),
      ack: () => { for (const entry of ready) this.present(entry, true) },
    }
  }
  async take(parent: string, check: (taskId: string) => Promise<void>) {
    const questions: DecisionQuestion[] = []
    const batch = this.pending(parent)
    for (const entry of batch) {
      if (!this.awaitingJoin(entry)) continue
      try {
        await check(entry.record.taskId)
      } catch (error) {
        if (this.awaitingJoin(entry)) throw error
      }
    }
    for (const entry of batch) {
      if (this.present(entry, false)) questions.push(this.question(entry.record))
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
