import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarClock, CheckCheck, ChevronRight, ClipboardList, FileClock, Inbox, MessageSquareText,
  RefreshCw, Search, Target } from 'lucide-react';
import { workViews, type WorkView } from '../../../shared/task-center';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { visibleProposal } from '../live/edit-approval';
import { useUiText } from '../live/interfaceText';
import { useReviewBack, type TaskTarget } from '../live/review-navigation';
import { groupLabels, initialEntry, kindLabels, useWorkList, workKey, workLabel, workTime } from '../live/task-center';
import { TaskCenterDetail, type TaskLinks } from './TaskCenterDetail';
import './task-center.css';

const compactLabels: Record<WorkView, string> = {
  all: '全部', attention: '待处理', running: '进行中', scheduled: '日程', history: '历史', approvals: '审批',
};
const icons = {
  request: Inbox, run: MessageSquareText, task: ClipboardList, goal: Target,
  decision: FileClock, schedule: CalendarClock,
};
const empty: Record<WorkView, string> = {
  all: '还没有任务记录', attention: '暂无待处理事项', running: '目前没有进行中的任务',
  scheduled: '还没有日程或长期委托', history: '暂无执行历史', approvals: '暂无审批记录',
};

function moveInList(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.task-row')];
  const index = items.findIndex(row => row === event.target);
  if (index < 0) return;
  const target = event.key === 'ArrowDown' ? items[index + 1] : event.key === 'ArrowUp' ? items[index - 1]
    : event.key === 'Home' ? items[0] : event.key === 'End' ? items.at(-1) : undefined;
  if (target) { event.preventDefault(); target.focus(); }
}

export function TaskCenter({ target, onSelectConversation, onOpenChanges, onOpenStation }: TaskLinks & {
  target?: TaskTarget; onClose(): void;
}) {
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 700px)').matches);
  const [picked, setPicked] = useState(() => initialEntry(target));
  const [view, setView] = useState<WorkView>('all');
  const [conversation, setConversation] = useState(target?.conversationId ?? '');
  const [result, setResult] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>();
  const headingBack = useRef(false);
  const params = new URLSearchParams({ view });
  if (conversation) params.set('conversation', conversation);
  if (filter) params.set('q', filter);
  if (view === 'approvals' && result) params.set('result', result);
  const query = params.toString();
  const list = useWorkList(query);
  const lastOptions = useRef(list.page?.conversations);
  const conversations = list.page?.conversations ?? lastOptions.current ?? [];
  const names = new Map(conversations.map(c => [c.id, c.title || t('未命名会话')]));
  const first = list.page?.items[0];
  // Keep command text, user answers and review files behind a deliberate selection.
  const automatic = !narrow && first && !['request', 'decision'].includes(first.kind) ? first : undefined;
  const selected = picked && (!list.page || names.has(picked.conversationId))
    ? list.page?.items.find(item => workKey(item) === workKey(picked)) ?? picked
    : automatic;
  const focusKey = selected && list.page?.items.some(item => workKey(item) === workKey(selected))
    ? workKey(selected) : first && workKey(first);
  const focused = !!picked && narrow;
  useReviewBack(focused ? () => { headingBack.current = true; setPicked(undefined); } : undefined);

  useLayoutEffect(() => {
    if (picked && list.page && !list.page.conversations.some(c => c.id === picked.conversationId)) setPicked(undefined);
  }, [list.page, picked]);
  useLayoutEffect(() => {
    if (list.page) lastOptions.current = list.page.conversations;
    if (list.error && !list.page) lastOptions.current = undefined;
  }, [list.page, list.error]);
  useEffect(() => {
    const mq = matchMedia('(max-width: 700px)');
    const resize = () => setNarrow(mq.matches);
    mq.addEventListener('change', resize);
    return () => mq.removeEventListener('change', resize);
  }, []);
  useLayoutEffect(() => {
    if (focused) detailRef.current?.focus({ preventScroll: true });
    else if (headingBack.current) {
      headingBack.current = false;
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      else listRef.current?.focus({ preventScroll: true });
    }
  }, [focused]);
  useLayoutEffect(() => { listRef.current?.scrollTo(0, 0); }, [query]);
  useEffect(() => {
    const next = search.trim();
    if (next === filter) return;
    const timer = window.setTimeout(() => {
      setFilter(next);
      setPicked(undefined);
      setNotice('');
    }, next ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [search, filter]);

  const reset = () => { setPicked(undefined); setNotice(''); };
  const clearFilters = () => {
    reset();
    setFilter(''); setSearch(''); setConversation(''); setResult('');
  };
  const reload = () => { list.refresh(); setNotice(''); };
  const staleSearch = search.trim() !== filter;
  return <div className="task-center" data-reading={focused}>
    <div className="task-toolbar" hidden={focused}>
      <div className="task-views clean-scroll" data-language={language} role="group" aria-label={t('任务筛选')}>
        {workViews.map(key => <button type="button" aria-pressed={key === view} key={key} aria-label={t(groupLabels[key])}
          onClick={event => {
            if (key === view) return;
            event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            reset(); setView(key);
          }}>{t(narrow ? compactLabels[key] : groupLabels[key])}</button>)}
      </div>
      <button type="button" className="task-refresh" title={t('刷新')} aria-label={t('刷新')}
        onClick={reload} disabled={list.busy} data-loading={list.busy}><RefreshCw aria-hidden size={15} /></button>
    </div>
    <div className="task-columns">
      <div className="task-index" hidden={focused}>
        <div className="task-find">
          <label><Search size={15} aria-hidden />
            <input type="search" placeholder={t(view === 'approvals' ? '搜索审批内容或工具' : '搜索任务或会话')}
              aria-label={t('搜索任务')} value={search} maxLength={120} onChange={e => setSearch(e.target.value)} />
          </label>
          <div className="task-scopes">
            <select aria-label={t('筛选会话')} value={conversation}
              onChange={event => { reset(); setConversation(event.target.value); }}>
              <option value="">{t('所有会话')}</option>
              {conversation && !names.has(conversation) && <option value={conversation}>{t('当前会话')}</option>}
              {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            {view === 'approvals' && <select aria-label={t('审批结果')} value={result}
              onChange={event => { reset(); setResult(event.target.value); }}>
              <option value="">{t('全部结果')}</option>
              {['approved', 'denied', 'answered', 'closed'].map(key =>
                <option key={key} value={key}>{t(workLabel(key))}</option>)}
            </select>}
          </div>
        </div>
        <div className="task-rows clean-scroll" role="region" aria-label={t('任务列表')}
          ref={listRef} onKeyDown={moveInList} tabIndex={-1} aria-busy={list.busy || staleSearch}>
          {notice && <p className="task-list-notice" role="status"><CheckCheck size={15} aria-hidden />{t(notice)}</p>}
          {!list.page && list.busy && <p className="task-empty" role="status">{t('正在加载…')}</p>}
          {!!list.page && !list.page.items.length && <div className="task-empty">
            <span role="status">{t(filter || (view === 'approvals' && result) ? '没有符合条件的记录' : empty[view])}</span>
            {(filter || conversation || result && view === 'approvals') &&
              <button type="button" onClick={clearFilters}>{t('清除筛选')}</button>}
          </div>}
          {list.page?.items.map(item => {
            const Icon = icons[item.kind];
            const name = names.get(item.conversationId);
            const label = t(workLabel(item.execution ?? item.state));
            const decision = item.kind === 'decision' || item.kind === 'request';
            return <button type="button" className="task-row" key={workKey(item)} data-kind={item.kind}
              tabIndex={focusKey === workKey(item) ? 0 : -1} disabled={staleSearch}
              data-group={item.group} aria-current={!!selected && workKey(item) === workKey(selected)}
              onClick={e => {
                opener.current = e.currentTarget; setPicked(item); setNotice('');
                if (e.detail === 0 && !narrow) detailRef.current?.focus({ preventScroll: true });
              }}>
              <span className="task-row-meta"><Icon size={14} aria-hidden />
                <span>{item.kind === 'request' ? label : item.execution ? t(workLabel(item.state)) : t(kindLabels[item.kind])}</span>
                {item.kind !== 'request' && <span className="task-row-state">{label}</span>}
                <time title={workTime(item.at, false, decision)}>{workTime(item.at, true, decision)}</time>
              </span>
              <span className="task-row-title">
                {visibleProposal(item.title) || t(kindLabels[item.kind])}
                {item.proposedEdits && <span className="task-row-edits">
                  {' · ' + t(item.proposedEdits === 1 ? '拟改 1 处' : '拟改 {n} 处').replace('{n}', String(item.proposedEdits))}
                </span>}
              </span>
              {name && name !== item.title && <span className="task-row-source">{name}</span>}
              {narrow && <ChevronRight size={15} aria-hidden />}
            </button>;
          })}
          {list.error && <div role="alert" className="task-empty">
            <span>{t(list.error)}</span>
            <button type="button" onClick={list.page?.next ? list.more : reload}>{t('刷新')}</button>
            {!!conversation && <button type="button" onClick={clearFilters}>{t('清除筛选')}</button>}
          </div>}
          {!!list.page?.next && !list.error &&
            <button type="button" className="task-more" disabled={list.busy} onClick={list.more}>
              {t(list.appending ? '正在加载…' : '加载更多')}
            </button>}
        </div>
      </div>
      <div className="task-content" hidden={narrow && !focused} tabIndex={-1} ref={detailRef}>
        {selected ? <TaskCenterDetail key={workKey(selected)} entry={selected}
          source={names.get(selected.conversationId)} revision={list.revision}
          onSelectConversation={onSelectConversation} onOpenChanges={onOpenChanges} onOpenStation={onOpenStation}
          onRefresh={reload} onComplete={message => {
            setNotice(message); list.refresh();
            if (selected.kind === 'request') { headingBack.current = true; setPicked(undefined); }
          }} /> : <div className="task-placeholder">
            <ClipboardList size={29} strokeWidth={1.5} aria-hidden />
            <span>{t(first ? '选择一项查看详情' : list.busy ? '正在加载…' : list.error
              ? list.error : filter || result && view === 'approvals' ? '没有符合条件的记录' : empty[view])}</span>
            {first && <small>{t('只有打开记录后才会读取审批详情。')}</small>}
          </div>}
      </div>
    </div>
  </div>;
}
