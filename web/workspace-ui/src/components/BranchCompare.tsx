import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { BranchOutcome } from '../../../shared/branch-outcome';
import { threadPath } from '../live/api';
import { acceptanceText, branchCost, branchState, type CheckpointCompareProps, type WorkspaceBranch } from '../live/checkpoint-compare';
import { checkpointDuration } from '../live/checkpoint-history';
import { useUiText } from '../live/interfaceText';
import { useOpenTasks } from '../live/review-navigation';
import { workLabel } from '../live/task-center';
import { formatEstimatedCost, type UnitRates } from '../live/usage-price';
import { useCheckpointRead } from '../live/useCheckpoints';
import { PriceAssumptions } from './PriceAssumptions';

type Props = Pick<CheckpointCompareProps, 'conversation' | 'onSelectBranch'> & {
  branches: WorkspaceBranch[];
  selected?: [string, string];
  onPair: (pair: [string, string]) => void;
};

function useOutcome(id: string) {
  const { data, problem, retry } = useCheckpointRead<BranchOutcome>(threadPath(id, '/checkpoints/outcome'));
  const mismatch = data && data.conversationId !== id;
  const turn = mismatch ? undefined : data?.turn;
  return { id, turn, metrics: turn?.metrics, problem: mismatch ? '无法载入记录，请重试。' : problem, retry };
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
  const [swapped, setSwapped] = useState(false);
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
              if (next === pair[1 - i].id) {
                setSwapped(value => !value);
                onPair([right, left]);
              } else onPair(i ? [left, next] : [next, right]);
            }}>
              {all.map(row => <option key={row.id} value={row.id}>{row.title || t('新助理')}</option>)}
            </select>
          </label>
        </th>)}
      </tr></thead>
      <Results pair={pair} swapped={swapped} rates={rates} />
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

function Results({ pair, swapped, rates }: { pair: WorkspaceBranch[]; swapped: boolean; rates?: UnitRates }) {
  const t = useUiText();
  const openTasks = useOpenTasks();
  // Keep a request attached to its branch on swaps. Changing one selector
  // refreshes only that side. The inspector's Refresh remounts both.
  const first = useOutcome(pair[swapped ? 1 : 0].id);
  const second = useOutcome(pair[swapped ? 0 : 1].id);
  const columns = swapped ? [second, first] : [first, second];
  const questions = columns.map(view => view.turn?.question);
  const both = columns.every(view => view.turn && !view.turn.questionTruncated && !view.turn.steered);
  const has = (type: 'mixed' | 'running' | 'pending' | 'denied' | 'cancelled' | 'unknown') => columns.some(v => !!v.metrics?.tools[type]);
  const sameSeed = pair[0].seed && pair[1].seed ? pair[0].seed === pair[1].seed : undefined;
  const render = (label: string, value: (column: Outcome) => ReactNode, section = false) =>
    <tr className={section ? 'cpv-section' : undefined}>
      <th scope="row">{t(label)}</th>{columns.map((view, i) => <td key={pair[i].id}>{value(view) ?? '—'}</td>)}
    </tr>;
  const number = (value?: number | null) => value?.toLocaleString();
  const duration = (value?: number | null) => value != null ? checkpointDuration(value) : undefined;
  const cost = ({ turn }: Outcome) => branchCost(turn ?? undefined, rates);
  const names = (files?: string[]) => {
    if (!files) return;
    if (!files.length) return '0';
    const counts = new Map<string, number>();
    for (const file of files) counts.set(file, (counts.get(file) ?? 0) + 1);
    return <Excerpt text={[...counts].map(([file, n]) => n > 1 ? file + ' × ' + n : file).join('\n')} />;
  };
  return <tbody>
    {render('状态', ({ id, turn, problem, retry }) => problem ? <>
      <span role="alert">{t(problem)}</span>
      <button type="button" className="cp-action" onClick={retry}>{t('重试')}</button>
    </> : turn ? <button type="button" className="cp-action cpv-status" title={t('查看本轮结果')}
      data-tone={turn.uncertain || turn.state === 'held' ? 'warning' : undefined}
      onClick={() => openTasks({ conversationId: id, runId: turn.id })}>
      <span>{t(workLabel(branchState(turn)))}</span><ArrowUpRight size={12} />
    </button> : t(turn === null ? '尚未开始' : '正在载入…'))}
    {render('最终验收', ({ turn }) => turn && acceptanceText(t, turn.metrics.acceptance))}
    {rates && render('预估费用', column => <strong>{formatEstimatedCost(cost(column))}</strong>)}
    {rates && columns.some(column => cost(column) === null) && <tr><td colSpan={3} className="cpv-hint">
      {t('仅估算已结束且用量完整的轮次。缓存单价不同时还需缓存用量。')}
    </td></tr>}
    {sameSeed !== undefined && <tr><td colSpan={3} className="cpv-hint">
      {t(sameSeed ? '两个分支从同一文件版本开始。' : '分支起始文件版本不同。')}
    </td></tr>}
    {both && questions.every(Boolean) && questions[0] === questions[1]
      ? <tr><th scope="row">{t('提问文本')}</th><td colSpan={2}><Excerpt text={questions[0]} /></td></tr>
      : render('用户提问', ({ turn }) => <>
        <Excerpt text={turn?.questionTruncated ? turn.question + '…' : turn?.question} />
        {turn?.steered && <span className="cpv-hint">{t('有补充指令')}</span>}
      </>)}
    {render('最近回复', ({ turn }) => <Excerpt text={turn?.answerTruncated ? turn.answer + '…' : turn?.answer} />)}
    {render('交付文件', ({ turn }) => names(turn?.deliveries))}
    {render('改动文件', ({ turn }) => !turn || turn.fileCount <= turn.files.length ? names(turn?.files) : <>
      {names(turn.files)}
      <p className="cpv-hint">{t('已列出前 {n} 个，共 {total} 个文件。')
        .replace('{n}', String(turn.files.length)).replace('{total}', String(turn.fileCount))}</p>
    </>)}
    {render('模型', ({ metrics }) => metrics && (metrics.models.length
      ? <>{metrics.models.join(', ')}{metrics.modelsIncomplete && <span className="cpv-hint"> · {t('部分记录')}</span>}</>
      : t('未记录')), true)}
    {render('轮次耗时', ({ metrics }) => duration(metrics?.elapsedMs))}
    {render('调用次数', ({ metrics }) => number(metrics?.tools.count))}
    {render('调用失败', ({ metrics }) => number(metrics?.tools.failed))}
    {has('mixed') && render('部分成功', ({ metrics }) => number(metrics?.tools.mixed))}
    {has('running') && render('执行中', ({ metrics }) => number(metrics?.tools.running))}
    {has('pending') && render('等待审批', ({ metrics }) => number(metrics?.tools.pending))}
    {has('denied') && render('未获批准', ({ metrics }) => number(metrics?.tools.denied))}
    {has('cancelled') && render('已取消', ({ metrics }) => number(metrics?.tools.cancelled))}
    {has('unknown') && render('结果未知', ({ metrics }) => number(metrics?.tools.unknown))}
    {render('工具耗时', ({ metrics }) => duration(metrics?.tools.activeMs))}
    {render('并行执行', ({ metrics }) => duration(metrics?.tools.parallelMs))}
    {render('总 Token', ({ metrics }) => number(metrics?.usage.totalTokens), true)}
    {render('输入 Token', ({ metrics }) => number(metrics?.usage.inputTokens))}
    {render('缓存 Token', ({ metrics }) => number(metrics?.usage.cachedInputTokens))}
    {render('输出 Token', ({ metrics }) => number(metrics?.usage.outputTokens))}
    {render('统计范围', ({ metrics }) => metrics && t(metrics.partial || metrics.modelsIncomplete ||
      !metrics.models.length ? '部分记录' : '完整记录'))}
    <tr><td className="cpv-hint" colSpan={3}>
      {t('并行时长指多个工具同时运行的时间。缓存命中已计入输入 Token，缺失值显示为「—」。')}
    </td></tr>
  </tbody>;
}
