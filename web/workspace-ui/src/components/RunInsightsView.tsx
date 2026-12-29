import { useMemo, useState, type CSSProperties } from 'react';
import { ChartNoAxesCombined, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ModelMetrics, RunInsights, ToolOutcome, ToolPhase } from '../../../../src/chat-insight-contract';
import { toolActionTitle } from '../live/call-labels';
import { useOpenCall } from '../live/call-view';
import type { Assistant } from '../live/contracts';
import { amount, duration, inputDelta, rate } from '../live/insight-format';
import { useInsightText } from '../live/insight-text';
import { useOpenComparison } from '../live/review-navigation';
import { collaborationTimeline } from '../live/timeline';
import { useRunInsights } from '../live/useRunInsights';
import { useWorkspaceData } from '../live/WorkspaceData';
import { RoppoSelect } from './ui/RoppoPrimitives';

type Usage = RunInsights['usage'];
type Tools = RunInsights['tools'];
const outcomes: Record<ToolOutcome, string> = {
  completed: '成功', running: '进行中', failed: '失败', mixed: '部分完成', denied: '已拒绝',
  cancelled: '已取消', pending: '等待确认', unknown: '结果未知',
};
const phases: Record<ToolPhase, string> = {
  response: '等待响应完成', enqueue: '进入队列', queue: '等待准入', dispatch: '准备调用',
  hostQueue: '启动宿主调用', execution: '宿主执行',
  receipt: '记录回执', handoff: '交接结果', nextInference: '等待下一次推理',
};

function InputChart({model, showName}: {model: ModelMetrics; showName: boolean}) {
  const t = useInsightText();
  const {samples} = model;
  const [step, setStep] = useState<number>();
  const [hover, setHover] = useState<number>();
  const last = samples.length - 1;
  if (last < 0) return null;
  const selected = samples.findIndex(item => item.step === step);
  const position = selected < 0 ? last : selected;
  const index = hover === undefined ? position : Math.min(hover, last);
  const sample = samples[index];
  const max = Math.max(1, ...samples.map(item => item.input));
  const showCache = samples.every(item => item.cached !== undefined);
  const delta = inputDelta(samples, index);
  const description = [
    t('第 {n} 次', sample.step), t('输入') + ' ' + amount(sample.input),
    delta && t('较上次') + ' ' + delta,
    sample.preflight && t('发送前计数'),
    sample.cached !== undefined && t('其中命中') + ' ' + amount(sample.cached),
  ].filter(Boolean).join(' · ');
  const move = (to: number) => {
    if (to < 0 || to > last) return;
    setHover(undefined);
    setStep(to === last ? undefined : samples[to].step);
  };
  return (
    <>
      <div className="rpi-heading rpi-plot-heading">
        <h4>{t('每次推理的输入')}</h4>
        {showName && model.model && <span className="rpi-ellipsis" title={model.model}>{model.model}</span>}
        {last > 0 && <div className="rpi-chart-steps">
          <button type="button" aria-label={t('上一次推理')} disabled={position === 0}
            onClick={() => move(position - 1)}><ChevronLeft size={14} /></button>
          <span>{sample.step} / {model.promptSteps}</span>
          <button type="button" aria-label={t('下一次推理')} disabled={position === last}
            onClick={() => move(position + 1)}><ChevronRight size={14} /></button>
        </div>}
      </div>
      {last > 0 && (
        <div className="rpi-chart" style={{'--rpi-step': 100 / samples.length + '%'} as CSSProperties}>
          {samples.map((item, i) => (
            <div key={item.step} aria-hidden data-current={i === index || undefined}>
              <i style={{height: 100 * item.input / max + '%'}}>
                {showCache && item.input > 0 && <i style={{height: 100 * item.cached! / item.input + '%'}} />}
              </i>
            </div>
          ))}
          <input type="range" min={0} max={last} value={position}
            aria-label={t('每次推理的输入')} aria-valuetext={description}
            onPointerMove={event => {
              if (event.pointerType !== 'mouse' || event.buttons) return;
              const {left, width} = event.currentTarget.getBoundingClientRect();
              setHover(Math.max(0, Math.floor(samples.length * (event.clientX - left) / width)));
            }}
            onPointerLeave={() => setHover(undefined)}
            onKeyDown={() => setHover(undefined)}
            onChange={event => move(event.currentTarget.valueAsNumber)} />
        </div>
      )}
      <div className="rpi-chart-label">
        {last === 0 && <span>{t('第 {n} 次', sample.step)}</span>}
        <span>{t('输入')} <b>{amount(sample.input)}</b></span>
        {delta && <span>{t('较上次')} <b>{delta}</b></span>}
        {sample.preflight && <span>{t('发送前计数')}</span>}
        {sample.cached !== undefined && <span data-cache={last > 0 && showCache || undefined}>{t('其中命中')} <b>{amount(sample.cached)}</b></span>}
      </div>
    </>
  );
}

function TokenUsage({usage, assistants}: {usage: Usage; assistants: Assistant[]}) {
  const t = useInsightText();
  const [activity, select] = useState('');
  const models = usage.models.filter(item => item.samples.length > 0);
  const model = models.find(item => item.activityId === activity)
    ?? models.find(item => item.role === 'direct' || item.role === 'router') ?? models[0];
  const options = models.map((item, index) => {
    const agent = item.agentId && assistants.find(row => row.id === item.agentId || row.assistantId === item.agentId);
    const name = item.role === 'subagent' ? (agent && agent.name) || t('子智能体')
      : item.role === 'worker' ? item.workerId || t('协作成员') : t('主助理');
    return {
      value: item.activityId, label: [name, item.model, '#' + (models.length - index)].filter(Boolean).join(' · '),
      hint: amount(item.totalTokens) + ' tokens',
    };
  });
  if (!usage.steps) return <p className="rpi-note">{t('这个回合暂时没有用量记录。')}</p>;
  return (
    <>
      <dl className="rpi-tokens" aria-label={t('所有助理')} title={t('仅计入模型已上报的用量，包含重试和摘要。')}>
        <div><dt>{t('总计')}</dt><dd>{amount(usage.totalTokens)} <small>tokens</small></dd></div>
        <div><dt>{t('输入')}</dt><dd>{amount(usage.inputTokens)}</dd></div>
        <div><dt>{t('其中命中')}</dt><dd>{amount(usage.cachedInputTokens)}
          {usage.cachePercent !== null && <small> {rate(usage.cachePercent)}</small>}</dd></div>
        <div><dt>{t('输出')}</dt><dd>{amount(usage.outputTokens)}</dd></div>
      </dl>
      {usage.partial && <p className="rpi-note">{t('部分数据')} · {t('仅计入模型已上报的用量，包含重试和摘要。')}</p>}
      {model && <>
        {models.length > 1 && <div className="rpi-heading rpi-model">
          <RoppoSelect ariaLabel={t('选择模型调用')} options={options}
            value={model.activityId} onChange={select} />
        </div>}
        <InputChart key={model.activityId} model={model} showName={models.length === 1} />
        {(model.samples.length < model.promptSteps || model.compactions > 0 || !!model.retries) && <p className="rpi-note">
          {[!!model.retries && t('模型重试 {n} 次，仅显示最后一次尝试的输入', model.retries),
            model.samples.length < model.promptSteps && t('输入记录 {n} 条', model.samples.length + '/' + model.promptSteps),
            model.compactions > 0 && t('已记录 {n} 次摘要请求', model.compactions)].filter(Boolean).join(' · ')}
        </p>}
      </>}
      {usage.modelsTruncated && <p className="rpi-note">{t('可查看最近 24 次模型调用。')}</p>}
    </>
  );
}

function ToolUsage({tools, conversationId, runId}: {tools: Tools; conversationId: string; runId: string}) {
  const t = useInsightText();
  const open = useOpenCall();
  const [all, expand] = useState(false);
  const target = {conversationId, runId};
  const {groups, longest, phases: observations} = tools;
  const issues = (Object.keys(outcomes) as ToolOutcome[]).filter(key =>
    key !== 'completed' && key !== 'running' && tools[key] > 0);
  const topDuration = Math.max(1, groups[0]?.activeMs ?? 0);
  const toolName = (name: string) => {
    const label = toolActionTitle({name});
    return typeof label === 'string' && label !== '调用工具' ? t(label) : name;
  };
  if (!tools.count) return <p className="rpi-note">{t('本回合未记录工具调用。')}</p>;
  return (
    <>
      <div className="rpi-heading rpi-tools-heading">
        <h4>{t('工具调用')} <span>{amount(tools.count)}</span></h4>
        {tools.running > 0 && <span>{t('进行中')} {tools.running}</span>}
        {!!issues.length && <button type="button" className="rpi-issues" title={t('查看需关注的调用')}
          onClick={() => open({...target, attention: true})}>
          {issues.map(key => <span key={key}>{t(outcomes[key])} {tools[key]}</span>)}
          <ChevronRight size={13} />
        </button>}
        <button type="button" className="rpi-link" onClick={() => open(target)}>
          {t('查看调用')} <ChevronRight size={14} />
        </button>
      </div>
      {tools.activeMs !== null
        ? <div className="rpi-between rpi-tool-amounts">
            <span>{t('工具活跃')} <b>{duration(tools.activeMs, t)}</b></span>
            <span>{t('其中重叠')} <b>{duration(tools.parallelMs, t)}</b></span>
            {tools.partial && <span>{t('计时覆盖')} {tools.measured}/{tools.count}</span>}
          </div>
        : <p className="rpi-note">{t('未记录完整的起止时间。')}</p>}
      {(all ? groups : groups.slice(0, 3)).map(row => (
        <button key={row.name} type="button" className="rpi-tool-row"
          onClick={() => open({...target, tool: row.name})}>
          <span className="rpi-ellipsis" title={row.name}>
            {toolName(row.name)}{toolName(row.name) !== row.name && <small> {row.name}</small>}
          </span>
          <span>{t('{n} 次', row.count)}</span>
          <span className="rpi-track" aria-hidden data-missing={row.activeMs === null || undefined}>
            <i style={{transform: 'scaleX(' + (row.activeMs ?? 0) / topDuration + ')'}} />
          </span>
          <span>{duration(row.activeMs, t)}
            {row.measured !== undefined && row.measured > 0 && row.measured < row.count &&
              <small>{t('计时覆盖')} {row.measured}/{row.count}</small>}
          </span>
          <ChevronRight size={13} />
        </button>
      ))}
      {groups.length > 3 && <button className="rpi-link" type="button" aria-expanded={all}
        onClick={() => expand(!all)}>
        {all ? t('收起') : t('展开其余 {n} 项', groups.length - 3)}
      </button>}
      {tools.groupsTruncated && all && <p className="rpi-note">{t('仅列出活跃时间最长的 24 种工具。')}</p>}
      {tools.activeMs !== null && <p className="rpi-note">{t('同时执行的时段只计算一次，重叠含嵌套调用。')}</p>}
      {longest && <button type="button" className="rpi-phase-row"
        onClick={() => open({...target, callId: longest.callId})}>
        <span>{t('最长调用')}</span>
        <span className="rpi-ellipsis" title={longest.name}>{toolName(longest.name)}</span>
        <span>{duration(longest.ms, t)}</span>
        <ChevronRight size={13} />
      </button>}
      {observations.length > 0 && <details className="rpi-fold">
        <summary><ChevronRight size={14} /><span>{t('各阶段最长耗时')}</span></summary>
        {observations.map(({phase, count, longest}) => (
          <button type="button" key={phase} className="rpi-phase-row"
            onClick={() => open({...target, callId: longest.callId})}>
            <span>{t(phases[phase])} <small>· {t('{n} 次', count)}</small></span>
            <span className="rpi-ellipsis" title={longest.name}>{toolName(longest.name)}</span>
            <span>{duration(longest.ms, t)}</span>
            <ChevronRight size={13} />
          </button>
        ))}
        <p className="rpi-note">{t('每行取单次最大值，可能来自不同调用。执行时间可能包含授权等待。')}</p>
      </details>}
    </>
  );
}

export function RunInsightsView({refresh, retry}: {refresh: number; retry: () => void}) {
  const t = useInsightText();
  const live = useWorkspaceData();
  const compare = useOpenComparison();
  const selected = live?.selected;
  const [pinned, select] = useState<string>();
  const current = live?.current;
  const conversationId = current?.conversation.id ?? '';
  const latest = current?.run?.id;
  const round = useMemo(() => current && collaborationTimeline(current, pinned ?? latest, live?.contextHistory),
    [current, latest, pinned, live?.contextHistory]);
  const runId = round?.id ?? '';
  const revision = [current?.run?.state, round?.running,
    ...(round?.calls ?? []).map(call => [call.id, call.state, call.endedAt, call.usageRevision,
      'permission' in call ? call.permission : ''].join(':'))].join('|');
  const {loading, value, failed, missing} = useRunInsights(conversationId, runId, revision, refresh);
  const options = round?.choices.map(item => ({
    value: item.id,
    label: new Date(item.createdAt).toLocaleString([], {month:'numeric', day:'numeric',
      hour:'2-digit', minute:'2-digit', hour12:false}) + (item.title ? ' · ' + item.title : ''),
    hint: item.background ? t('后台运行中') : item.id === latest ? t('最新回合') : undefined,
  })) ?? [];
  return (
    <section className="rpi-run" aria-label={t('回合分析')} aria-busy={!!loading}>
      <header className="rpi-heading">
        <h3>{t('回合分析')}</h3>
        {options.length > 1 && <RoppoSelect ariaLabel={t('选择分析回合')} options={options}
          value={runId} onChange={id => select(id === latest ? undefined : id)} />}
        {options.length === 1 && <span className="rpi-ellipsis" title={options[0].label}>{options[0].label}</span>}
        {selected && <button type="button" className="rpi-history" title={t('运行对比')} aria-label={t('运行对比')}
          onClick={event => compare({conversationId: selected}, event.currentTarget)}>
          <ChartNoAxesCombined size={16} aria-hidden />
        </button>}
      </header>
      {live?.canLoadOlder && <button className="rpi-link" type="button" disabled={live.loadingEarlier}
        onClick={() => void live.loadOlder().catch(() => live.report(t('暂时无法读取回合数据')))}>
        {t(live.loadingEarlier ? '正在读取…' : '加载更早的回合')}
      </button>}
      {missing && <p className="rpi-note" role="status">{t('这个回合没有可用的执行记录。')}</p>}
      {!value && !failed && !missing && <p className="rpi-note" role="status">
        {t(!current || loading ? '正在读取…' : '发送消息后即可查看回合数据。')}
      </p>}
      {failed && <div className="rpi-between" role="status">
        <span>{t('暂时无法读取回合数据')}</span>
        <button className="rpi-link" type="button" onClick={retry}>{t('重试')}</button>
      </div>}
      {value && <div key={value.runId} className="rpi-content">
        <div className="rpi-between rpi-note">
          <span>{t('所有助理')} · {t('含后台任务')}</span>
          {value.elapsedMs !== null && <span>{t('执行跨度')} {duration(value.elapsedMs, t)}</span>}
        </div>
        {value.truncated && <p className="rpi-note">{t('仅统计最近的 4,096 条活动。')}</p>}
        <TokenUsage usage={value.usage} assistants={round?.assistants ?? []} />
        <ToolUsage tools={value.tools} conversationId={conversationId} runId={runId} />
      </div>}
    </section>
  );
}
