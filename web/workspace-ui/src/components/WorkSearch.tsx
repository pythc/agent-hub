import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AlertCircle, ArrowUpRight, Bot, ChevronRight, FileCheck2, FileDiff, ListTree, Paperclip, RefreshCw, Search, X } from 'lucide-react';
import { workspaceFileIssues } from '../../../../src/workspace-file-issues';
import { workSearchIssues, type WorkSearchHit, type WorkSearchView } from '../../../shared/work-search';
import { toolActionTitle } from '../live/call-labels';
import { outcomeLabels } from '../live/call-summary';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { useOpenCall, useOpenEvidence, useOpenTasks } from '../live/review-navigation';
import { sizeLabel } from '../live/projection';
import { useWorkspaceData } from '../live/WorkspaceData';
import { recordKey, useWorkResults, type WorkFilters } from '../live/work-search';
import { workLabel } from '../live/task-center';
import type { TaskLinks } from './TaskCenterDetail';
import { WorkNotice } from './WorkPanel';
import './work-search.css';

type Links = Pick<TaskLinks, 'onSelectConversation' | 'onOpenChanges'>;
const views: Record<WorkSearchView, string> = { all: '全部', files: '文件', deliveries: '交付', issues: '异常', calls: '调用' };
const englishViews: Record<WorkSearchView, string> = { all: 'All', files: 'Files', deliveries: 'Deliveries', issues: 'Issues', calls: 'Calls' };
const kinds = { patch: FileDiff, delivery: FileCheck2, upload: Paperclip, call: ListTree, model: Bot, run: AlertCircle };

function RecordRow({ hit, open }: {
  hit: WorkSearchHit; open: (hit: WorkSearchHit, opener: HTMLButtonElement) => void;
}) {
  const date = new Date(hit.at);
  const now = new Date();
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const locale = language === 'en' ? 'en-US' : 'zh-CN';
  const time = date.toLocaleTimeString(locale, { hourCycle: 'h23' });
  const stamp = date.toLocaleDateString(locale, { month: 'numeric', day: 'numeric',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
  const Icon = kinds[hit.kind];
  const leaves = hit.kind === 'patch' || hit.kind === 'upload';
  const status = 'outcome' in hit ? hit.outcome : undefined;
  const returned = hit.kind === 'call' && hit.name === 'workspace_shell' && status === 'completed';
  const job = hit.kind === 'call' && hit.command;
  const issue = hit.kind === 'model' && hit.issue;
  const fileIssue = hit.kind === 'call' && hit.fileIssue && workspaceFileIssues[hit.fileIssue]?.[language];
  const subject = issue ? workSearchIssues[issue.code]?.[language] || issue.code
    : hit.kind === 'call' ? hit.subject || hit.name
    : hit.kind === 'patch' ? hit.path : hit.kind === 'run' ? t('本轮结果') : hit.name;
  const type = hit.kind === 'patch' ? '文件改动' : hit.kind === 'upload' ? '已发附件'
    : hit.kind === 'delivery' ? '交付' : hit.kind === 'call' ? toolActionTitle(hit)
    : hit.kind === 'model' ? '模型请求' : '任务';
  const reference = hit.kind === 'patch' && hit.previousPath ? hit.previousPath + ' → ' + subject : subject;
  const detail = issue ? [issue.httpStatus && 'HTTP ' + issue.httpStatus, hit.name, issue.code].filter(Boolean).join(' · ')
    : hit.kind === 'call' && hit.subject && hit.subject !== hit.name ? hit.name : '';
  const Link = leaves ? ArrowUpRight : ChevronRight;
  return <button type="button" className="record-hit" data-kind={hit.kind} onClick={event => open(hit, event.currentTarget)}>
    <Icon size={16} aria-hidden />
    <span className="record-main">
      <bdi className="record-title" title={reference}>{reference}</bdi>
      <span className="record-meta">
        <span>{t(type)}</span>
        {hit.kind === 'patch' && hit.added !== undefined && hit.removed !== undefined &&
          <span className="record-deltas"><span>+{hit.added}</span> −{hit.removed}</span>}
        {'size' in hit && typeof hit.size === 'number' && <span title={hit.size + ' B'}>{sizeLabel(hit.size)}</span>}
        {status && <span data-outcome={status}>{t(returned ? '调用已返回' : outcomeLabels[status])}</span>}
        {detail && <bdi className="record-extra" title={detail}>{detail}</bdi>}
        <bdi title={hit.conversation}>{hit.conversation || t('未命名会话')}</bdi>
      </span>
      {fileIssue && <span className="record-cause" title={fileIssue}>{fileIssue}</span>}
      {job && <span className="record-cause record-command" data-outcome={job.state}>
        <span>{t(job.background ? '后台命令' : '命令任务')}</span>
        <span>{t(job.state === 'starting' ? '正在启动' : workLabel(job.state))}
          {job.exitCode !== undefined && ' · ' + t('退出码 {n}').replace('{n}', String(job.exitCode))}</span>
      </span>}
    </span>
    <time className="record-when" title={date.toLocaleString(locale, { hourCycle: 'h23' })}>
      <span className={date.toDateString() === now.toDateString() ? 'record-today' : ''}>{stamp}</span> {time}
    </time>
    <Link size={14} aria-hidden />
  </button>;
}

function Records({ filters, clear, focusSearch, onOpenChanges, onSelectConversation }: Links & {
  filters: WorkFilters; clear: () => void; focusSearch: () => void;
}) {
  const t = useUiText();
  const calls = useOpenCall();
  const evidence = useOpenEvidence();
  const tasks = useOpenTasks();
  const { page, pending, failure, load } = useWorkResults(filters);
  const panel = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const nextIndex = useRef<number>();
  function open(hit: WorkSearchHit, opener: HTMLButtonElement) {
    const { conversationId, runId } = hit;
    switch (hit.kind) {
      case 'patch': return onOpenChanges({ conversationId, runId, patchId: hit.patchId });
      case 'upload': return onSelectConversation(conversationId, hit.messageId);
      case 'delivery': return evidence({ conversationId, deliveryId: hit.deliveryId }, opener);
      case 'call': return calls({ conversationId, runId, callId: hit.callId }, opener);
      default: return tasks({ conversationId, runId }, opener);
    }
  }
  useLayoutEffect(() => {
    if (nextIndex.current === undefined || pending) return;
    const at = nextIndex.current;
    nextIndex.current = undefined;
    if (document.activeElement !== more.current && document.activeElement !== document.body) return;
    if (failure) panel.current?.querySelector<HTMLButtonElement>('.work-notice button')?.focus();
    else panel.current?.querySelectorAll<HTMLButtonElement>('.record-hit')[at]?.focus();
  }, [pending, failure]);
  function move(event: KeyboardEvent) {
    if (!(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const rows = [...panel.current!.querySelectorAll<HTMLButtonElement>('.record-hit, .record-more')];
    const index = rows.indexOf(event.target);
    if (index === -1) return;
    if (event.key === 'ArrowUp' && !index) { event.preventDefault(); focusSearch(); return; }
    const next = event.key === 'ArrowDown' ? rows[index + 1] : event.key === 'ArrowUp' ? rows[index - 1]
      : event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1) : undefined;
    if (next) { event.preventDefault(); next.focus(); }
  }
  const error = failure === 'changed' ? '记录已更新，请重新查找。' : failure === 'denied'
    ? '无法访问这些记录，请检查会话或权限。' : '暂时无法读取，请重试。';
  return <>
    <div className="record-summary">
      <span role="status" aria-live="polite">
        {pending && page ? t('正在查找…') : page && t('已显示 {n} 条记录').replace('{n}', String(page.items.length))}
      </span>
      <button type="button" onClick={() => load()} disabled={pending} title={t('刷新记录')} aria-label={t('刷新记录')}>
        <RefreshCw size={14} aria-hidden />
      </button>
    </div>
    <div ref={panel} className="record-list clean-scroll" onKeyDown={move} aria-busy={pending}>
      {!page && pending && <p className="record-wait" role="status">{t('正在查找…')}</p>}
      {page?.items.map(hit => <RecordRow hit={hit} key={recordKey(hit)} open={open} />)}
      {failure ? <WorkNotice error={t(error)} retry={() => load(page?.next)} />
        : page?.next ? <button ref={more} type="button" className="record-more" aria-disabled={pending}
            onClick={event => {
              if (pending) return;
              if (!event.detail) nextIndex.current = page.items.length;
              load(page.next);
            }}>{t(pending ? '正在加载…' : '加载更多')}</button>
        : page && !page.items.length && <div className="record-empty">
          <p>{t('没有符合条件的记录')}</p>
          {(filters.q || filters.conversation || filters.view !== 'all') &&
            <button type="button" onClick={clear}>{t('清除筛选')}</button>}
        </div>}
    </div>
  </>;
}

export function WorkSearch({ query, ...links }: Links & { query: string }) {
  const t = useUiText();
  const { bots } = useWorkspaceData()!;
  const { language } = useInterfacePreferences();
  const [text, setText] = useState(query);
  const [composing, setComposing] = useState(false);
  const [view, setView] = useState<WorkSearchView>('all');
  const [conversation, setConversation] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const focus = () => input.current?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    // Wait for the parent dialog to enter the top layer, but don't steal focus on Back.
    const frame = requestAnimationFrame(() => {
      if (panel.current?.getClientRects().length) focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const q = text.trim();
  const filters = { q, view, conversation };
  const visible = bots.map(bot => bot.id).sort();
  const missing = conversation && !visible.includes(conversation);
  const key = JSON.stringify([filters, visible]);
  function reset() {
    setText('');
    setConversation('');
    setView('all');
    focus();
  }
  return <div className="work-search" ref={panel}>
    <div className="record-fields">
      <div className="record-input">
        <Search size={16} aria-hidden />
        <input ref={input} type="search" value={text} autoComplete="off" spellCheck={false}
          maxLength={120} placeholder={t('文件、工具、错误')} aria-label={t('搜索工作记录')}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={event => {
            // Keep the committed DOM value if input follows compositionend.
            setText(event.currentTarget.value);
            setComposing(false);
          }}
          onChange={e => setText(e.target.value)} onKeyDown={e => {
            if (composing || e.nativeEvent.isComposing || e.keyCode === 229 ||
                e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (e.key !== 'ArrowDown' && e.key !== 'Enter') return;
            e.preventDefault();
            const first = panel.current?.querySelector<HTMLButtonElement>('.record-hit');
            if (e.key === 'ArrowDown') first?.focus();
            else if (!e.repeat) { first?.focus(); first?.click(); }
          }} />
        {text && <button type="button" title={t('清空关键词')} aria-label={t('清空关键词')}
          onClick={() => { setText(''); focus(); }}><X size={14} aria-hidden /></button>}
      </div>
      <select aria-label={t('筛选会话')} value={conversation} onChange={event => setConversation(event.target.value)}>
        <option value="">{t('全部会话')}</option>
        {missing && <option value={conversation}>{t('会话已不可用')}</option>}
        {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.displayTitle || bot.conversationTitle || bot.name}</option>)}
      </select>
    </div>
    <div className="record-filters clean-scroll" role="group" aria-label={t('记录类型')}>
      {(Object.keys(views) as WorkSearchView[]).map(kind =>
        <button key={kind} type="button" aria-pressed={view === kind} onClick={() => setView(kind)}>{language === 'en' ? englishViews[kind] : views[kind]}</button>)}
    </div>
    {missing || q.length > 120
      ? <WorkNotice error={t(missing ? '会话已不可用' : '请将关键词缩短至 120 个字符以内。')} />
      : !composing && <Records key={key} {...links} filters={filters} clear={reset} focusSearch={focus} />}
  </div>;
}
