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

it('admits a decision once per step stream without losing the later join or changing any deadline', async () => {
  const { pending, saved, ask } = fixture()
  const result = ask()
  expect(await pending.preview('other', allowed)).toBeUndefined()
  const first = (await pending.preview('parent', allowed))!
  const id = first.questions[0]!.decisionId
  await expect(pending.reply('parent', id, 'x', allowed)).rejects.toThrow(/unavailable/)
  const next = (await pending.preview('parent', allowed))!
  expect(next.questions).toEqual(first.questions)
  next.ack()
  first.ack()
  expect(await pending.preview('parent', allowed)).toBeUndefined()
  expect(pending.pending('parent')).toHaveLength(1)
  expect(await pending.take('parent', allowed)).toEqual(next.questions)
  next.ack()
  expect(await pending.take('parent', allowed)).toEqual([])
  await pending.reply('parent', id, 'x', allowed)
  expect(await result).toEqual({ status: 'answered', answer: 'x' })
  expect(saved.map(v => v.state)).toEqual(['pending', 'presented', 'answered'])
  expect(new Set(saved.map(v => v.expiresAt)).size).toBe(1)
})

it('drops expired and cancelled decision previews, even on late acknowledgement', async () => {
  vi.useFakeTimers()
  try {
    for (const stop of ['cancelled', 'expired']) {
      const { pending, ask, controller, saved } = fixture()
      const result = ask()
      const notice = (await pending.preview('parent', allowed))!
      if (stop === 'cancelled') controller.abort()
      else await vi.advanceTimersByTimeAsync(1001)
      notice.ack()
      expect(saved.map(v => v.state)).toEqual(['pending', stop])
      expect(await result).toEqual({ status: stop })
      expect(await pending.preview('parent', allowed)).toBeUndefined()
      expect(await pending.take('parent', allowed)).toEqual([])
    }
  } finally {
    vi.useRealTimers()
  }
})

it('keeps revoked questions out of a step without starving a sibling or bypassing reply checks', async () => {
  const { pending, ask, controller } = fixture()
  const denied = ask('private')
  const visible = pending.ask('parent', 'other', 'b', 'public', controller.signal)
  const check = async (task: string) => { if (task === 'child') throw Error('denied') }
  const notice = (await pending.preview('parent', check))!
  expect(notice.questions.map(x => x.question)).toEqual(['public'])
  notice.ack()
  const id = notice.questions[0]!.decisionId
  await expect(pending.reply('parent', id, 'answer', async () => { throw Error('revoked') })).rejects.toThrow('revoked')
  await pending.reply('parent', id, 'answer', check)
  expect(await visible).toEqual({ status: 'answered', answer: 'answer' })
  expect(await pending.preview('parent', check)).toBeUndefined()
  controller.abort()
  expect(await denied).toEqual({ status: 'cancelled' })
})

it('defers whole questions to a later step and ignores a stale acknowledgement after join', async () => {
  const { pending, ask, controller } = fixture()
  const first = ask('x'.repeat(8000))
  const second = pending.ask('parent', 'two', 'b', 'which?', controller.signal)
  const a = (await pending.preview('parent', allowed))!
  expect(a.questions.map(q => q.question.length)).toEqual([8000])
  a.ack()
  const b = (await pending.preview('parent', allowed))!
  expect(b.questions.map(q => q.taskId)).toEqual(['two'])
  const all = await pending.take('parent', allowed)
  expect(all.map(q => q.taskId)).toEqual(['child', 'two'])
  b.ack()
  expect(await pending.take('parent', allowed)).toEqual([])
  controller.abort()
  await Promise.all([first, second])
})


it('rechecks access when an admitted step races a denied join', async () => {
  const { pending, ask, controller } = fixture()
  const result = ask()
  const step = (await pending.preview('parent', allowed))!
  await expect(pending.take('parent', async () => {
    step.ack()
    throw Error('grant revoked')
  })).rejects.toThrow('grant revoked')
  expect(await pending.preview('parent', allowed)).toBeUndefined()
  expect(pending.pending('parent')).toHaveLength(1)
  controller.abort()
  expect(await result).toEqual({ status: 'cancelled' })
})
