import { useState } from 'react';
import { useOpenComparison } from '../live/review-navigation';
import { ChartNoAxesCombined, ChevronRight, RefreshCw } from 'lucide-react';
import { contextWindowLabel, type ContextComposition, type ContextUsageSnapshot } from '../data/harness';
import { useWorkspaceData } from '../live/WorkspaceData';
import { amount, rate } from '../live/insight-format';
import { useInsightText } from '../live/insight-text';
import { RoppoSelect } from './ui/RoppoPrimitives';
import { RunInsightsView } from './RunInsightsView';
import './context-usage.css';

type ContextProps = {usage: ContextUsageSnapshot; onCompactContext: () => void};
const compaction = {running: '正在压缩上下文', completed: '上下文已压缩', unchanged: '上下文未缩减', failed: '压缩未完成'};
const parts: [keyof ContextComposition, string][] = [
  ['system', '系统提示词'], ['tools', '工具与 MCP'], ['memory', '记忆'], ['conversation', '对话与请求'],
  ['attachments', '附件引用'], ['toolOutput', '工具输出'], ['reasoning', '推理'],
];

function InputBreakdown({composition, budget}: Pick<ContextUsageSnapshot, 'composition' | 'budget'>) {
  const t = useInsightText();
  const groups = parts.flatMap(([key, label]) => {
    const bytes = composition?.[key] ?? 0;
    return bytes > 0 ? [{key, label, bytes}] : [];
  }).sort((a, b) => b.bytes - a.bytes);
  const total = groups.reduce((sum, row) => sum + row.bytes, 0);
  if (!groups.length && !budget) return null;
  return (
    <details className="rpi-fold">
      <summary>
        <ChevronRight size={14} />
        <span>{t(total ? '发送前的输入' : '宿主上下文预算')}</span>
        <span>{amount(total || budget?.bytes)} B</span>
      </summary>
      {groups.map(row => (
        <div key={row.key} className="rpi-byte-row">
          <span>{t(row.label)}</span>
          <span className="rpi-track" aria-hidden><i style={{transform: 'scaleX(' + row.bytes / total + ')'}} /></span>
          <span>{amount(row.bytes)} B</span>
        </div>
      ))}
      {total > 0 && <p className="rpi-note">{t('不含后端追加的历史和工具结果。')}</p>}
      {budget && (
        <>
          <div className="rpi-between">
            <span>{t('宿主上下文预算')}</span>
            <span>{amount(budget.bytes + budget.reservedBytes)} / {amount(budget.maxBytes)} B</span>
          </div>
          {budget.maxBytes > 0 && <div className="rpi-track" aria-hidden>
            <i style={{width: (100 * budget.bytes / budget.maxBytes) + '%'}} />
            <i style={{width: (100 * budget.reservedBytes / budget.maxBytes) + '%'}} />
          </div>}
          <p className="rpi-note">{t('其中预留')} {amount(budget.reservedBytes)} B</p>
        </>
      )}
    </details>
  );
}

function WindowUsage({usage, onCompactContext, disabled, problem}: ContextProps & {disabled: boolean; problem?: boolean}) {
  const t = useInsightText();
  const [actorId, select] = useState('');
  const actors = usage.teamActors ?? [];
  const actor = actors.find(item => item.id === actorId);
  const current = actor ?? usage;
  const {capacity, inputTokens: used, cachedInputTokens: cached} = current;
  const percent = used !== null && capacity > 0 ? 100 * used / capacity : null;
  const cache = cached !== null && used !== null && cached <= used ? cached : null;
  const source = !actor && contextWindowLabel(usage.capacitySource);
  const oldReading = (!actor && usage.previous) || (problem && used !== null);
  const caption = t(oldReading ? '最近一次测量' : '当前窗口');
  const refresh = t('刷新上下文用量');
  const actorOptions = [
    {value:'', label:[t('主助理'), usage.model].filter(Boolean).join(' · ')},
    ...actors.map(item => ({
      value:item.id,
      label:[item.name === '子智能体' ? t('子智能体') : item.name, item.model].filter(Boolean).join(' · '),
      hint:[item.taskLabel, item.startedAt && new Date(item.startedAt).toLocaleString([], {
        month: 'numeric', day:'numeric', hour:'2-digit', minute:'2-digit',
      })].filter(Boolean).join(' · '),
    })),
  ];
  return (
    <section className="rpi-window" aria-label={caption}>
      <header className="rpi-heading">
        <h3>{caption}</h3>
        {actors.length > 0 && <RoppoSelect options={actorOptions} value={actor?.id ?? ''} onChange={select}
          ariaLabel={t('上下文来源')} />}
        {current.model && <span className="rpi-ellipsis" title={current.model}>{current.model}</span>}
        <button className="rpi-refresh" type="button" disabled={disabled} onClick={onCompactContext}
          aria-label={refresh} title={refresh}>
          <RefreshCw size={15} />
        </button>
      </header>
      {problem && <p className="rpi-note" role="status">{t('上下文数据未能更新，请刷新重试。')}</p>}
      <div className="rpi-between">
        <span className="rpi-amount">
          <strong>{amount(used)}</strong>
          {capacity > 0 ? ' / ' + amount(capacity) + ' tokens' : used !== null && ' tokens'}
        </span>
        {percent !== null
          ? <span>{rate(percent)}</span>
          : <span className="rpi-note">{t(used === null ? '暂未上报输入量' : '窗口上限未知')}</span>}
      </div>
      {percent !== null && <div className="rpi-track rpi-window-track" role="progressbar"
        aria-label={t('窗口用量')} aria-valuemin={0} aria-valuemax={capacity} aria-valuenow={Math.min(used!, capacity)}
        aria-valuetext={amount(used) + ' / ' + amount(capacity) + ' tokens'}>
        <i style={{transform: 'scaleX(' + Math.min(1, percent / 100) + ')'}} />
      </div>}
      <div className="rpi-between rpi-note">
        {used !== null && <span>{cache === null ? t('缓存数据未上报') : <>
          {t('缓存命中')} <b>{amount(cache)}</b>{used > 0 && ' · ' + rate(100 * cache / used)}
        </>}</span>}
        {used !== null && capacity > 0 && <span data-over={used > capacity || undefined}>
          {t(used > capacity ? '超出' : '剩余')} <b>{amount(Math.abs(capacity - used))}</b> tokens
        </span>}
      </div>
      {(source || current.preflight || (!actor && usage.compaction)) &&
        <p className="rpi-note">{[source && t(source), current.preflight && t('发送前计数'),
          !actor && usage.compaction && t(compaction[usage.compaction])].filter(Boolean).join(' · ')}</p>}
      <InputBreakdown key={actor?.id ?? ''} composition={current.composition} budget={actor ? undefined : usage.budget} />
    </section>
  );
}

export function RoppoContextUsageView({usage, onCompactContext}: ContextProps) {
  const live = useWorkspaceData();
  const t = useInsightText();
  const compare = useOpenComparison();
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh(count => count + 1);
  return (
    <div className="rp-insights" key={live?.selected ?? 'initial'}>
      <WindowUsage usage={usage} disabled={!live?.selected} problem={live?.contextProblem}
        onCompactContext={() => { reload(); onCompactContext(); }} />
      {live?.selected && <button type="button" className="rpi-link rpi-history" onClick={() => compare({conversationId: live.selected!})}>
        <ChartNoAxesCombined size={15} aria-hidden />{t('运行对比')}<ChevronRight size={14} aria-hidden />
      </button>}
      {live?.selected && <RunInsightsView refresh={refresh} retry={reload} />}
    </div>
  );
}
