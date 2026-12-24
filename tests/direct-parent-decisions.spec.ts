import { expect, it, vi } from 'vitest'
import { ParentDecisions, type DecisionRecord } from '../src/direct-parent-decisions.ts'

const allowed = async () => {}
function fixture() {
  const saved: DecisionRecord[] = []
  const change = vi.fn()
  const pending = new ParentDecisions(change, (row) => saved.push(row), 1000)
  const controller = new AbortController()
  const ask = (text = 'choose') => pending.ask('parent', 'child', 'call', text, controller.signal)
  return { pending, change, controller, saved, ask }
}

it('keeps questions separate from completions and accepts an identical reply only once', async () => {
  const { pending, change, saved, ask } = fixture()
  const result = ask()
  expect(ask()).toBe(result)
  expect(() => ask('changed')).toThrow(/reused/)
  expect(change).toHaveBeenCalledOnce()
  expect(await pending.take('other', allowed)).toEqual([])
  const [{ decisionId }] = (await pending.take('parent', allowed)) as [DecisionRecord]
  expect(await pending.take('parent', allowed)).toEqual([])
  await expect(pending.reply('other', decisionId, 'yes', allowed)).rejects.toThrow(/Unknown/)
  await expect(
    pending.reply('parent', decisionId, 'yes', async () => {
      throw Error('revoked')
    }),
  ).rejects.toThrow('revoked')
  await pending.reply('parent', decisionId, 'yes', allowed)
  await pending.reply('parent', decisionId, 'yes', allowed)
  await expect(pending.reply('parent', decisionId, 'no', allowed)).rejects.toThrow()
  expect(await result).toEqual({ status: 'answered', answer: 'yes' })
  expect(saved.map((row) => row.state)).toEqual(['pending', 'presented', 'answered'])
})

it('expires an unanswered question without inferring consent or accepting a late reply', async () => {
  vi.useFakeTimers()
  try {
    const { pending, ask } = fixture()
    const result = ask()
    const [question] = await pending.take('parent', allowed)
    await vi.advanceTimersByTimeAsync(1001)
    expect(await result).toEqual({ status: 'expired' })
    await expect(pending.reply('parent', question!.decisionId, 'yes', allowed)).rejects.toThrow()
  } finally {
    vi.useRealTimers()
  }
})

it('cancels safely during the authorization check and leaves no stale wake', async () => {
  const { pending, ask, controller } = fixture()
  const result = ask()
  expect(await pending.take('parent', async () => controller.abort())).toEqual([])
  expect(await result).toEqual({ status: 'cancelled' })
  expect(pending.pending('parent')).toHaveLength(0)
})

it('never delivers an answer when saving the decision failed', async () => {
  const pending = new ParentDecisions(
    () => {},
    (row) => {
      if (row.state === 'answered') throw Error('storage failed')
    },
  )
  const result = pending.ask('parent', 'child', 'call', 'choose', new AbortController().signal)
  const [q] = await pending.take('parent', allowed)
  const rejected = expect(result).rejects.toThrow('storage failed')
  await expect(pending.reply('parent', q!.decisionId, 'yes', allowed)).rejects.toThrow('storage failed')
  await rejected
  await expect(pending.reply('parent', q!.decisionId, 'yes', allowed)).rejects.toThrow(/unavailable/)
})

it('batches sibling questions and drops a cancellation during another sibling check', async () => {
  const { pending, ask, controller } = fixture()
  const first = ask()
  const other = pending.ask('parent', 'second', 'call', 'which?', new AbortController().signal)
  const batch = await pending.take('parent', async (task) => {
    if (task === 'second') controller.abort()
  })
  expect(batch.map((q) => q.taskId)).toEqual(['second'])
  await pending.reply('parent', batch[0]!.decisionId, 'two', allowed)
  expect(await first).toEqual({ status: 'cancelled' })
  expect(await other).toEqual({ status: 'answered', answer: 'two' })
})
