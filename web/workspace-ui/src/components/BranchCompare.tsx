import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { RunInsights } from '../../../../src/chat-insight-contract';
import { threadPath } from '../live/api';
import { branchFacts, type BranchResult, type CheckpointCompareProps, type WorkspaceBranch } from '../live/checkpoint-compare';
import { checkpointDuration } from '../live/checkpoint-history';
import type { Snapshot } from '../live/contracts';
import { useUiText } from '../live/interfaceText';
import { useOpenTasks } from '../live/review-navigation';
import { estimatedCost, formatEstimatedCost, type UnitRates } from '../live/usage-price';
import { useCheckpointRead } from '../live/useCheckpoints';
import { PriceAssumptions } from './PriceAssumptions';

type Props = Pick<CheckpointCompareProps, 'conversation' | 'onSelectBranch'> & {
  branches: WorkspaceBranch[];
  selected?: [string, string];
  onPair: (pair: [string, string]) => void;
};
const states: Record<string, string> = {
  completed: '已完成', waiting: '等待中', cancelled: '已取消', failed: '失败', queued: '排队中',
  cancel_requested: '正在取消', paused: '已暂停', blocked: '受阻', running: '运行中',
};

function useOutcome(id: string) {
  const snapshot = useCheckpointRead<Snapshot>(threadPath(id));
  const view = snapshot.data?.conversation.id === id ? snapshot.data : undefined;
  const recent = view && branchFacts(view);
  const run = recent?.run.id;
  const details = useCheckpointRead<BranchResult>(run && recent?.partial
    ? threadPath(id, '/work-detail?' + new URLSearchParams({ kind: 'run', id: run })) : undefined);
  const facts = view && details.data ? branchFacts(view, details.data) : recent;
  const insights = useCheckpointRead<RunInsights>(run ? threadPath(id, '/insights?run=' + encodeURIComponent(run)) : undefined);
  const metrics = run && insights.data?.runId === run ? insights.data : undefined;
  return { id, snapshot, details, insights, metrics, facts };
}
type Outcome = ReturnType<typeof useOutcome>;

function Excerpt({ text }: { text?: string }) {
  const t = useUiText();
  const [open, setOpen] = useState(false);
  if (!text) return <>—</>;
  const long = text.length > 160 || text.split('\n', 6).length > 5;
  return <><p dir="auto" className="cpv-excerpt">{!open && long ? text.split('\n', 5).join('\n').slice(0, 160) + '…' : text}</p>
    {long && <button type="button" className="cp-action" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t(open ? '收起' : '展开')}
    </button>}</>;
}

export function BranchCompare({ conversation, branches, onSelectBranch, selected, onPair }: Props) {
  const t = useUiText();
  const [rates, setRates] = useState<UnitRates>();
  const all = [...branches, { id: conversation, title: t('原会话'), at: 0, seed: undefined }];
  if (!branches.length) return <p role="status" className="cp-feedback">{t('此处暂无可比较的分支。')}</p>;
  const [left, right] = selected?.every(id => all.some(row => row.id === id)) ? selected : [all[1].id, all[0].id];
  const pair = [left, right].map(id => all.find(branch => branch.id === id)!);
  return <div className="cpv-list clean-scroll">
    <table className="cpv-results">
      <caption>{t('比较各会话最近一轮的回复、交付和实际用量。')}
        <PriceAssumptions onChange={setRates} />
      </caption>
      <thead><tr><th scope="col">{t('对比会话')}</th>
        {pair.map((branch, i) => <th key={branch.id} scope="col">
          <label className="cp-filter cpv-select" title={branch.title}>
            <span dir="auto">{branch.title || t('新助理')}</span><ChevronDown size={13} />
            <select value={branch.id} aria-label={t(i ? '右侧会话' : '左侧会话')} onChange={event => {
              const next = event.target.value;
              if (next === pair[1 - i].id) onPair([right, left]);
              else onPair(i ? [left, next] : [next, right]);
            }}>
              {all.map(row => <option key={row.id} value={row.id}>{row.title || t('新助理')}</option>)}
            </select>
          </label>
        </th>)}
      </tr></thead>
      <Results key={left + right} pair={pair} rates={rates} />
      {onSelectBranch && <tfoot><tr><td />
        {pair.map(branch => <td key={branch.id}>
          {branch.id !== conversation && <button type="button" className="cp-action" onClick={() => onSelectBranch(branch.id)}
            aria-label={t('打开分支 {name}').replace('{name}', () => branch.title || t('新助理'))}>
            <span>{t('打开分支')}</span><span>{t('打开')}</span><ArrowUpRight size={12} />
          </button>}
        </td>)}
      </tr></tfoot>}
    </table>
  </div>;
}

function Results({ pair, rates }: { pair: WorkspaceBranch[]; rates?: UnitRates }) {
  const t = useUiText();
  const openTasks = useOpenTasks();
  const columns = [useOutcome(pair[0].id), useOutcome(pair[1].id)];
  const questions = columns.map(view => view.facts?.question);
  const both = columns.every(view => view.facts && !view.facts.shortTitle);
  const incomplete = columns.filter(view => view.facts?.partial);
  const failed = incomplete.filter(view => view.details.problem || view.details.data);
  const has = (type: 'denied' | 'cancelled' | 'unknown') => columns.some(v => !!v.metrics?.tools[type]);
  const sameSeed = pair[0].seed && pair[1].seed ? pair[0].seed === pair[1].seed : undefined;
  const render = (label: string, value: (column: Outcome) => ReactNode, section = false) =>
    <tr className={section ? 'cpv-section' : undefined}>
      <th scope="row">{t(label)}</th>{columns.map((view, i) => <td key={pair[i].id}>{value(view) ?? '—'}</td>)}
    </tr>;
  const number = (value?: number | null) => value?.toLocaleString();
  const duration = (value?: number | null) => value != null ? checkpointDuration(value) : undefined;
  const cost = ({ facts, metrics }: Outcome) => {
    const finished = facts && ['completed', 'cancelled', 'failed'].includes(facts.run.state);
    if (!rates || !finished || !metrics || metrics.truncated || metrics.usage.totalTokens === null) return null;
    return estimatedCost(metrics.usage, rates);
  };
  const names = (files?: string[]) => {
    if (!files) return;
    if (!files.length) return '0';
    const counts = new Map<string, number>();
    for (const file of files) counts.set(file, (counts.get(file) ?? 0) + 1);
    return <Excerpt text={[...counts].map(([file, n]) => n > 1 ? file + ' × ' + n : file).join('\n')} />;
  };
  return <tbody>
    {render('状态', ({ facts, snapshot }) => snapshot.problem ? <>
      <span role="alert">{t(snapshot.problem)}</span>
      <button type="button" className="cp-action" onClick={snapshot.retry}>{t('重试')}</button>
    </> : facts ? t(states[facts.run.state] || '未知') : t(snapshot.data ? '尚未开始' : '正在载入…'))}
    {rates && render('预估费用', column => <strong>{formatEstimatedCost(cost(column))}</strong>)}
    {rates && columns.some(column => cost(column) === null) && <tr><td colSpan={3} className="cpv-hint">
      {t('仅估算已结束且用量完整的轮次。缓存单价不同时还需缓存用量。')}
    </td></tr>}
    {sameSeed !== undefined && <tr><td colSpan={3} className="cpv-hint">
      {t(sameSeed ? '两个分支从同一文件版本开始。' : '分支起始文件版本不同。')}
    </td></tr>}
    {both && questions.every(Boolean) && questions[0] === questions[1]
      ? <tr><th scope="row">{t('提问文本')}</th><td colSpan={2}><Excerpt text={questions[0]} /></td></tr>
      : render('用户提问', ({ facts }) => <Excerpt text={facts?.question} />)}
    {render('最近回复', ({ facts }) => <Excerpt text={facts?.answer} />)}
    {render('交付文件', ({ facts }) => names(facts?.deliveries))}
    {render('改动文件', ({ id, facts }) => !facts?.fileCount ? names(facts?.files) : <>
      <button type="button" className="cp-action cpv-total" title={t('查看本轮结果')}
        onClick={() => openTasks({ conversationId: id, runId: facts.run.id })}>
        {t(facts.fileCount === 1 ? '1 个文件' : '{n} 个文件').replace('{n}', String(facts.fileCount))}
        <ArrowUpRight size={12} />
      </button>
      {!!facts.files.length && names(facts.files)}
      <p className="cpv-hint">{t('仅列出当前页的文件名。')}</p>
    </>)}
    {!!incomplete.length && <tr><td colSpan={3} className="cpv-hint">
      {failed.length ? <>
        {t('部分早期消息未载入，改动与交付仅显示当前页记录。')}
        <button type="button" className="cp-action" onClick={() => failed.forEach(view => view.details.retry())}>{t('重试')}</button>
      </> : t('正在补全本轮记录…')}
    </td></tr>}
    {render('模型', ({ metrics, insights, facts }) => insights.problem ? <>
      {t('用量暂不可用')}<button type="button" className="cp-action" onClick={insights.retry}>{t('重试')}</button>
    </> : !metrics && facts ? t('正在载入…')
      : [...new Set(metrics?.usage.models.map(m => m.model).filter(Boolean))].join(', ') || undefined, true)}
    {render('轮次耗时', ({ metrics }) => duration(metrics?.elapsedMs))}
    {render('调用次数', ({ metrics }) => number(metrics?.tools.count))}
    {render('调用失败', ({ metrics }) => number(metrics?.tools.failed))}
    {has('denied') && render('未获批准', ({ metrics }) => number(metrics?.tools.denied))}
    {has('cancelled') && render('已取消', ({ metrics }) => number(metrics?.tools.cancelled))}
    {has('unknown') && render('结果未知', ({ metrics }) => number(metrics?.tools.unknown))}
    {render('工具耗时', ({ metrics }) => duration(metrics?.tools.activeMs))}
    {render('并行执行', ({ metrics }) => duration(metrics?.tools.parallelMs))}
    {render('总 Token', ({ metrics }) => number(metrics?.usage.totalTokens), true)}
    {render('输入 Token', ({ metrics }) => number(metrics?.usage.inputTokens))}
    {render('缓存 Token', ({ metrics }) => number(metrics?.usage.cachedInputTokens))}
    {render('输出 Token', ({ metrics }) => number(metrics?.usage.outputTokens))}
    {render('统计范围', ({ metrics }) => metrics && t(metrics.partial ? '部分记录' : '完整记录'))}
    <tr><td className="cpv-hint" colSpan={3}>
      {t('并行时长指多个工具同时运行的时间。缓存命中已计入输入 Token，缺失值显示为「—」。')}
    </td></tr>
  </tbody>;
}
