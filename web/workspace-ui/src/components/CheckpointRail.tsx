import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowDownToLine, ArrowUpRight, ArrowUpToLine, ChevronDown, ChevronLeft, Clock3, GitFork, RefreshCw, Search,
} from 'lucide-react';
import type { CheckpointRecord } from '../data/harness';
import { threadPath } from '../live/api';
import { toolActionTitle } from '../live/call-labels';
import { durationText } from '../live/call-summary';
import {
  checkpointBranchTitle, checkpointRevision, toolStatus, type ForkFromCheckpoint,
} from '../live/checkpoint-history';
import type { CheckpointOrigin, CheckpointTarget } from '../live/contracts';
import { useUiText } from '../live/interfaceText';
import { checkpoints } from '../live/projection';
import { useCheckpoints, useCheckpointRead } from '../live/useCheckpoints';
import { useWorkspaceData } from '../live/WorkspaceData';
import { CheckpointDetail, ForkScope, Retry, kinds, tone } from './CheckpointDetail';
import './checkpoint-rail.css';

const filters = {
  全部: () => true,
  对话: (p: CheckpointRecord) => p.kind === 'user' || p.kind === 'assistant',
  调用: (p: CheckpointRecord) => p.kind === 'tool',
  异常: (p: CheckpointRecord) => !!p.tool && toolStatus(p) !== '成功',
  文件: (p: CheckpointRecord) => !!p.files?.length,
  分支: (p: CheckpointRecord) => !!p.branches?.length,
};
type Filter = keyof typeof filters;
type SelectBranch = (id: string, point?: string) => void;
const timeFormat = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', hour12: false });
const dayFormat = new Intl.DateTimeFormat();

function action(point: CheckpointRecord) {
  if (point.kind === 'edit') return '已修改';
  if (point.kind === 'delivery') return '已交付';
  if (point.nativeBatch && point.tool?.name === 'opencode/webfetch_batch') return '批量读取网页';
  if (point.tool) return toolActionTitle(point.tool);
  return '';
}

function latestRow(rail: HTMLDivElement) {
  return rail.lastElementChild?.querySelector<HTMLButtonElement>('button[data-checkpoint]');
}

// The last checkpoint can have many child links below it. Scroll to the
// checkpoint and its first two destinations while keeping the parent visible.
function revealPoint(rail: HTMLDivElement, row: HTMLButtonElement) {
  const box = rail.getBoundingClientRect(), focus = row.getBoundingClientRect();
  const first = row.nextElementSibling;
  const end = (first?.nextElementSibling ?? first)?.getBoundingClientRect().bottom ?? focus.bottom;
  const bottom = Math.min(end, focus.top + box.height);
  if (focus.top < box.top) rail.scrollTop -= box.top - focus.top;
  else if (bottom > box.bottom) rail.scrollTop += bottom - box.bottom;
}

function focusPoint(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const key = event.key;
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-checkpoint]')];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next = key === 'Home' ? buttons[0] : key === 'End' ? buttons.at(-1)
    : buttons[index + (key === 'ArrowUp' ? -1 : 1)];
  if (!next) return;
  event.preventDefault();
  next.focus({ preventScroll: true });
  next.click();
}

export function RoppoCheckpointsView({ target, onForkFromCheckpoint, onSelectAssistant }: {
  target?: CheckpointTarget; onForkFromCheckpoint: ForkFromCheckpoint; onSelectAssistant: SelectBranch;
}) {
  const live = useWorkspaceData();
  const conversation = live?.selected ?? '';
  const t = useUiText();
  const forked = live?.selectedRow?.forkedFrom;
  const revision = useMemo(() => checkpointRevision(live?.current), [live?.current]);
  const { page, load, loading, problem, changed, anchored } = useCheckpoints(conversation, revision, target);
  const source = useCheckpointRead<CheckpointOrigin | null>(forked ? threadPath(conversation, '/checkpoint-origin') : undefined);
  const origin = page ? source.data : undefined;
  const sourceProblem = source.problem ?? (source.data === null ? '记录已失效或不可访问。' : '');
  const [showOrigin, setShowOrigin] = useState(false);
  const [needle, setNeedle] = useState('');
  const [filter, setFilter] = useState<Filter>('全部');
  const [selectedId, setSelectedId] = useState('');
  const [older, setOlder] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [busy, setBusy] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const onlyOrigin = !!origin && !!page && !page.records.length;
  const inherited = !!origin && (showOrigin || onlyOrigin);
  const directory = inherited ? live?.bots : undefined;
  const records = useMemo(() => {
    if (!inherited || !origin || !forked) return checkpoints(page);
    const siblings = (directory ?? []).flatMap(bot =>
      bot.id !== conversation && bot.forkedFrom?.conversation === origin.conversation && bot.forkedFrom.point === forked.point
        ? [{ id: bot.id, parent: forked.point, at: bot.updatedAt ?? 0, title: bot.conversationTitle || bot.name }] : []);
    return checkpoints({ records: origin.records, branches: siblings });
  }, [page, inherited, origin, forked, directory, conversation]);
  const visible = useMemo(() => {
    const query = needle.trim().toLowerCase();
    return records.filter(point => filters[filter](point) && (!query ||
      [point.label, point.text, point.speaker, point.tool?.name, t(action(point)), t(kinds[point.kind][1]),
        t(toolStatus(point) ?? ''), ...(point.files ?? []),
        ...(point.branches ?? []).map(branch => branch.title)]
        .some(value => value?.toLowerCase().includes(query))));
  }, [records, needle, filter, t]);
  const active = visible.find(item => item.id === selectedId) ?? (older ? visible[0] : visible.at(-1));
  const canVisitSource = origin && !origin.sourceDeleted && live?.bots.some(bot => bot.id === origin.conversation);
  const follow = !scrolledUp && !selectedId && !anchored && !older && !showOrigin && !busy && !comparing && !needle && filter === '全部';
  const showLatest = changed || !inherited && (older || anchored || (scrolledUp && !!page?.before)
    || !!problem?.cursor.through || !!problem?.cursor.before);
  // Short histories have no paging strip. Do not insert a new row under
  // someone's finger when they scroll away from the end.
  const jumpInToolbar = scrolledUp && !inherited && !showLatest;
  const toolbarLabel = t(jumpInToolbar ? '回到最新' : '刷新检查点');
  const reset = () => {
    const last = rail.current && latestRow(rail.current);
    if (rail.current && last) revealPoint(rail.current, last);
    setNeedle(''); setFilter('全部'); setSelectedId(''); setOlder(false);
    setShowOrigin(false); setComparing(false); setScrolledUp(false);
  };
  useEffect(() => { reset(); }, [target]);
  useEffect(() => {
    if (!changed || !follow || loading || problem) return;
    const timer = window.setTimeout(() => void load(), 350);
    return () => window.clearTimeout(timer);
  }, [changed, follow, loading, problem, load]);
  useLayoutEffect(() => {
    if (comparing) return;
    const container = rail.current, row = selectedRow.current;
    if (!container || !row) return;
    let pinned = container.scrollTop;
    const reveal = () => {
      revealPoint(container, row);
      pinned = container.scrollTop;
    };
    reveal();
    // Scope and file options arrive after the selected row. Keep that row in
    // view as the footer settles, without overriding a user's manual scroll.
    const observer = new ResizeObserver(reveal);
    observer.observe(container);
    const stop = () => observer.disconnect();
    const unpin = () => { if (Math.abs(container.scrollTop - pinned) > 1) stop(); };
    container.addEventListener('scroll', unpin, { passive: true });
    container.addEventListener('wheel', stop, { passive: true });
    container.addEventListener('touchmove', stop, { passive: true });
    return () => {
      stop();
      container.removeEventListener('scroll', unpin);
      container.removeEventListener('wheel', stop);
      container.removeEventListener('touchmove', stop);
    };
  }, [active?.id, active?.branches?.length, visible.length, comparing, inherited]);
  const latest = () => { reset(); void load(); };
  const earlier = async () => {
    if (page?.before && await load({ before: page.before })) {
      setOlder(true);
      setSelectedId(current => current === selectedId ? '' : current);
    }
  };
  const jump = () => {
    reset();
    setShowOrigin(!inherited);
  };
  const refresh = () => {
    reset();
    if (forked) source.retry();
    void load();
  };

  if (!conversation) return <p className="cp-empty">{t('发送消息后可查看检查点。')}</p>;
  return <section className="rp-checkpoints" aria-label={t('检查点')} data-comparing={comparing || undefined}>
    {!comparing && <>
      {forked && page && (sourceProblem ? <Retry message={sourceProblem} retry={source.retry} /> :
        origin ? <div className="cp-origin">
          <button type="button" className="cp-action" disabled={onlyOrigin || busy} onClick={jump}
            aria-pressed={inherited}>
            {inherited && !onlyOrigin ? <ChevronLeft size={13} /> : <GitFork size={13} />}
            <span className="roppo-name">{inherited && !onlyOrigin ? t('返回当前记录') :
              t('来自 {name}').replace('{name}', origin.title || t('新助理'))}</span>
            <span>{t('{n} 条继承记录').replace('{n}', String(origin.records.length))}</span>
          </button>
          {canVisitSource && <button type="button" className="cp-action" disabled={busy}
            onClick={() => onSelectAssistant(origin.conversation, forked.point)}>
            {t('打开来源')}<ArrowUpRight size={12} />
          </button>}
        </div> : <p className="cp-inherited" role="status">{t('正在载入来源…')}</p>)}
      {inherited && origin && <p className="cp-inherited">
        {t(origin.truncated ? '较早的继承记录已截断。这些记录仅供参考。' : '这些记录来自分叉前，仅供参考。')}
        {origin.fileSelection && (origin.fileSelection.count == null ? t('文件来自所选快照。')
          : t('已在副本中应用 {n} 项文件改动。').replace('{n}', String(origin.fileSelection.count)))}
        {origin.sourceDeleted && t('来源会话已删除。')}
      </p>}
      {!!records.length && <div className="cp-toolbar">
        <label className="cp-search">
          <Search size={14} />
          <input type="search" disabled={busy} value={needle} onChange={event => setNeedle(event.target.value)}
            aria-label={t('搜索已载入的记录')} placeholder={t('搜索已载入记录')} />
        </label>
        <span className="cp-count" aria-live="polite">{visible.length === records.length ? visible.length : visible.length + ' / ' + records.length}</span>
        <label className="cp-filter">
          <span>{t(filter)}</span><ChevronDown size={13} />
          <select value={filter} disabled={busy} aria-label={t('筛选检查点')}
            onChange={event => setFilter(event.target.value as Filter)}>
            {Object.keys(filters).map(name => <option key={name} value={name}>{t(name)}</option>)}
          </select>
        </label>
        <button type="button" className="cp-action" disabled={!!loading || busy}
          aria-label={toolbarLabel} title={toolbarLabel} onClick={refresh}>
          {jumpInToolbar && !loading ? <ArrowDownToLine size={14} /> :
            <RefreshCw size={14} className={loading ? 'cp-loading' : undefined} />}
        </button>
      </div>}
      {(!inherited && page?.before || showLatest) && <div className="cp-paging">
        {!inherited && page?.before && <button type="button" className="cp-action" disabled={busy || !!loading}
          onClick={() => void earlier()}>
          <ArrowUpToLine size={13} />{t(loading?.before ? '正在加载…' : '加载更早的记录')}
        </button>}
        {showLatest &&
          <button type="button" className="cp-action" disabled={!!loading || busy} onClick={latest}>
            <ArrowDownToLine size={13} />{t(changed && !anchored ? '查看新记录' : '回到最新')}
          </button>}
      </div>}
      {problem && !inherited && <Retry message={problem.message} retry={problem.cursor.before ? earlier : () => void load(problem.cursor)} />}
      {!records.length && !problem && !(forked && page && !origin) && <p className="cp-empty" role="status">
        <Clock3 size={20} />
        {t(loading || !page ? '正在加载…' : '发送消息后可查看检查点。')}
      </p>}
      {!!records.length && !visible.length && <p className="cp-empty" role="status">
        {t('已载入的记录中没有匹配项。')}
        <button type="button" className="cp-action" onClick={() => { setFilter('全部'); setNeedle(''); }}>{t('清除筛选')}</button>
      </p>}
      {!!visible.length && <div className="cp-rail clean-scroll" role="group" aria-label={t('检查点记录')}
        aria-keyshortcuts="ArrowUp ArrowDown Home End" ref={rail} onKeyDown={focusPoint} onScroll={event => {
          const el = event.currentTarget;
          const last = latestRow(el)?.getBoundingClientRect(), box = el.getBoundingClientRect();
          setScrolledUp(!!last && (last.bottom > box.bottom + 24 || last.top < box.top - 24));
        }}>
        {visible.map((point, index) => {
          const selected = point.id === active?.id;
          const [Icon, label] = kinds[point.kind];
          const status = toolStatus(point), alert = tone(status);
          const operation = action(point);
          const showLabel = point.label !== point.tool?.name || operation === '调用工具' || !operation;
          const name = showLabel ? point.label : t(operation);
          return <div className="cp-stop" key={point.id}>
            {index > 0 && dayFormat.format(point.at) !== dayFormat.format(visible[index - 1].at) &&
              <time className="cp-day">{dayFormat.format(point.at)}</time>}
            <button type="button" className="cp-row" disabled={busy}
              data-checkpoint={point.id} data-tone={alert} aria-current={selected ? 'true' : undefined}
              title={point.label} tabIndex={selected ? 0 : -1} ref={selected ? selectedRow : undefined}
              onClick={() => setSelectedId(point.id)}>
              <Icon size={13} aria-label={t(label)} />
              <span className="roppo-name" dir="auto">
                {showLabel && operation && <span className="cp-operation">{t(operation)} </span>}{name}
              </span>
              {alert && status && <span>{t(status)}</span>}
              {point.tool && point.duration != null && <span className="cp-duration">{durationText(point.duration, t)}</span>}
              <time>{timeFormat.format(point.at)}</time>
            </button>
            {point.branches?.map(branch => {
              const { title, suffix } = checkpointBranchTitle(branch.title);
              return <button key={branch.threadId} type="button" className="cp-branch"
                disabled={busy} title={branch.title} onClick={() => onSelectAssistant(branch.threadId)}>
                <GitFork size={13} aria-label={t('分支')} />
                <span className="roppo-name" dir="auto">{title}</span>
                {suffix && <span className="cp-branch-number">{suffix}</span>}
                <ArrowUpRight size={12} />
              </button>;
            })}
          </div>;
        })}
      </div>}
    </>}
    {active && <>
      {!comparing && <CheckpointDetail key={'details:' + active.id} conversation={conversation} point={active} readOnly={inherited} />}
      {!inherited && <ForkScope key={'fork:' + active.id} conversation={conversation} point={active.id}
        onFork={onForkFromCheckpoint} selectBranch={onSelectAssistant} expanded={comparing}
        onExpandedChange={setComparing} busy={busy} setBusy={setBusy} updating={!!loading} />}
    </>}
  </section>;
}
