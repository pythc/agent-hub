import { describe, expect, it } from 'vitest'
import { leadTimeline } from '../src/components/preserved/lead-timeline'
import { groupProcessEntries } from '../src/components/preserved/process-groups'
import type { CallDetail } from '../src/live/call-details'
import { actorKey, emptyFilters, filterCalls, historyRequest, initialScope, mergeChatCalls, mergePage, searchCalls } from '../src/live/call-history'
import { callRange } from '../src/live/call-time'
import { toolActionTitle } from '../src/live/call-labels'
import { callDuration, callPhases, callStats, countsText, durationText, outcome, processDuration,
  receiptMetadata, visibleCall } from '../src/live/call-summary'
import type { Call, Snapshot } from '../src/live/contracts'
import { hasActiveReply, timelineCalls, transcript } from '../src/live/projection'
import { traceText } from '../src/live/trace-text'

const zh = (s: string) => s
const en = (s: string) => traceText[s] ?? s
const runId = 'turn'
const example = (id: string, start = 100_000, end = 112_000) => ({
  id, runId, name: 'direct_read', kind: 'tool', state: 'completed', startedAt: start, endedAt: end,
  trace: { kind: 'read', label: 'repeated.md' },
} as const)
const snapshot = (calls: Call[]): Snapshot => ({
  conversation: { id: 'thread', title: '', sequence: 3, createdAt: 2, updatedAt: 5, executionMode: 'direct' },
  calls, run: { id: runId, state: 'completed', createdAt: 1 }, hasMore: false,
  messages: [{ id: 'answer', runId, createdAt: 150_000, text: 'done', sequence: 3, role: 'assistant' }],
  assistants: [], approvals: [], schedules: [], harnessCards: [], deliveries: [],
})

describe('reply placeholder for pending decisions', () => {
  const view = {
    ...snapshot([]), run: { id: runId, state: 'running', createdAt: 0 },
    reply: { runId, state: 'running' },
  }
  it('does not misreport a waiting Direct reply as thinking while Stop is still available', () => {
    const waiting = { ...view, run: { ...view.run, state: 'waiting' },
      approvals: [{ id: 'edit', runId, state: 'pending' }] }
    expect(hasActiveReply(waiting)).toBe(false)
    expect(hasActiveReply({ ...waiting, approvals: [] })).toBe(false)
    expect(hasActiveReply({ ...view, approvals: waiting.approvals })).toBe(false)
    expect(hasActiveReply({ ...view, approvals: [{ id: 'approved', state: 'approved' }] })).toBe(true)
    expect(hasActiveReply({ ...view, run: { ...view.run, state: 'cancel_requested' } })).toBe(false)
    expect(hasActiveReply({ ...waiting, reply: { runId: 'independent', state: 'running' } })).toBe(true)
    expect(hasActiveReply({ ...waiting, run: { ...view.run, id: 'independent' } })).toBe(true)
  })

  it('respects each kind of pending input and preserves concrete process events', () => {
    const active = { ...example('file'), state: 'running' as const, endedAt: undefined }
    const question: Snapshot = { ...view, calls: [active], harnessCards: [
      { id: 'prompt', runId, kind: 'question', request: { question: 'Continue?' } },
    ] }
    expect(hasActiveReply(question)).toBe(false)
    expect(transcript(question).some(item => item.processActivity?.entries.length)).toBe(true)
    expect(hasActiveReply({ ...view, planning: { id: 'plan', state: 'review' } })).toBe(false)
    expect(hasActiveReply({ ...view, systemPermissions: [
      { id: 'desktop', runId, kind: 'desktopDriver', count: 1, opened: false, expiresAt: 10 },
    ] })).toBe(false)
    expect(hasActiveReply({ ...view, pendingCards: [{ kind: 'approval', request: { id: 'a', runId } }] })).toBe(false)
    expect(hasActiveReply({ ...view, pendingCards: [{ kind: 'choice', runId: 'other' }] })).toBe(true)
    expect(hasActiveReply({ ...view, pendingCards: [{ kind: 'question', question: {
      id: 'q', runId: 'other', question: 'Continue?',
    } }] })).toBe(true)
  })
})

describe('durations and outcomes use host timestamps, scoped to one turn', () => {
  it('reports 12 seconds for a single call, including when chat ordering timestamps are projected', () => {
    const call = { ...example('read'), timelineAt: 100_000 }
    for (const run of [snapshot([]).run, null]) {
      const result = transcript({ ...snapshot([call]), run })[0]!.processActivity!
      expect(result).toMatchObject({ duration: { scope: 'tools', ms: 12_000 }, elapsedSeconds: 12, running: false })
      expect(durationText(result.duration?.ms, zh)).toBe('12 秒')
      expect(durationText(result.duration?.ms, en)).toBe('12 s')
      expect(result.entries).toMatchObject([{ kind: 'tool', call: { id: 'read', runId, startedAt: 100_000, endedAt: 112_000 } }])
    }
  })

  it('waits for the owning page before showing a completed historical run retained for context', () => {
    const source = snapshot([example('first-turn')])
    const latest = { ...source.messages[0]!, id: 'newer', runId: 'another', sequence: 120 }
    const partial = { ...source, hasMore: true, messages: [latest] }
    expect(transcript(partial).map(item => item.id)).toEqual(['newer'])
    const restored = transcript({ ...partial, messages: [...source.messages, latest] })
    expect(restored.map(item => item.id)).toEqual(['activity:turn', 'answer', 'newer'])
    expect(restored[0]?.processActivity?.elapsedSeconds).toBe(12)
    const live = transcript({ ...partial, run: { id: runId, state: 'running', createdAt: 0 } })
    expect(live.at(-1)?.processActivity?.running).toBe(true)
  })

  it('keeps delegated background work from extending the visible reply clock after a reload', () => {
    const root = { ...example('lead', 5, 90), kind: 'direct', foregroundEndedAt: 30 }
    const background = { ...example('child', 8, 80), agentId: 'child' }
    const state = snapshot([background, root])
    expect(processDuration(state.calls)).toEqual({ scope: 'foreground', ms: 25 })
    expect(transcript({ ...state, run: { id: runId, state: 'running', createdAt: 1 } })[0]?.processActivity)
      .toMatchObject({ duration: { scope: 'foreground', ms: 25 }, running: false })
    expect(processDuration([{ ...root, foregroundEndedAt: undefined }, background]))
      .toEqual({ scope: 'run', ms: 85 })
    expect(processDuration([example('read', 15, 35), example('fetch', 26, 41)]))
      .toEqual({ scope: 'tools', ms: 26 })
  })

  it('does not invent a duration for interrupted, active, receipt-only or incomplete records', () => {
    const call = example('read')
    for (const value of [
      { ...call, reported: true as const }, { ...call, state: 'interrupted' as const },
      { ...call, state: 'running' as const }, { ...call, endedAt: undefined }, example('early', 4, 2),
    ]) {
      expect(callDuration(value)).toBeUndefined()
      expect(callStats([value]).span).toBeUndefined()
    }
    const onlyReceipt = { ...call, name: 'opencode/webfetch' }
    expect(receiptMetadata(onlyReceipt)).toEqual({ reported: true })
    expect(processDuration([onlyReceipt])).toEqual({ scope: 'tools', ms: undefined })
    const periods = leadTimeline([], timelineCalls([
      { ...example('reported', 1, 200), name: 'opencode/webfetch' },
      { ...example('stopped', 4, 221), state: 'interrupted' },
      example('next', 26, 40),
    ]), 0, 232)
    expect(periods).toMatchObject([{ start: 1, end: 1 }, { start: 4, end: 4 }, { start: 26, end: 40 }])
    expect(durationText(undefined, zh)).toBe('—')
    expect(durationText(0, en)).toBe('0 ms')
    expect(durationText(0.03, en)).toBe('<0.1 ms')
    expect(durationText(3_675_000, en)).toBe('1 hr 1 min 15 s')
  })

  it('keeps distinct repeated paths and a failed middle call in the same group across views', () => {
    const calls: Call[] = [
      example('first', 0, 166),
      { ...example('missing', 40, 108), state: 'failed', trace: { kind: 'read', label: 'missing.md' } },
      example('last', 66, 196),
    ]
    const projected = timelineCalls(calls)
    const stats = callStats([...projected, projected[0]!])
    expect(stats).toEqual({ counts: { completed: 2, failed: 1 }, total: 3, span: 196, attention: 1 })
    expect(countsText(stats, zh)).toBe('2 成功 · 1 失败')
    expect(countsText(stats, en, true)).toBe('1 Failed')
    const periods = leadTimeline([], projected, 0, 200)
    expect(periods).toMatchObject([{ kind: 'tool', start: 0, end: 196, calls: [{ id: 'first' }, { id: 'missing' }, { id: 'last' }] }])
    const view = snapshot(calls)
    view.messages.unshift({ ...view.messages[0]!, sequence: 1, id: 'start', commentary: true, createdAt: 0 },
      { ...view.messages[0]!, sequence: 2, id: 'end', commentary: true, createdAt: 205 })
    expect(groupProcessEntries(transcript(view)[0]!.processActivity!.entries)).toMatchObject([
      { key: 'start' }, { kind: 'tools', key: 'first', closedBy: 'end', secondary: [
        { call: { id: 'missing', state: 'failed', endedAt: 108 } }, { call: { id: 'last' } },
      ] }, { key: 'end' },
    ])
  })

  it('never reclassifies denied, cancelled, uncertain or rejected attempts as successful on retry', () => {
    const first = { ...example('first'), state: 'failed' as const }
    const allFailed = [first, { ...first, id: 'second' }]
    expect(callStats(allFailed)).toMatchObject({ total: 2, attention: 2, counts: { failed: 2 } })
    const attempts = (['denied', 'pending', 'cancelled', 'uncertain'] as const).map(permission => ({
      ...first, id: permission, permission,
    }))
    expect(callStats([...attempts, example('next')])).toMatchObject({
      total: 5, attention: 4, counts: { denied: 1, pending: 1, cancelled: 1, uncertain: 1, completed: 1 },
    })
    const mixed = receiptMetadata({ ...first, name: 'opencode/webfetch',
      webBatch: { items: [{ status: 'completed' }, { status: 'failed' }, { status: 'skipped' }] } })
    expect(mixed).toEqual({ nativeBatch: { completed: 1, failed: 1, skipped: 1 } })
    expect(outcome({ ...first, ...mixed })).toBe('partial')
    const skippedOnly = callStats([{ ...example('some'), nativeBatch: { completed: 1, failed: 0, skipped: 2 } }])
    expect(countsText(skippedOnly, zh)).toBe('1 部分完成')
    expect(countsText(skippedOnly, en)).toBe('1 Mixed')
    expect(outcome({ ...first, ...mixed, permission: 'denied' })).toBe('denied')
    expect(outcome({ ...first, nativeBatch: { completed: 0, failed: 2, skipped: 1 } })).toBe('failed')
  })

  it('drops internal actions, status lines and synthetic image displays from navigable call counts', () => {
    const calls = timelineCalls([
      example('capture:image'), { ...example('status'), kind: 'status' },
      { ...example('plan'), name: 'todo_read' }, { ...example('skill'), name: 'chat_skill_load' },
      example('real'),
    ])
    expect(calls.filter(visibleCall).map(c => c.id)).toEqual(['real'])
    expect(leadTimeline([], calls)).toMatchObject([{ kind: 'tool', calls: [{ id: 'real' }] }])
  })

  it('only emits measured timing pairs and keeps approval queue separate from host execution and handoff', () => {
    expect(callPhases({ queuedAtMs: 99 })).toEqual([])
    expect(callPhases({ queuedAtMs: 99, admittedAtMs: 1 })).toEqual([])
    expect(callPhases({ queuedAtMs: 1, invokedAtMs: 5, returnedAtMs: 8 }))
      .toEqual([{ label: '调用至返回', start: 5, end: 8, ms: 3 }])
    const phases = callPhases({ arrivedAtMs: 7, responseAtMs: 9, queuedAtMs: 9, admittedAtMs: 26,
      invokedAtMs: 28, hostStartAtMs: 29, returnedAtMs: 54, receiptAtMs: 57, handoffAtMs: 61, nextInferenceAtMs: 66 })
    expect(phases.map(stage => stage.ms)).toEqual([2, 0, 17, 2, 1, 25, 3, 4, 5])
    expect(phases.map(stage => en(stage.label))).toContain('Host execution')
  })
})

describe('call navigation', () => {
  it('only resolves known static tool and action labels', () => {
    expect(toolActionTitle({ name: 'constructor' })).toBe('调用工具')
    expect(toolActionTitle({ name: 'browser_control', action: '__proto__' })).toBe('调用工具')
    expect(en(toolActionTitle({ name: 'browser_control', action: 'click' }))).toBe('Click web control')
  })

  it('preserves calls from prior history pages without reviving a withdrawn pending approval', () => {
    const early = { ...example('early'), runId: 'first-turn' }
    const corrected = { ...example('corrected'), permission: 'pending' as const }
    const stale = { ...example('read'), state: 'running' as const }
    const view = snapshot([example('read')])
    expect(mergeChatCalls(view, [early, corrected, stale])).toEqual([early, example('read')])
    view.calls = []
    expect(mergeChatCalls(view, [early, corrected, stale])).toEqual([early])
    view.backgroundRuns = [{ id: 'first-turn', createdAt: 1, jobs: 1, assistants: [] }]
    expect(mergeChatCalls(view, [early, corrected, stale])).toEqual([])
  })

  it('navigates by an exact tool and target without treating nearby paths as retries', () => {
    const read = example('read')
    const calls = [read, { ...read, id: 'other', name: 'file_patch' },
      { ...read, id: 'neighbor', trace: { kind: 'read', label: 'path/repeated.md' } }, example('again')]
    const result = filterCalls(calls, { ...emptyFilters, exactTarget: 'repeated.md', tool: 'direct_read' }, actorKey)
    expect(result.map(value => value.id)).toEqual(['read', 'again'])
  })

  it('keeps thread, group, pagination and run identities distinct', () => {
    const ids = Array.from({ length: 125 }, (_, n) => 'id-' + n)
    const target = { conversationId: 'a/b?', runId: 'run&123', callIds: [...ids, ids[0]!] }
    const first = historyRequest(target, 'group')!
    const next = historyRequest(target, 'group', first.next)!
    expect(first.path).toContain('/conversations/a%2Fb%3F/calls?run=run%26123&ids=')
    expect(new URL(first.path, 'https://example.org').searchParams.get('ids')!.split(',')).toEqual(ids.slice(0,100))
    expect(new URL(next.path, 'https://example.org').searchParams.get('ids')!.split(',')).toEqual(ids.slice(100))
    expect(next.next).toBeUndefined()
    expect(historyRequest({ conversationId: 'c', callIds: ids }, 'group')).toBeUndefined()
    const missingRun = { conversationId: 'c', callIds: ids }
    expect(historyRequest(missingRun, initialScope(missingRun))).toBeUndefined()
    const task = { conversationId:'b', taskId:'plan:a & b' }
    expect(initialScope(task)).toBe('task')
    expect(historyRequest(task,'task',{before:'id/1'})!.path).toBe(
      '/api/chat/conversations/b/calls?task=plan%3Aa+%26+b&before=id%2F1')
    expect(historyRequest({...task,taskId:''},'task')).toBeUndefined()
    expect(historyRequest(target, 'conversation')!.path).toBe('/api/chat/conversations/a%2Fb%3F/calls')
    expect(historyRequest(target, 'run', { before: 'id?x' })!.path).toMatch(/run=run%26123&before=id%3Fx$/)
    const rows = [example('n2'), example('n3')]
    const page = { calls: [example('n1'), example('n2')] }
    expect(mergePage(rows, page, false).map(c => c.id)).toEqual(['n1', 'n2', 'n3'])
    expect(mergePage(page.calls, { calls: rows }, true).map(c => c.id)).toEqual(['n1', 'n2', 'n3'])
  })

  it('requests the first matching issue or a related call chain without putting the target path in the URL', () => {
    const target = {conversationId:'thread',runId,attention:true}
    const first = historyRequest(target,'run')!
    expect(first.forward).toBe(true)
    expect(first.path).toMatch(/run=turn&status=attention$/)
    expect(historyRequest(target,'run',{after:'id/next'})!.path).toMatch(/status=attention&after=id%2Fnext$/)
    expect(historyRequest(target,'run',{before:'wrong-direction'})).toBeUndefined()
    const selection = {...emptyFilters,tool:'direct_read',related:'host-id',exactTarget:'private/file'}
    expect(historyRequest(target,'run',undefined,selection)!.path).toMatch(/run=turn&related=host-id$/)
    const cleared = historyRequest(target,'run',undefined,emptyFilters)!
    expect(cleared.forward).toBe(false)
    expect(cleared.path).toMatch(/calls\?run=turn$/)
    expect(historyRequest(target,'run',{after:'wrong-direction'},emptyFilters)).toBeUndefined()
  })

  it('combines actor, tool, term, outcome and local time filters with the full final minute', () => {
    const start = new Date(2025, 10, 7, 15, 40).getTime()
    const rows: CallDetail[] = [
      example('before',start-1), { ...example('a',start), agentId: 'writer', state: 'failed' },
      { ...example('b',start+59_999), agentId: 'writer' },
      { ...example('c',start+60_000), workerId: 'reader', permission: 'uncertain' },
    ]
    const matches = (options: Partial<typeof emptyFilters>) =>
      filterCalls(rows, { ...emptyFilters, ...options }, actorKey).map(c => c.id)
    expect(matches({ actor: 'writer', term: 'REPEATED.MD', tool: 'direct_read' })).toEqual(['a','b'])
    expect(matches({ term: 'writer', status: 'attention' })).toEqual(['a'])
    expect(matches({ status: 'uncertain', actor: 'worker:reader' })).toEqual(['c'])
    expect(matches({ start: '2025-11-07T15:40', end: '2025-11-07T15:40' })).toEqual(['a','b'])
    expect(matches({ tool: 'other' })).toEqual([])
  })

  it('keeps search terms and actor labels out of URLs and matches only visible metadata', () => {
    const call = { ...example('abc'), agentId:'audit', target:'hidden/token', shellCommand:'echo sensitive' }
    const choices = { actors:['audit'], verbs:[call] }
    const prepare = (term: string) => searchCalls({...emptyFilters,term}, choices, () => 'Éditeur', toolActionTitle)
    const selection = {...emptyFilters,body:prepare('private/file').body}
    const target = {conversationId:'thread',taskId:'task'}
    const next = historyRequest(target,'task',{after:'visible-id'},selection)!
    expect(next.path).toMatch(/calls\?task=task&after=visible-id$/)
    expect(next.forward).toBe(true)
    expect(JSON.parse(next.body!)).toMatchObject({term:'private/file'})
    expect(JSON.parse(prepare('e\u0301dit').body!)).toMatchObject({actors:['audit']})
    expect(JSON.parse(prepare('读取').body!).verbs).toHaveLength(1)
    const find = (term:string) => filterCalls([call], {...emptyFilters,term}, () => ['Éditeur','读取'])
    expect(find('e\u0301dit')).toEqual([call])
    expect(find('hidden')).toEqual([])
    expect(find('sensitive')).toEqual([])
    expect(find('abc')).toEqual([call])
    expect(searchCalls({...emptyFilters,term:'agent'}, {actors:Array.from({length:1025},(_,i)=>String(i)),verbs:[]},
      ()=>'agent',toolActionTitle)).toMatchObject({overflow:true,body:undefined})
  })

  it('rejects invalid local minutes and uses exact inclusive wall minutes across DST gaps and repeated times', () => {
    const old = process.env.TZ
    const minute = (time:string) => callRange(time,time).windows?.map(([from,to])=>[new Date(from).toISOString(),to-from])
    try {
      process.env.TZ = 'America/New_York'
      expect(callRange('2025-03-09T02:30','').error).toBeTruthy()
      expect(callRange('2025-02-30T08:00','').error).toBeTruthy()
      expect(callRange('2025-05-01T12:35','2025-05-01T12:34').error).toBeTruthy()
      expect(minute('2025-11-02T01:30')).toEqual([['2025-11-02T05:30:00.000Z',60000],['2025-11-02T06:30:00.000Z',60000]])
      expect(minute('2025-03-09T01:59')).toEqual([['2025-03-09T06:59:00.000Z',60000]])
      process.env.TZ = 'Australia/Lord_Howe'
      expect(minute('2025-04-06T01:45')).toEqual([['2025-04-05T14:45:00.000Z',60000],['2025-04-05T15:15:00.000Z',60000]])
      process.env.TZ = 'Asia/Kathmandu'
      expect(minute('2025-03-01 12:30')).toEqual([['2025-03-01T06:45:00.000Z',60000]])
    } finally {
      if (old === undefined) delete process.env.TZ
      else process.env.TZ = old
    }
  })
})
