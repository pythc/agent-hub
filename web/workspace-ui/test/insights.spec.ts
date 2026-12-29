import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { RoppoContextUsageView } from '../src/components/ContextUsageView.tsx'
import type { ContextUsageSnapshot } from '../src/data/harness.ts'
import { amount, duration, inputDelta, rate } from '../src/live/insight-format.ts'
import { contextUsage } from '../src/live/projection.ts'
import { useRunInsights } from '../src/live/useRunInsights.ts'
import { useWorkspaceData } from '../src/live/WorkspaceData.ts'

vi.mock('../src/live/WorkspaceData.ts', () => ({useWorkspaceData: vi.fn()}))
vi.mock('../src/live/useRunInsights.ts', () => ({useRunInsights: vi.fn()}))
vi.mock('../src/live/interfacePreferences.ts', () => ({useInterfacePreferences: () => ({language:'zh'})}))

const render = (usage: ContextUsageSnapshot) =>
  renderToStaticMarkup(createElement(RoppoContextUsageView, {usage, onCompactContext: vi.fn()}))

it('keeps missing measurements distinct from zeros and never implies savings across an unknown step', () => {
  const t = (s:string) => s
  expect(amount(null)).toBe('—')
  expect(amount(0)).toBe('0')
  expect(rate(.001)).toBe('<0.1%')
  expect(rate(99.999)).toBe('>99.9%')
  expect(rate(100)).toBe('100%')
  expect(duration(0,t)).toBe('0 毫秒')
  expect(duration(1000,t)).toBe('1 秒')
  expect(duration(61000,t)).toBe('1 分 1 秒')
  expect(duration(null,t)).toBe('—')
  const samples = [{step:1,input:100},{step:2,input:201},{step:4,input:130},{step:5,input:40}]
  expect(inputDelta(samples,0)).toBeUndefined()
  expect(inputDelta(samples,1)).toBe('+101')
  expect(inputDelta(samples,2)).toBeUndefined()
  expect(inputDelta(samples,3)).toBe('-90')
})

it('does not project a missing actor cache count as a miss or duplicate the current actor', () => {
  const actor = {role:'router',agentId:null,workerId:null,activity:'a',model:'A',inputTokens:100,cachedInputTokens:null,capacity:null}
  const usage = contextUsage({...actor, previous:true},[actor,{...actor,activity:'b'},{...actor,activity:'c',cachedInputTokens:0}])
  expect(usage.teamActors?.map(item => [item.id,item.cachedInputTokens])).toEqual([['b',null],['c',0]])
  expect(usage.previous).toBe(true)
})

it('separates token capacity from prepared byte size, and never invents a window or cache', () => {
  const input = {model:'demo',inputTokens:500,cachedInputTokens:null,capacity:0,previous:true,
    composition:{system:3200,tools:1024,memory:64,conversation:0,attachments:0,toolOutput:0,reasoning:0}}
  const missing = render(input)
  expect(missing).toContain('最近一次测量')
  expect(missing).toContain('窗口上限未知')
  expect(missing).toContain('缓存数据未上报')
  expect(missing).toContain('4,288 B')
  expect(missing).toContain('3,200 B')
  expect(missing).not.toContain('剩余窗口')
  expect(missing).not.toContain('<details')
  expect(missing).not.toContain('role="progressbar"')
  const measured = render({...input,capacity:1000,cachedInputTokens:125})
  expect(measured).toContain('aria-valuenow="500"')
  expect(measured).toContain('aria-valuemax="1000"')
  expect(measured).toContain('Cache 命中 25%')
  expect(measured).toContain('tokens · 50%')
  expect(measured).toContain('500 tokens</dd>')
  expect(measured).toContain('width:50%')
  const over = render({...input,capacity:400})
  expect(over).toContain('超出')
  expect(over).toContain('100 tokens</dd>')
  expect(over).toContain('aria-valuenow="400"')
  expect(over).not.toContain('剩余窗口')
})

it('falls back to reported tokens without a byte breakdown and keeps zero distinct from a missing reading', () => {
  const input = {model:'demo',inputTokens:0,cachedInputTokens:0,capacity:8192,
    budget:{bytes:0,reservedBytes:0,maxBytes:0}}
  const zero = render(input)
  expect(zero).toContain('模型上报输入')
  expect(zero).toContain('0 tokens</dd>')
  expect(zero).toContain('8,192 tokens</dd>')
  expect(zero).toContain('宿主上下文预算')
  expect(zero).not.toMatch(/NaN|Infinity/)
  const missing = render({...input,inputTokens:null,cachedInputTokens:null})
  expect(missing).toContain('暂未上报输入量')
  expect(missing).not.toContain('剩余窗口')
  expect(missing).not.toContain('role="progressbar"')
})

it('shows scoped call links and sample count from the visible turn, then drops turn data on failure', () => {
  const current = {conversation:{id:'chat'},run:{id:'run',createdAt:100},messages:[],calls:[]}
  vi.mocked(useWorkspaceData).mockReturnValue({selected:'chat',current} as ReturnType<typeof useWorkspaceData>)
  const usage = {model:'model',inputTokens:30,capacity:500,cachedInputTokens:0}
  const data = {runId:'run',elapsedMs:800,usage:{inputTokens:100,outputTokens:30,cachedInputTokens:20,
    cachePercent:20,totalTokens:130,steps:2,models:[{activityId:'a',model:'model',role:'direct',promptSteps:2,retries:1,
      samples:[{step:1,input:40,cached:20},{step:2,input:60,cached:0}]}]},
    tools:{count:2,failed:1,activeMs:120,parallelMs:20,groups:[{name:'read',count:2,measured:1,activeMs:120}],
      longest:{name:'read',callId:'tool-id',ms:80},phases:[]}}
  vi.mocked(useRunInsights).mockReturnValue({key:'key',value:data} as ReturnType<typeof useRunInsights>)
  const summary = render(usage)
  expect(useRunInsights).toHaveBeenCalledWith('chat','run',expect.any(String),0)
  expect(summary).toContain('模型重试 1 次')
  expect(summary).toContain('计时覆盖 1/2')
  expect(summary).toContain('上一次推理')
  expect(summary).toContain('下一次推理')
  expect(summary).toContain('查看调用')
  expect(summary).toContain('失败 1')
  expect(summary).toContain('最长调用')
  expect(summary).toContain('较上次 +20')
  expect(summary).toContain('20%')
  vi.mocked(useRunInsights).mockReturnValue({key:'key',failed:true})
  expect(render(usage)).toContain('重试')
  expect(render(usage)).not.toContain('查看调用')
  vi.mocked(useWorkspaceData).mockReturnValue({selected:'chat',current,contextProblem:true} as ReturnType<typeof useWorkspaceData>)
  expect(render(usage)).toContain('上下文数据未能更新')
  expect(render(usage)).toContain('最近一次测量')
})
