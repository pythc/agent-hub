import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChartNoAxesCombined, ChevronDown, ClipboardList, ListTree, RefreshCw, Search } from 'lucide-react';
import { useReducedMotionConfig } from 'framer-motion';
import { useComparisonText } from '../live/comparison-text';
import { amount, duration } from '../live/insight-format';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useOpenCall, useOpenTasks, useReviewActive, type ComparisonTarget } from '../live/review-navigation';
import { useComparisonHistory } from '../live/useComparisonHistory';
import {
  breakdown, byScope, callCounts, comparisonSince, finished, matchesResult, repeatedInputs, summarize,
  type Breakdown, type ResultFilter, type Row,
} from '../live/run-comparison';
import { estimatedCost, formatEstimatedCost, type UnitRates } from '../live/usage-price';
import { toolActionTitle } from '../live/call-labels';
import { PriceAssumptions } from './PriceAssumptions';
import './run-comparison.css';

const states = {
  complete: '已结束', working: '进行中', waiting: '等待中', failed: '失败', cancelled: '已取消', unknown: '结果未知',
};
const origins = { initial: '首问', continuation: '续问', project: '项目', branch: '分支', remote: '远程操作', other: '其他来源' };
const axes = { model: '按模型', version: '按版本', date: '按日期', tool: '按工具' };
const measures = {
  time: '耗时', result: '请求结果', retry: '重试与等待', usage: '用量', delivery: '交付与审阅',
  calls: '工具结果', acceptance: '验收',
};
const filters: Record<ResultFilter, string> = {
  all: '所有结果', attention: '需要关注', failed: '失败', mixed: '部分成功', unknown: '结果未知',
  denied: '调用被拒绝', cancelled: '已取消', unaccepted: '验收未通过或证据不足', noVerdict: '未记录验收',
};
type Measure = keyof typeof measures;
const columns = {
  time: ['样本', '耗时中位数', 'P90', '计时样本'],
  result: ['样本', '已结束 / 失败', '取消 / 未知', '失败调用 / 调用'],
  retry: ['样本', '重试后结束 / 曾重试', '重试数 / 有记录', '有审批的等待中位数'],
  usage: ['样本', 'Token 中位数', '估价中位数', '用量样本'],
  delivery: ['样本', '发布文件', '同意 / 拒绝', '待审阅'],
  tool: ['调用', '活跃中位数', 'P90', '失败调用'],
  calls: ['调用', '失败 / 部分成功', '拒绝 / 取消', '结果未知'],
  acceptance: ['样本', '有验收的样本', '通过 / 未通过', '证据不足'],
};
const format = (value: number | null) => value === null ? '—' : amount(value);
const pair = (first: number, last: number) => amount(first) + ' / ' + amount(last);
const withN = (value: string, n: number) => n ? value + ' (n=' + n + ')' : '—';
const empty: Row[] = [];

function Metrics({ rows, axis, metric, rates, group, onGroup }: {
  rows: Row[]; axis: Breakdown; metric: Measure; rates?: UnitRates;
  group?: string; onGroup(key?: string): void;
}) {
  const t = useComparisonText();
  const measure = axis === 'tool' && metric !== 'calls' ? 'tool' : metric;
  const groups = useMemo(() => breakdown(rows, axis).map(g => ({
    ...g, stats: summarize(g.items, rates, axis === 'tool' ? g.name : undefined),
  })), [rows, axis, rates]);
  const scale = groups.reduce((n, g) => Math.max(n, g.stats.length.p90 ?? 0), 1);
  if (!groups.length) return <p className="rc-note" role="status">{t('所选记录中没有可列出的工具。')}</p>;
  return <>
    <div className="rc-labels" aria-hidden><span>{t(axes[axis])}</span>
      {columns[measure].map(col => <span key={col}>{t(col)}</span>)}
    </div>
    {groups.map(({ key, name, stats: s }) => {
      const { median, p90, count } = s.length;
      const elapsed = [duration(median, t), duration(p90, t)];
      const timed = measure === 'time' || measure === 'tool';
      const fields = {
        time: [s.count, ...elapsed, count],
        tool: [s.toolCount, withN(elapsed[0], count), elapsed[1], s.failedTools],
        calls: [s.toolCount, pair(s.failedTools, s.mixedTools), pair(s.deniedTools, s.cancelledTools), s.unknownTools],
        acceptance: [s.count, s.reviewedRuns, s.reviewedRuns ? pair(s.accepted, s.rejected) : '—',
          s.reviewedRuns ? s.insufficient : '—'],
        result: [s.count, pair(s.completed, s.failed), pair(s.cancelled, s.unknown), pair(s.failedTools, s.toolCount)],
        retry: [s.count, s.retriesKnown ? pair(s.afterRetry, s.retried) : '—', s.retriesKnown ? pair(s.retryCount, s.retriesKnown) : '—',
          withN(duration(s.waiting.median, t), s.waiting.count)],
        usage: [s.count, format(s.tokens.median), s.costs ? withN(formatEstimatedCost(s.costs.median), s.costs.count) : '—', s.tokens.count],
        delivery: [s.count, s.deliveries, pair(s.approved, s.denied), s.pending],
      }[measure];
      const title = name || t('未记录或不完整');
      const toolLabel = axis === 'tool' && name && toolActionTitle({ name });
      return <button type="button" className="rc-group" key={key} aria-pressed={group === key}
        onClick={() => onGroup(group === key ? undefined : key)}>
        <span className="rc-name" title={title}>
          {toolLabel && toolLabel !== '调用工具' && <small>{t(toolLabel)}</small>}
          <bdi>{title}</bdi>
          {timed && median !== null && p90 !== null && <span className="rc-chart" aria-hidden>
            <i style={{ transform: 'scaleX(' + p90 / scale + ')' }} />
            <i style={{ transform: 'scaleX(' + median / scale + ')' }} />
          </span>}
        </span>
        {fields.map((field, i) => <span key={i} className="rc-cell">
          <small>{t(columns[measure][i])}</small>{field}
        </span>)}
      </button>;
    })}
  </>;
}

function Sample({ row, tool, date, expanded, toggle, rates, save }: {
  row: Row; tool?: string; date: Intl.DateTimeFormat; expanded: boolean; toggle(): void;
  rates?: UnitRates; save(target: HTMLButtonElement): void;
}) {
  const t = useComparisonText();
  const tasks = useOpenTasks();
  const calls = useOpenCall();
  const latest = row.tools.find(sample => sample.name === tool);
  const outcome = callCounts(row, tool);
  const verdict = row.acceptance;
  const highlights = [
    outcome.failed && t('{n} 次调用失败', outcome.failed),
    outcome.mixed && t('{n} 批部分成功', outcome.mixed),
    outcome.unknown && t('{n} 次调用未知', outcome.unknown),
    outcome.denied && t('{n} 次被拒绝', outcome.denied),
    outcome.cancelled && t('{n} 次已取消', outcome.cancelled),
    !tool && verdict?.failed && t('{n} 项验收未通过', verdict.failed),
    !tool && verdict?.other && t('{n} 项证据不足', verdict.other),
  ].filter(Boolean);
  const target = { conversationId: row.conversationId, runId: row.runId };
  const models = row.models.join(' + ');
  const modelLabel = !models ? t('模型未记录') : row.modelsIncomplete ? t('记录不完整') + ' · ' + models : models;
  const limit = (ms?: number) => ms === 0 ? t('不限时') : duration(ms ?? null, t);
  const details = [
    [t('工作模式'), [row.mode === 'direct' ? 'Direct' : 'Team', t(origins[row.origin]),
      row.steered && t('有补充指令')].filter(Boolean).join(' · ')],
    [t('接收时的版本'), row.version ?? '—'],
    [t(row.modelBudgetMs === undefined ? '时间上限' : '本轮时间上限'), limit(row.budgetMs)],
    ...(row.modelBudgetMs !== undefined && row.modelBudgetMs !== row.budgetMs
      ? [[t('模型调用上限'), limit(row.modelBudgetMs)]] : []),
    [t('接收时的权限'), row.permission ? t(row.permission === 'full' ? '无需审批' : '请求批准') : '—'],
    [t('模型记录'), models ? modelLabel : '—'],
    [t('失败调用 / 调用'), pair(row.failedTools, row.toolCount)],
    [t('部分成功 / 未知'), pair(row.mixedTools ?? 0, row.unknownTools ?? 0)],
    [t('拒绝 / 取消'), pair(row.deniedTools ?? 0, row.cancelledTools ?? 0)],
    [t('模型重试'), format(row.retries)],
    [t('审批数 / 等待'), row.approvals ? row.approvals + ' / ' + duration(row.waitingMs, t) : '0 / —'],
    [t('验收通过 / 未通过 / 证据不足'), verdict
      ? [verdict.passed, verdict.failed, verdict.other].map(amount).join(' / ') : t('未记录')],
    [t('发布文件'), amount(row.deliveries)],
    [t('同意 / 拒绝 / 待审阅'), [row.reviews.approved, row.reviews.denied, row.reviews.pending].join(' / ')],
    [t('输入 / 输出'), [format(row.tokens.inputTokens), format(row.tokens.outputTokens),
      row.tokens.partial && t('记录不完整')].filter(Boolean).join(' / ')],
    ...(rates ? [[t('预估费用'), formatEstimatedCost(finished(row) ? estimatedCost(row.tokens, rates) : null)]] : []),
  ];
  return <li className="rc-sample" data-run={row.runId}>
    <button type="button" className="rc-open" aria-expanded={expanded} onClick={toggle}>
      <span><bdi>{row.title || row.conversation || t('未命名')}</bdi>
        <small>{date.format(row.at)} · <bdi>{modelLabel}</bdi></small>
      </span>
      <span data-attention={row.state === 'failed' || row.state === 'unknown'}>{t(states[row.state])}</span>
      <span>{duration(row.elapsedMs, t)}</span>
      <ChevronDown size={15} aria-hidden />
      {!!highlights.length && <small className="rc-problems">{highlights.join(' · ')}</small>}
    </button>
    {expanded && <div className="rc-details">
      <div className="rc-title"><bdi>{[...new Set([row.conversation, row.title].filter(Boolean))].join(' · ')}</bdi></div>
      <dl>{details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><bdi>{value}</bdi></dd></div>)}</dl>
      {latest && <p className="rc-note"><bdi>{tool}</bdi> · {t('失败调用 / 调用')} {pair(latest.failed, latest.count)}
        {' · '}{t('活跃时间')} {duration(latest.activeMs, t)} ({latest.measured}/{latest.count})</p>}
      {row.truncated && <p className="rc-note">{t('本轮明细达到上限，部分统计不完整。')}</p>}
      <div className="rc-actions">
        <button type="button" data-open="task" onClick={event => { save(event.currentTarget); tasks(target); }}>
          <ClipboardList size={15} />{t('本轮结果')}</button>
        <button type="button" data-open="calls" onClick={event => { save(event.currentTarget); calls({ ...target, tool }); }}>
          <ListTree size={15} />{t(tool ? '查看该工具' : '执行详情')}</button>
      </div>
    </div>}
  </li>;
}

const hints = {
  time: '条形深色为中位数，浅色为 P90。点击某一行可查看对应样本。',
  result: '仅统计请求作业。已结束不代表验收通过，进行中和等待中的请求仍计入样本。',
  calls: '每批调用计一次。部分成功表示同一批里有成功项，也有失败或跳过的项。',
  acceptance: '每个目标只计当前有效的最终验收。一轮可能有多个目标。没有记录时显示横线，文件审批单独统计。',
  retry: '等待只统计有明确决定时间的人工审批，重叠只计一次。重试取自有记录的模型尝试。',
  usage: '用量和估价只计入数据完整的已结束样本，包括失败和取消。',
  delivery: '按发布文件和文件审阅记录分别计数。审阅通过不代表外部系统已经确认。',
  tool: '每轮同名工具的重叠区间只计一次。中位数和 P90 仅使用计时完整的轮次。',
};

function useRestorePoint(pane: RefObject<HTMLDivElement>, ready: boolean) {
  const saved = useRef<{ top: number; id: string; kind?: string }>();
  const active = useReviewActive();
  useLayoutEffect(() => {
    const point = saved.current;
    const root = pane.current;
    if (!active || !root || !ready || !point) return;
    saved.current = undefined;
    root.scrollTop = point.top;
    const selector = '[data-run="' + CSS.escape(point.id) + '"] [data-open="' + point.kind + '"]';
    root.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
  }, [ready, active, pane]);
  return (node: HTMLButtonElement) => {
    const id = node.closest<HTMLElement>('[data-run]')?.dataset.run;
    if (id) saved.current = { top: pane.current?.scrollTop ?? 0, id, kind: node.dataset.open };
  };
}

export function RunComparison({ target }: { target?: ComparisonTarget }) {
  const t = useComparisonText();
  const { language } = useInterfacePreferences();
  const reduced = useReducedMotionConfig();
  const date = useMemo(() => new Intl.DateTimeFormat(language, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }), [language]);
  const [activeOnly, setActiveOnly] = useState(!!target);
  const [days, setDays] = useState(30);
  const since = comparisonSince(days);
  const history = useComparisonHistory(activeOnly ? target?.conversationId : undefined, since);
  const [key, setKey] = useState<string>();
  const [axis, setAxis] = useState<Breakdown>('model');
  const [metric, setMetric] = useState<Measure>('time');
  const [group, setGroup] = useState<string>();
  const [filter, setFilter] = useState('');
  const [result, setResult] = useState<ResultFilter>('all');
  const [rates, setRates] = useState<UnitRates>();
  const [expanded, setExpanded] = useState<string>();
  const pane = useRef<HTMLDivElement>(null);
  const chart = useRef<HTMLDivElement>(null);
  const save = useRestorePoint(pane, !!history.page);
  const rows = history.page?.rows ?? empty;
  const cohorts = useMemo(() => repeatedInputs(rows), [rows]);
  const scope = key ?? cohorts.find(c => c.strict)?.key ?? '';
  const selection = cohorts.find(c => c.key === scope);
  const showMetric = !!selection || scope === 'mixed';
  const filtered = useMemo(() => byScope(rows, scope, filter), [rows, scope, filter]);
  const total = useMemo(() => summarize(filtered), [filtered]);
  const items = useMemo(() => group && breakdown(filtered, axis).find(item => item.key === group), [group, filtered, axis]);
  const selectedTool = axis === 'tool' && items ? items.name : undefined;
  const shownMetric = axis === 'tool' && metric !== 'calls' ? 'time' : metric;
  const availableMeasures = Object.entries(measures).filter(([id]) =>
    axis !== 'tool' || id === 'calls' || id === 'time');
  const samples = (items ? items.items : filtered).filter(row => matchesResult(row, result, selectedTool));
  const clearGroup = () => { setExpanded(undefined); setGroup(undefined); setResult('all'); };
  const reset = (choice?: string) => { clearGroup(); setKey(choice); setFilter(''); };
  function chooseGroup(value?: string) {
    clearGroup();
    setGroup(value);
  }
  useLayoutEffect(() => {
    if (chart.current && !reduced) chart.current.animate(
      [{ opacity: .5, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }],
      { duration: 180, easing: 'cubic-bezier(.22,.76,.22,1)' });
  }, [scope, axis, metric, reduced]);
  useLayoutEffect(() => {
    if (history.page && key === undefined) setKey(scope);
  }, [key, scope, history.page]);
  const scopeTitle = selection?.strict ? t('同首问和设置') : selection ? t('相同文字') :
    scope === 'mixed' ? t('混合汇总') : t('逐条查看');
  const repeated = (strict: boolean) => {
    const choices = cohorts.filter(c => c.strict === strict);
    const duplicateTitles = new Set<string>();
    const seen = new Set<string>();
    for (const { first } of choices) {
      if (seen.has(first.title)) duplicateTitles.add(first.title);
      seen.add(first.title);
    }
    return choices.length > 0 && <optgroup label={t(strict ? '同首问和设置' : '相同文字')}>
      {choices.map(({ key: id, first, count }, i) => <option value={id} key={id}>
        {duplicateTitles.has(first.title) ? '#' + (i + 1) + ' · ' : ''}{count} × {first.title}
      </option>)}
    </optgroup>;
  };
  const subtitle = selection?.strict
    ? '首问、权限、时间上限和记录的运行设置一致。模型、版本和外部状态可能不同。'
    : selection ? '仅本轮开头的提问相同。补充指令、历史、权限或文件可能不同。'
    : scope === 'mixed' ? '包含不同问题，仅供观察整体变化。'
    : cohorts.length ? '选择相同提问后，可按模型、版本、日期或工具对比。'
    : '已载入的记录还没有相同提问。可载入更早的样本或选择混合汇总。';
  return <div className="rc-wrap clean-scroll" tabIndex={-1} ref={pane}>
    <div className="rc-filters">
      <select value={scope} aria-label={t('选择对比样本')} onChange={event => reset(event.target.value)}>
        <option value="">{t('逐条查看')}</option>
        {repeated(true)}{repeated(false)}
        <option value="mixed">{t('混合汇总')}</option>
        {scope && !showMetric && <option value={scope}>{t('原样本组已不可用')}</option>}
      </select>
      <div className="rc-settings">
        {target && <select value={activeOnly ? 'current' : 'all'} aria-label={t('会话范围')}
          onChange={event => { reset(); setActiveOnly(event.target.value === 'current'); }}>
          <option value="current">{t('当前会话')}</option>
          <option value="all">{t('所有会话')}</option>
        </select>}
        <select aria-label={t('统计时间范围')} value={days}
          onChange={event => { reset(); setDays(Number(event.target.value)); }}>
          {[7, 30, 90, 0].map(n => <option value={n} key={n}>{n ? t('近 {n} 天', n) : t('不限时间')}</option>)}
        </select>
        <button type="button" title={t('刷新')} aria-label={t('刷新')} disabled={history.busy}
          onClick={() => history.refresh()}><RefreshCw size={15} /></button>
      </div>
    </div>
    {history.error && <div className="rc-message" role="alert">
      {t(history.error === 'withdrawn' ? '部分记录已不可用，请刷新或切换会话范围。' : '加载对比记录失败。')}
      <button type="button" disabled={history.busy} onClick={() => history.error === 'more' ? history.more() : history.refresh()}>
        {t('重试')}</button>
    </div>}
    {!history.page && history.busy && <div className="rc-message" role="status">{t('正在加载…')}</div>}
    {history.page && (rows.length ? <>
      <div className="rc-intro">
        <strong>{scopeTitle}</strong><span>{t('已载入 {n} 条', rows.length)}</span>
        {history.page.next && <button type="button" disabled={history.busy} onClick={() => history.more()}>
          {t(history.busy ? '正在加载…' : '载入更早记录')}</button>}
      </div>
      <p className="rc-note">{t(subtitle)}</p>
      <div className="rc-search">
        <label><Search size={15} aria-hidden />
          <input type="search" placeholder={t('搜索问题、模型、版本或工具')} value={filter} maxLength={160}
            aria-label={t('筛选已载入的记录')} onChange={event => { setFilter(event.target.value); clearGroup(); }} />
        </label>
        {showMetric && <select className="rc-metric" value={shownMetric} aria-label={t('对比指标')}
          onChange={event => setMetric(event.target.value as Measure)}>
          {availableMeasures.map(([id, label]) => <option value={id} key={id}>{t(label)}</option>)}
        </select>}
        {showMetric && <select className="rc-axis" aria-label={t('分组方式')} value={axis}
          onChange={event => { setAxis(event.target.value as Breakdown); clearGroup(); }}>
          {Object.entries(axes).map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}
        </select>}
      </div>
      {showMetric &&
        <div role="group" aria-label={t('对比指标')} className="rc-measures">
          {availableMeasures.map(([id, label]) =>
            <button type="button" key={id} data-metric={id} aria-pressed={shownMetric === id} onClick={() => setMetric(id as Measure)}>
              {t(label)}
            </button>)}
        </div>}
      {showMetric && filtered.length > 0 && <div className="rc-plot" ref={chart}>
        <Metrics rows={filtered} axis={axis} metric={metric} rates={rates} group={group} onGroup={chooseGroup} />
        <p className="rc-note">{t(hints[axis === 'tool' && shownMetric === 'time' ? 'tool' : shownMetric])}</p>
        {total.truncated > 0 && <p className="rc-note">{t('{n} 条记录只有部分明细。', total.truncated)}</p>}
        {axis !== 'tool' && metric === 'usage' && <PriceAssumptions onChange={setRates} rates={rates} />}
      </div>}
      <div className="rc-index">
        <h3 aria-live="polite">{t('运行记录')} · {samples.length}</h3>
        {items && <button type="button" onClick={() => chooseGroup()}>{t('取消分组筛选')}</button>}
        <select aria-label={t('筛选运行结果')} value={result}
          onChange={event => { setExpanded(undefined); setResult(event.target.value as ResultFilter); }}>
          {Object.entries(filters).filter(([value]) => !selectedTool || !['unaccepted', 'noVerdict'].includes(value))
            .map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
      </div>
      {samples.length ? <ul className="rc-rows">
        {samples.map(row => <Sample row={row} key={row.runId} date={date} rates={rates}
          tool={selectedTool} save={save}
          expanded={row.runId === expanded} toggle={() => setExpanded(row.runId === expanded ? undefined : row.runId)} />)}
      </ul> : <div className="rc-message" role="status">{t('没有符合条件的记录')}
        <button type="button" onClick={() => {
          if (result !== 'all') setResult('all');
          else if (filter) setFilter('');
          else reset('');
        }}>{t('清除筛选')}</button>
      </div>}
      {history.page.next && <button type="button" className="rc-older" disabled={history.busy} onClick={() => history.more()}>
        {t(history.busy ? '正在加载…' : '载入更早记录')}</button>}
      <details className="rc-help">
        <summary>{t('如何统计')}</summary>
        <p>{t('只统计已载入的可见请求，不含已归档会话。按接收时间所在的本地日期统计，最近几天包含今天。设置中的「用量」按调用开始日期汇总当前 Roppo 的模型调用，含后台任务。')}</p>
        <p>{t('按模型对比时，名称相同的模型会合并，即使连接不同。模型名称缺失或不全的记录单独归组。')}</p>
        <p>{t('结果筛选只影响下方记录。需要关注包括失败、部分成功、未知、拒绝、取消或验收问题。选中工具后只筛选该工具的调用。')}</p>
        <p>{t('耗时从首次已记录的活动到最后一次活动，可能包含审批等待。只用已结束、失败或取消且计时完整的样本计算分布。')}</p>
        <p>{t('P90 使用升序排列的第 90 百分位向上取整。样本较少时，它可能等于最大值。')}</p>
        <p>{t('版本、时间上限和权限取自接收时的记录。未观测到的数据用横线表示。')}</p>
      </details>
    </> : <div className="rc-empty">
      <ChartNoAxesCombined size={22} aria-hidden /><p role="status">{t('此范围内暂无可对比的请求。')}</p>
      {(days || activeOnly) ? <button type="button" onClick={() => { reset(); setDays(0); setActiveOnly(false); }}>
        {t('查看所有时间和会话')}</button> : null}
    </div>)}
  </div>;
}
