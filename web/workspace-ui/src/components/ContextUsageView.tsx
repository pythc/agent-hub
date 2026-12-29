import { useState } from 'react';
import { agentDisplayName } from '../data/bots';
import { contextWindowLabel, type ContextComposition, type ContextUsageSnapshot } from '../data/harness';
import { useWorkspaceData } from '../live/WorkspaceData';
import { amount, rate } from '../live/insight-format';
import { useInsightText } from '../live/insight-text';
import { RoppoSelect } from './ui/RoppoPrimitives';
import { RunInsightsView } from './RunInsightsView';
import './context-usage.css';

type ContextProps = {usage: ContextUsageSnapshot; onCompactContext: () => void};
const compaction = {running: '正在压缩上下文', completed: '上下文已压缩', unchanged: '上下文未缩减', failed: '压缩未完成'};
const parts: [keyof ContextComposition, string, number][] = [
  ['system', '系统提示词', 100], ['tools', '工具与 MCP', 83], ['memory', '记忆', 61],
  ['conversation', '对话与请求', 74], ['attachments', '附件引用', 41],
  ['toolOutput', '工具输出', 48], ['reasoning', '推理', 67],
];

type Reading = Pick<ContextUsageSnapshot, 'composition' | 'inputTokens' | 'capacity' | 'preflight'>;

function InputBreakdown({current}: {current: Reading}) {
  const {composition, inputTokens: used, capacity, preflight} = current;
  const t = useInsightText();
  const [highlight, setHighlight] = useState<string>();
  const measured = used !== null && capacity > 0;
  const groups = parts.flatMap(([key, label, ink]) => {
    const bytes = composition?.[key] ?? 0;
    const color = 'color-mix(in srgb, var(--rpi-ink) ' + ink + '%, var(--roppo-surface))';
    return bytes > 0 ? [{key, label, value: bytes, unit: 'B', color}] : [];
  });
  const total = groups.reduce((sum, row) => sum + row.value, 0);
  const description = total ? t('发送前的输入') + ' · ' + amount(total) + ' B' : t('窗口用量');
  const input = total ? groups : used === null ? [] : [{
    key: 'input', label: preflight ? '输入' : '模型上报输入', value: used, unit: 'tokens', color: 'var(--rpi-ink)',
  }];
  const cells = measured ? [...input, {
    key: 'free', label: used > capacity ? '超出' : '剩余窗口', value: Math.abs(capacity - used), unit: 'tokens',
    color: used > capacity ? 'var(--workspace-danger, #b83a39)' : 'var(--workspace-border, #e6e6eb)',
  }] : input;
  if (!cells.length) return null;
  const active = cells.some(row => row.key === highlight) ? highlight : undefined;

  // Only the outer fill measures tokens. The shades within it reflect prepared bytes.
  return (
    <>
      {measured && <div>
        <div className="rpi-window-track" role="progressbar" aria-label={t('窗口用量')}
          aria-valuemin={0} aria-valuemax={capacity} aria-valuenow={Math.min(used, capacity)}
          aria-valuetext={amount(used) + ' / ' + amount(capacity) + ' tokens'}>
          <div style={{width: Math.min(100, 100 * used / capacity) + '%'}}>
            {input.map(row => <i key={row.key} style={{flexGrow: row.value, background: row.color}}
              data-muted={active && active !== row.key || undefined} />)}
          </div>
        </div>
        <div className="rpi-scale" aria-hidden>
          {[0, 25, 50, 75, 100].map(tick => <span key={tick}>{tick}%</span>)}
        </div>
      </div>}
      <dl className="rpi-grid" aria-label={description}>
        {cells.map(row => (
          <div key={row.key} className="rpi-cell" tabIndex={measured && used > 0 ? 0 : undefined}
            title={row.unit === 'B' ? description + ' · ' + t('不含后端追加的历史和工具结果。') : undefined}
            onPointerEnter={() => setHighlight(row.key)} onPointerLeave={() => setHighlight(undefined)}
            onFocus={() => setHighlight(row.key)} onBlur={() => setHighlight(undefined)}>
            <dt><i style={{background: row.color}} />{t(row.label)}</dt>
            <dd>{amount(row.value)} {row.unit}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function WindowUsage({usage, onCompactContext}: ContextProps) {
  const live = useWorkspaceData();
  const t = useInsightText();
  const [actorId, select] = useState('');
  const actors = usage.teamActors ?? [];
  const actor = actors.find(item => item.id === actorId);
  const current = actor ?? usage;
  const {capacity, inputTokens: used, cachedInputTokens: cached} = current;
  const percent = used !== null && capacity > 0 ? 100 * used / capacity : null;
  const cache = cached !== null && used !== null && cached <= used ? cached : null;
  const budget = !actor && usage.budget;
  const source = !actor && contextWindowLabel(usage.capacitySource);
  const oldReading = (!actor && usage.previous) || (live?.contextProblem && used !== null);
  const caption = t(oldReading ? '最近一次测量' : '当前窗口');
  const notes = [oldReading && caption, source && t(source), current.preflight && t('发送前计数'),
    !actor && usage.compaction && t(compaction[usage.compaction])].filter(Boolean);
  const lead = live?.current?.conversation.agentName || agentDisplayName;
  const actorOptions = [
    {value: '', label: lead, hint: [t('主助理'), usage.model].filter(Boolean).join(' · ')},
    ...actors.map(item => ({
      value: item.id, label: item.name === '子智能体' ? t('子智能体') : item.name,
      hint: [item.model, item.taskLabel, item.startedAt && new Date(item.startedAt).toLocaleString([], {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      })].filter(Boolean).join(' · '),
    })),
  ];
  return (
    <section className="rpi-window" aria-label={caption}>
      <header className="rpi-source">
        <span className="rpi-ellipsis" title={current.model}>{current.model}</span>
        <RoppoSelect options={actorOptions} value={actor?.id ?? ''} onChange={select} ariaLabel={t('上下文来源')} />
      </header>
      {live?.contextProblem && <p className="rpi-note" role="status">{t('上下文数据未能更新，请刷新重试。')}</p>}
      <div className="rpi-between">
        <span className="rpi-amount">
          <strong>{amount(used)}</strong>{' '}
          {capacity > 0 ? '/ ' + amount(capacity) + ' tokens' : used !== null && 'tokens'}
          {percent !== null ? ' · ' + rate(percent) : ' · ' + t(used === null ? '暂未上报输入量' : '窗口上限未知')}
        </span>
        {used !== null && (cache === null ? <span className="rpi-note">{t('缓存数据未上报')}</span> :
          <span className="rpi-cache" title={amount(cache) + ' tokens'}>
            {t('Cache 命中')} {used > 0 ? rate(100 * cache / used) : amount(cache) + ' tokens'}
          </span>)}
      </div>
      {!!notes.length && <p className="rpi-note">{notes.join(' · ')}</p>}
      <InputBreakdown key={actor?.id ?? ''} current={current} />
      {budget && <div className="rpi-budget">
        <div className="rpi-between">
          <span>{t('宿主上下文预算')}</span>
          <span title={t('其中预留') + ' ' + amount(budget.reservedBytes) + ' B'}>
            {amount(budget.bytes + budget.reservedBytes)} / {amount(budget.maxBytes)} {t('字节')}
          </span>
        </div>
        {budget.maxBytes > 0 && <div className="rpi-track" aria-hidden>
          <i style={{width: (100 * budget.bytes / budget.maxBytes) + '%'}} />
          <i style={{width: (100 * budget.reservedBytes / budget.maxBytes) + '%'}} />
        </div>}
      </div>}
      <button type="button" className="rpi-refresh" disabled={!live?.selected} onClick={onCompactContext}>
        {t('刷新上下文用量')}
      </button>
    </section>
  );
}

export function RoppoContextUsageView({usage, onCompactContext}: ContextProps) {
  const live = useWorkspaceData();
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh(count => count + 1);
  return (
    <div className="rp-insights" key={live?.selected ?? 'initial'}>
      <WindowUsage usage={usage} onCompactContext={() => { reload(); onCompactContext(); }} />
      {live?.selected && <RunInsightsView refresh={refresh} retry={reload} />}
    </div>
  );
}
