import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight, ListTree, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { useWorkspaceData } from '../live/WorkspaceData';
import type { CallDetail } from '../live/call-details';
import { actorKey, callSubject, emptyFilters, filterCalls, initialScope, searchCalls, type Filters, type Scope } from '../live/call-history';
import type { CallChoices } from '../../../../src/chat-call-search.ts';
import { toolActionTitle } from '../live/call-labels';
import { callDuration, callStats, countLabel, countsText, durationText, needsAttention, outcome, outcomeLabels } from '../live/call-summary';
import type { CallTarget } from '../live/call-view';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { useReviewActive, useReviewBack } from '../live/review-navigation';
import { useCallChoices, useCallHistory, useCallRecord } from '../live/useCallRecords';
import { CallRecordView, CallStatus } from './CallRecordView';
import { WorkEmpty, WorkNotice } from './WorkPanel';
import { RoppoButton, RoppoInput } from './ui/RoppoPrimitives';
import './call-viewer.css';

const compact = '(max-width: 700px)';
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(compact).matches);
  useEffect(() => {
    const query = window.matchMedia(compact);
    const change = () => setNarrow(query.matches);
    query.addEventListener('change', change);
    change();
    return () => query.removeEventListener('change', change);
  }, []);
  return narrow;
}

type Actor = (key: string) => string;
type PreviousList = { filters: Filters; runId?: string; scope: Scope; selected: string; expanded: boolean };

function FilterFields({ filters, update, calls, actor, choices, error }: {
  filters: Filters; update: (value: Partial<Filters>) => void;
  calls: readonly CallDetail[]; actor: Actor;
  choices?: CallChoices; error?: string;
}) {
  const t = useUiText();
  const actors = [...new Set([...(choices?.actors ?? []), ...calls.map(actorKey), filters.actor].filter(Boolean))];
  const tools = [...new Set([...(choices?.verbs.map(call=>call.name) ?? []), ...calls.map(call => call.name), filters.tool].filter(Boolean))].sort();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return <div className="rp-call-filters clean-scroll">
    <label>{t('状态')}
      <select value={filters.status} onChange={e => update({ status: e.target.value as Filters['status'] })}>
        <option value="">{t('全部状态')}</option>
        <option value="attention">{t('需留意')}</option>
        {Object.entries(outcomeLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
      </select>
    </label>
    <label>{t('执行者')}
      <select value={filters.actor} onChange={e => update({ actor: e.target.value })}>
        <option value="">{t('全部执行者')}</option>
        {actors.map(key => <option key={key} value={key}>{actor(key)}</option>)}
      </select>
    </label>
    <label>{t('工具')}
      <select value={filters.tool} onChange={e => update({ tool: e.target.value, related: '', exactTarget: '' })}>
        <option value="">{t('全部工具')}</option>
        {tools.map(name => {
          const title = toolActionTitle({ name });
          return <option key={name} value={name}>{title === '调用工具' ? name : t(title) + ' · ' + name}</option>;
        })}
      </select>
    </label>
    <label>{t('从')}
      <input type="datetime-local" value={filters.start} max={filters.end || undefined} aria-invalid={!!error}
        placeholder="YYYY-MM-DD HH:mm" onChange={e => update({ start: e.target.value })} />
    </label>
    <label>{t('至')}
      <input type="datetime-local" value={filters.end} min={filters.start || undefined} aria-invalid={!!error}
        placeholder="YYYY-MM-DD HH:mm" onChange={e => update({ end: e.target.value })} />
    </label>
    {error ? <p role="alert">{t(error)}</p> :
      <p>{zone || t('本地时间')} · {t('含结束分钟')}</p>}
  </div>;
}

function useActorNames(conversationId: string) {
  const t = useUiText();
  const live = useWorkspaceData();
  const snapshot = live?.current?.conversation.id === conversationId ? live.current : undefined;
  const actor = useMemo(() => {
    const actors = new Map<string, string>();
    if (snapshot) {
      const assistants = [...snapshot.messages.flatMap(m => m.assistants ?? []),
        ...snapshot.backgroundRuns?.flatMap(run => run.assistants) ?? [], ...snapshot.assistants];
      for (const item of assistants) {
        const name = item.name || item.shortTitle || item.title;
        if (name) actors.set(item.id, name);
      }
    }
    return (key: string) => key === 'lead' ? t('主助理') : key.startsWith('worker:') ? key.slice(7)
      : actors.get(key) || t('智能体') + ' ' + key.slice(0, 8);
  }, [snapshot, t]);
  const other = live?.selected !== conversationId ? live?.bots.find(bot => bot.id === conversationId) : undefined;
  return { actor, snapshot, other };
}

export function CallViewer({ target, onSelectConversation }: {
  target: CallTarget; onSelectConversation: (id: string) => void; onClose: () => void;
}) {
  const t = useUiText();
  const active = useReviewActive();
  const narrow = useNarrow();
  const { conversationId, callId } = target;
  const [runId, setRunId] = useState(target.runId);
  const query = useMemo(() => ({ ...target, runId }), [target, runId]);
  const group = !!(target.callIds?.length && runId);
  const [scope, setScope] = useState<Scope>(() => initialScope(target));
  const taskId = scope === 'task' ? target.taskId : undefined;
  const [filters, setFilters] = useState<Filters>({ ...emptyFilters, status: target.attention ? 'attention' : '',
    actor: target.agentId ?? '', tool: target.tool ?? '' });
  const [draft, setDraft] = useState('');
  const [composing, setComposing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(callId);
  const [reading, setReading] = useState(!!callId);
  const [previous, setPrevious] = useState<PreviousList>();
  const list = useRef<HTMLDivElement>(null);
  const reader = useRef<HTMLElement>(null);
  const pendingFocus = useRef(false);
  const { actor, snapshot, other } = useActorNames(conversationId);
  const liveTurn = snapshot?.run;
  const live = liveTurn?.state === 'running' && (scope === 'conversation' || liveTurn.id === runId);
  const filtering = Object.values(filters).some(Boolean);
  const searching = draft !== filters.term;
  const options = useCallChoices(query, scope, active, expanded || !!filters.term.trim());
  const search = useMemo(() => searchCalls(filters, options.choices, actor, verb => t(toolActionTitle(verb))),
    [filters, options.choices, actor, t]);
  const waiting = scope !== 'group' && ((!options.choices && !!filters.term.trim()) || options.status === 'missing');
  const invalid = !!search.error || search.empty;
  const history = useCallHistory(query, scope, active && !waiting && !invalid, live, filters, {
    body: scope === 'group' ? undefined : search.body,
    complete: scope === 'group' ? (target.callIds?.length ?? 0) > 100 && (expanded || filtering) : search.overflow,
  });
  const status = invalid ? 'ready' : waiting ? options.status : history.status;
  const calls = invalid || waiting ? undefined : history.calls;
  const { language } = useInterfacePreferences();
  const matches = useMemo(() => filterCalls(calls ?? [], filters, call =>
    [actor(actorKey(call)), t(toolActionTitle(call))]), [calls, filters, actor, t]);
  const showZone = useMemo(() => {
    const offset = matches.length && new Date(matches[0].startedAt).getTimezoneOffset();
    return matches.some(row => new Date(row.startedAt).getTimezoneOffset() !== offset);
  }, [matches]);
  const stamp = useMemo(() => new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    ...((scope === 'conversation' || scope === 'task') && { month: 'numeric', day: 'numeric' }),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    ...(showZone && { timeZoneName: 'short' }),
    ...((scope === 'run' || scope === 'group') && { fractionalSecondDigits: 3 }),
  }), [language, scope, showZone]);
  const stats = callStats(matches);
  const preferred = filtering ? matches[0] : matches.find(call => needsAttention(outcome(call))) ?? matches[0];
  // A task or checkpoint can refer to an older call outside the loaded page.
  // Only a user changing the query should drop that explicit selection.
  const pointed = selected && (selected === callId || selected === filters.related);
  const chosen = !filtering || pointed || status !== 'ready' || matches.some(row => row.id === selected) ? selected : undefined;
  const id = status === 'missing' || status === 'unsupported' || invalid || waiting ? undefined : chosen ?? preferred?.id;
  const current = matches.find(call => call.id === id);
  const hint = snapshot?.calls.find(call => call.id === id);
  const record = useCallRecord(conversationId, id, active && !searching && (!narrow || reading),
    [hint?.state, hint?.permission, hint?.endedAt].join('/'), scope === 'conversation' ? undefined : runId, taskId);
  const error = (state: string) => state === 'unsupported' ? t('当前主机版本不支持完整筛选。请更新后重试。') :
    state === 'missing' ? t('记录不存在或已无权查看。') : t('暂时无法读取，请重试。');

  function changeDraft(value: string) {
    pendingFocus.current = false;
    setDraft(value);
  }

  const update = useCallback((next: Partial<Filters>) => {
    if (next.term !== undefined) setDraft(next.term);
    if (next.related === '') setPrevious(undefined);
    setFilters(previous => ({ ...previous, ...next }));
    setSelected(undefined);
    setReading(false);
    if (list.current) list.current.scrollTop = 0;
  }, []);

  useEffect(() => {
    if (!searching || composing || !active) return;
    const timer = window.setTimeout(() => update({ term: draft }), draft ? 240 : 0);
    return () => window.clearTimeout(timer);
  }, [active, composing, draft, searching, update]);

  useLayoutEffect(() => {
    if (!pendingFocus.current || searching || status === 'loading') return;
    pendingFocus.current = false;
    if (active && matches[0]) {
      if (!narrow) setSelected(matches[0].id);
      list.current?.querySelector<HTMLButtonElement>('.work-entry')?.focus();
    }
  }, [active, matches, narrow, searching, status]);

  function related(call: CallDetail) {
    setPrevious(before => before ?? { filters, runId, scope, selected: call.id, expanded });
    setExpanded(false);
    if (!taskId) {
      setRunId(call.runId);
      setScope('run');
    }
    update({ ...emptyFilters, tool: call.name, exactTarget: callSubject(call), related: call.id });
    setSelected(call.id);
    requestAnimationFrame(() => list.current?.focus({ preventScroll: true }));
  }

  function choose(key: string) {
    setSelected(key);
    setReading(true);
    if (narrow) requestAnimationFrame(() => reader.current?.focus({ preventScroll: true }));
  }

  useReviewBack(narrow && reading ? () => {
    setReading(false);
    requestAnimationFrame(() => {
      const entry = list.current?.querySelector<HTMLButtonElement>('[aria-current=true]')
        ?? list.current?.querySelector<HTMLButtonElement>('.work-entry');
      (entry ?? list.current)?.focus({ preventScroll: true });
      entry?.scrollIntoView({ block: 'nearest' });
    });
  } : previous ? () => {
    setRunId(previous.runId);
    setScope(previous.scope);
    update(previous.filters);
    setExpanded(previous.expanded);
    setSelected(previous.selected);
    setReading(true);
    setPrevious(undefined);
    requestAnimationFrame(() => reader.current?.focus({ preventScroll: true }));
  } : undefined);

  // Keep a deep link in view when the list arrives after its detail.
  const highlight = current?.id;
  useLayoutEffect(() => {
    if (!highlight || !active || narrow) return;
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [highlight, active, narrow]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const destination = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: matches.length - 1 };
    if (!Object.hasOwn(destination, event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = destination[event.key as keyof typeof destination];
    const row = matches[next];
    if (!row) return;
    if (!narrow) setSelected(row.id);
    list.current?.querySelectorAll<HTMLButtonElement>('.work-entry')[next]?.focus();
  }

  const retry = waiting ? options.refresh : history.more ?? history.reload;
  const failed = status === 'error' || status === 'missing' || status === 'unsupported';
  const paging = failed ?
    <WorkNotice error={error(status)} retry={retry} /> :
    calls && history.more && <button type="button" className="rp-call-inline rp-call-more" disabled={status === 'loading'}
      onClick={() => { setSelected(id); history.more?.(); }}>{t(history.forward ? '加载更多' : '加载更早的调用')}</button>;
  const empty = search.error || (filtering ? '没有匹配的内容' : '暂无可查看的调用。');
  const from = filters.start.replace('T',' '), to = filters.end.replace('T',' ');
  const range = from === to ? from : from && to ? from + ' – ' + (from.slice(0,10) === to.slice(0,10) ? to.slice(11) : to) :
    from ? t('从') + ' ' + from : t('至') + ' ' + to;
  const term = filters.term.trim();
  const filename = /[\\/]/.test(term) && !term.includes('://') ? term.split(/[\\/]/).pop() : undefined;
  const description = [filters.status && t(filters.status === 'attention' ? '需留意' : outcomeLabels[filters.status]),
    filters.actor && actor(filters.actor), filters.tool, filters.exactTarget, range,
  ].filter(Boolean).join(' · ');
  const summary = [history.more ? t('已加载 {n} 条').replace('{n}', String(stats.total)) : countLabel(stats.total, t), countsText(stats, t),
    stats.total > 1 && stats.span !== undefined && t('跨度') + ' ' + durationText(stats.span, t)].filter(Boolean).join(' · ');
  return <section className="work-columns rp-calls" aria-label={t('工具调用')} data-detail={reading}>
    <aside className="work-list" aria-label={t('调用列表')}>
      <div className="work-list-head">
        {scope === 'task' ? <h3>{t('本任务调用')}</h3> : runId ? <select aria-label={t('调用范围')} value={scope} onChange={e => {
          setScope(e.target.value as Scope);
          update(emptyFilters);
        }}>
          {group && <option value="group">{t('本组调用')}</option>}
          <option value="run">{t('本轮调用')}</option>
          <option value="conversation">{t('整个会话')}</option>
        </select> : <h3>{t(scope === 'group' ? '本组调用' : '整个会话')}</h3>}
        <div className="rp-call-tools">
          <RoppoButton variant="ghost" size="icon" title={t('刷新调用')} icon={<RefreshCw size={15} />}
            disabled={status === 'loading' || invalid} onClick={() => { options.refresh(); history.reload(); record.refresh(); }} />
          <RoppoButton variant="ghost" size="icon" title={t(expanded ? '收起筛选' : '筛选调用')} aria-expanded={expanded}
            icon={<SlidersHorizontal size={16} />} onClick={() => setExpanded(!expanded)} />
        </div>
      </div>
      {other && <button type="button" className="rp-call-inline rp-call-owner" onClick={() => onSelectConversation(conversationId)}>
        {t('查看会话')} · {other.displayTitle ?? other.name}<ChevronRight size={14} aria-hidden />
      </button>}
      <div className="work-search" spellCheck={false} autoCapitalize="off" onBlur={() => { pendingFocus.current = false; }}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={event => {
          // Firefox may commit the DOM value before dispatching the final input event.
          if (event.target instanceof HTMLInputElement) changeDraft(event.target.value);
          setComposing(false);
        }} onKeyDown={event => {
        if (!(event.target instanceof HTMLInputElement) || composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && draft) {
          event.preventDefault();
          update({ term: '' });
        } else if (event.key === 'Enter' && searching) {
          event.preventDefault();
          update({ term: draft });
        } else if (event.key === 'ArrowDown' && (searching || status === 'loading')) {
          event.preventDefault();
          pendingFocus.current = true;
          if (searching) update({ term: draft });
        } else if (event.key === 'ArrowDown' && matches.length) {
          event.preventDefault();
          if (!narrow) setSelected(matches[0].id);
          list.current?.querySelector<HTMLButtonElement>('.work-entry')?.focus();
        }
      }}>
        <RoppoInput prefixIcon={<Search size={15} />} value={draft} clearLabel={t('清空输入')}
          placeholder={t('搜索工具、文件名或执行者')}
          inputProps={{ 'aria-label': t('搜索调用'), maxLength: 256, autoComplete: 'off' }}
          onChange={changeDraft} />
      </div>
      {expanded && <FilterFields calls={calls ?? []} actor={actor} filters={filters} choices={status === 'missing' ? undefined : options.choices}
        error={search.error} update={update} />}
      {expanded && scope !== 'group' && !waiting && options.status !== 'ready' && !options.choices &&
        (options.status === 'loading' ? <p className="rp-call-overview" role="status">{t('正在加载筛选项…')}</p> :
          <WorkNotice error={error(options.status)} retry={options.refresh} />)}
      {description && <div className="rp-call-applied">
        <span title={description}>{description}</span>
        <button type="button" className="rp-call-inline" onClick={() => update(emptyFilters)}>{t('清除筛选')}</button>
      </div>}
      {filters.related && <p className="rp-call-overview">
        {t(filters.exactTarget ? '仅匹配工具和目标，无法确认是否重试。' : '仅匹配工具名，无法确认是否重试。')}
        {/^[^/\\]+\.[\p{L}\p{N}_+-]+$/u.test(filters.exactTarget) && ' ' + t('同名文件可能来自不同目录。')}
      </p>}
      {calls && !!matches.length && <p className="rp-call-overview" role="status">{summary}</p>}
      {record.data && !current && status === 'ready' && (
        <p className="rp-call-overview">{t('所选调用不在当前列表中。')}</p>
      )}
      <div ref={list} className="work-entries clean-scroll rp-call-list" tabIndex={-1}
        aria-busy={searching || status === 'loading'}>
        {!history.forward && paging}
        {matches.map((call, index) => {
          const elapsed = callDuration(call);
          const verb = t(toolActionTitle(call));
          const label = callSubject(call);
          return <button type="button" className="work-entry" key={call.id} aria-current={call.id === id}
            tabIndex={narrow || (current ? call.id === id : !index) ? 0 : -1}
            onKeyDown={event => navigate(event, index)} onClick={() => choose(call.id)}>
            <span className="work-entry-text">
              <span className="work-entry-title">{label ? verb + ' ' + label : verb === t('调用工具') ? call.name : verb}</span>
              <span className="work-meta">
                <CallStatus call={call} />
                {elapsed !== undefined && <span>{durationText(elapsed, t)}</span>}
                {call.id === filters.related && <span className="rp-call-origin">{t('原调用')}</span>}
                {actorKey(call) !== 'lead' && <span>{actor(actorKey(call))}</span>}
                <time>{stamp.format(call.startedAt)}</time>
              </span>
            </span>
            <ChevronRight className="work-next" size={16} aria-hidden />
          </button>;
        })}
        {status === 'loading' && <p className="work-list-empty" role="status">{t('正在加载…')}</p>}
        {status === 'ready' && !searching && !matches.length && !(search.error && expanded) && <div className="work-list-empty" role="status">
          {t(empty)}
          {term && !invalid && <small>{t('可搜索工具、已显示的目标、站点、执行者和调用 ID。')}</small>}
          {filename && !invalid && <button type="button" className="rp-call-inline"
            onClick={() => update({term:filename})}>{t('仅搜索文件名')}</button>}
        </div>}
        {history.forward && paging}
      </div>
    </aside>
    <section ref={reader} tabIndex={-1} className="work-reader" aria-label={t('调用详情')}>
      {record.data ? <div className="work-record" key={record.data.call.id}>
        <CallRecordView data={record.data} related={related} actor={actor(actorKey(record.data.call))}
          conversationId={conversationId} taskId={taskId} />
      </div> : (id ? record.status : status) === 'loading' ?
        <p className="review-placeholder" role="status">{t('正在加载…')}</p> :
        id ? <WorkNotice error={error(record.status)} retry={record.refresh} /> :
        failed ? <WorkNotice error={error(status)} retry={retry} /> :
        <WorkEmpty icon={ListTree} title={t(empty)} />}
    </section>
  </section>;
}
