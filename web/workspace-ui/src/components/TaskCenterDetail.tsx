import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { command, threadPath, WorkspaceRequestError } from '../live/api';
import { visibleProposal } from '../live/edit-approval';
import { useUiText } from '../live/interfaceText';
import { useOpenTasks, useReviewActive } from '../live/review-navigation';
import { useWorkspaceData } from '../live/WorkspaceData';
import { kindLabels, workError, workKey, workLabel, workTime } from '../live/task-center';
import { fetchTask, taskDescriptor, type ActionProps, type TaskCommand, type TaskData } from '../live/task-details';
import type { ReceiptTarget } from '../live/station';
import { commandRunning, type WorkEntry } from '../../../shared/task-center';
import { TaskCenterRequest } from './TaskCenterRequest';
import { RunResult, TaskResult } from './TaskCenterResult';
import { RoppoButton } from './ui/RoppoPrimitives';

export type TaskLinks = {
  onOpenReceipt(target: ReceiptTarget): void;
  onOpenStation?(peer: string, conversation: string): void;
  onSelectConversation(id: string, messageId?: string): void;
  onOpenChanges(target: { conversationId: string; runId?: string; patchId?: string }): void;
};

function Schedule({ entry, data, disabled, submit }: ActionProps & {
  data: Extract<TaskData, { kind: 'goal' | 'schedule' }>;
}) {
  const t = useUiText();
  const openTasks = useOpenTasks();
  if (data.kind === 'goal') {
    const goal = data.item;
    const resume = goal.state === 'paused';
    return <>
      {goal.progress && <><h4>{t('当前进展')}</h4><p className="task-text">{goal.progress}</p></>}
      {goal.focus && <><h4>{t('当前重点')}</h4><p className="task-text">{goal.focus}</p></>}
      {goal.reason && <p className="task-text">{goal.reason}</p>}
      <dl className="task-facts">
        {goal.wakeAt && <><dt>{t('下次跟进')}</dt><dd>{workTime(Date.parse(goal.wakeAt))}</dd></>}
        {goal.standingUntil && <><dt>{t('截至')}</dt><dd>{workTime(Date.parse(goal.standingUntil))}</dd></>}
      </dl>
      {['paused', 'scheduled', 'waiting'].includes(goal.state) && <>
        {resume && <small>{t('继续后会立即安排一次跟进。')}</small>}
        <div className="task-actions">
          <RoppoButton variant="outline" size="sm" disabled={disabled} onClick={() =>
            submit('/goals', { goalId: entry.id, action: resume ? 'resume' : 'pause', revision: goal.revision },
              resume ? '已请求继续。' : '已请求暂停。')}>{t(resume ? '继续委托' : '暂停委托')}</RoppoButton>
        </div>
      </>}
    </>;
  }

  const plan = data.item;
  const { timing, lastResult } = plan;
  const weekdays = timing.weekdays?.map(d =>
    new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(2025, 5, 1 + d)));
  const repeat = timing.kind === 'weekly' ? [t('每周'), weekdays?.join(' '), timing.time]
    : timing.kind === 'daily' ? [t('每天'), timing.time]
    : timing.kind === 'interval' ? [t('每 {n} 秒').replace('{n}', String(timing.intervalSeconds))] : [t('单次')];
  return <>
    <dl className="task-facts">
      <dt>{t('执行时间')}</dt><dd>{repeat.join(' ')} {timing.time && timing.timezone}</dd>
      <dt>{t('开始时间')}</dt><dd>{workTime(Date.parse(timing.startAt))}</dd>
      {timing.endAt && <><dt>{t('截至')}</dt><dd>{workTime(Date.parse(timing.endAt))}</dd></>}
      {plan.nextAt && <><dt>{t('下次执行')}</dt><dd>{workTime(plan.nextAt)}</dd></>}
      <dt>{t('上次执行')}</dt><dd>{plan.lastRun
        ? [workTime(plan.lastRun.at), t(workLabel(plan.lastRun.state))].join(' · ') : t('尚未运行')}</dd>
    </dl>
    {lastResult && <div className="task-links">
      <button type="button" onClick={() => openTasks({ conversationId: entry.conversationId, runId: lastResult.runId })}>
        <span>{t('查看最近结果')}</span><small>{workTime(lastResult.at)}</small><ArrowUpRight size={15} aria-hidden />
      </button>
    </div>}
    {!plan.closed && <div className="task-actions">
      <RoppoButton variant="outline" size="sm" disabled={disabled} onClick={() =>
        submit('/schedules', { id: entry.id, operationId: crypto.randomUUID(), expectedRevision: plan.revision,
          active: !plan.active }, plan.active ? '已暂停任务。' : '已启用任务。', 'PATCH')}>
        {t(plan.active ? '暂停任务' : '启用任务')}
      </RoppoButton>
    </div>}
  </>;
}

// Consecutive approvals can share a second. Keep the milliseconds visible,
// with the full zone in the accessible label and tooltip even on narrow screens.
const eventDate = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'numeric', day: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
});

function RequestTimes({ data, state }: {
  data: Extract<TaskData, { kind: 'request' | 'decision' }>; state: string;
}) {
  const t = useUiText(), card = data.item;
  const question = card.kind === 'choice' || card.kind === 'question' ||
    (card.kind === 'approval' && card.request.method === 'item/tool/requestUserInput');
  const created = card.createdAt;
  const decided = card.kind === 'file' ? card.review.resolvedAt : card.kind === 'choice' ? card.answeredAt
    : card.kind === 'question' ? card.question.answer?.at : card.decision?.at;
  const outcome = card.kind === 'approval' ? card.decision?.state ?? state : state;
  const time = (at?: number) => {
    if (!at || !Number.isSafeInteger(at) || at < 0 || at > 8.64e15 || (created && at < created))
      return t('时间未记录');
    const full = workTime(at, false, true);
    return <time dateTime={new Date(at).toISOString()} title={full} aria-label={full}>{eventDate.format(at)}</time>;
  };
  return <dl className="task-detail-meta task-times">
    <dt>{t(question ? '提问时间' : '申请时间')}</dt><dd>{time(created)}</dd>
    {data.kind === 'decision' && <>
      <dt>{t(workLabel(outcome))}</dt><dd>{time(decided)}</dd>
      {card.kind === 'approval' && card.executionEndedAt != null &&
        <><dt>{t('执行结束')}</dt><dd>{time(card.executionEndedAt)}</dd></>}
    </>}
    {(data.kind === 'request' || outcome !== state) && <><dt>{t('当前状态')}</dt><dd>{t(workLabel(state))}</dd></>}
  </dl>;
}

// Navigating back or closing a dialog cannot unsend an operation. A subsequent
// visit waits for the original request and rereads the existing host record.
const sending = new Map<string, Promise<unknown>>();

export function TaskCenterDetail({ entry, revision, source, onComplete, onRefresh, ...links }: TaskLinks & {
  entry: WorkEntry; revision: number; source?: string; onRefresh(): void; onComplete(message: string): void;
}) {
  const t = useUiText();
  const live = useWorkspaceData();
  const active = useReviewActive();
  const mounted = useRef(false);
  const [data, setData] = useState<TaskData>();
  const [error, setError] = useState('');
  const [sendingError, setSendingError] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState('');
  const [reload, setReload] = useState(0);
  const key = workKey(entry);
  const { conversationId } = entry;
  // Re-read the open result on a queue transition or input receipt. Ordinary
  // streaming deltas and updates to other runs should leave this panel alone.
  const view = live?.current;
  const turn = entry.kind === 'run' && view?.conversation.id === conversationId &&
    view.conversation.executionMode === 'direct' ? view : undefined;
  const turnInputs = turn && JSON.stringify([
    !!turn.waitingTurns?.includes(entry.id),
    // Promotion to the foreground can precede dispatch for the same ID.
    turn.reply?.runId === entry.id ? turn.reply.state : null,
    turn.run?.id === entry.id ? turn.run.state : null,
    ...turn.messages.filter(m => m.runId === entry.id && m.steeringState).map(m => [m.id, m.steeringState]),
  ]);
  const latestEntry = useRef(entry);
  useLayoutEffect(() => { latestEntry.current = entry; });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const selected = latestEntry.current;
    setLoading(true);
    setError('');
    const read = async () => {
      if (sending.has(key)) await sending.get(key)?.catch(() => undefined);
      if (signal.aborted) return;
      try {
        const value = await fetchTask(selected, signal);
        if (!signal.aborted) setData(value);
      } catch (e) {
        if (!signal.aborted) { setData(undefined); setError(workError(e)); }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    void read();
    return () => controller.abort();
  }, [active, revision, key, reload, turnInputs]);

  // A detached process can exit after its conversation has gone quiet.
  // Follow just the visible detail and stop as soon as all commands settle.
  const following = data?.kind === 'run' && data.item.commands?.some(commandRunning);
  useEffect(() => {
    if (!active || !following || loading || saving) return;
    const check = () => {
      if (document.visibilityState === 'visible') setReload(n => n + 1);
    };
    // The first list page also refreshes when it contains a detached job.
    // Leave extra time for that read, which refreshes this detail in turn.
    const timer = window.setTimeout(check, entry.execution === 'command_running' ? 5_000 : 3_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, following, loading, saving, entry.execution]);

  const disabled = !active || loading || saving || !!sendingError;
  const submit: TaskCommand = async (path, body, message, method) => {
    if (disabled || !data || sending.has(key)) return;
    setSaving(true);
    setSaved('');
    const sent = command<{ state?: string }>(threadPath(conversationId, path), body, method);
    sending.set(key, sent);
    try {
      const result = await sent;
      if (live?.selected === conversationId) void live.refresh(conversationId).catch(() => undefined);
      if (!mounted.current) return;
      const done = path === '/task-acceptance' && result.state === 'held' ? '验收仍需处理。' : message;
      setSaved(done);
      setLoading(true);
      onComplete(done);
    } catch (error) {
      if (!mounted.current) return;
      setSendingError(error instanceof WorkspaceRequestError && [403, 404, 409, 410].includes(error.status)
        ? '此项已处理、已更改或不再可见。' : '未能确认操作结果。请先刷新核对，避免重复提交。');
    } finally {
      sending.delete(key);
      if (mounted.current) setSaving(false);
    }
  };

  const { title, state, at } = data ? taskDescriptor(entry, data) : entry;
  const actionProps = { entry, disabled, submit };
  const messageId = data?.kind === 'run' ? data.item.messageId
    : data?.kind === 'task' ? data.item.events.find(e => e.kind === 'received' && e.runId)?.id
    : entry.kind === 'request' && ['user_input', 'harness_question'].includes(entry.state) ? 'question:' + entry.id
    : entry.kind === 'request' && ['harness', 'approval'].includes(entry.state) ? 'approval:' + entry.id
    : entry.kind === 'request' && entry.state === 'system' ? 'system-permission:' + entry.id : entry.messageId;
  const refresh = () => {
    setSendingError(''); setSaved(''); setReload(n => n + 1);
    onRefresh();
  };
  return <article className="task-detail clean-scroll" aria-busy={loading || saving}>
    <div className="task-detail-top">
      <small>{source === title ? t(kindLabels[entry.kind]) : source}</small>
      <button type="button" className="task-text-action" disabled={saving}
        onClick={() => links.onSelectConversation(conversationId, messageId)}>
        {t('打开原会话')}<ArrowUpRight aria-hidden size={15} />
      </button>
      <button type="button" title={t('刷新')} className="task-refresh task-detail-refresh"
        aria-label={t('刷新')} onClick={refresh} disabled={loading || saving}><RefreshCw size={15} aria-hidden /></button>
    </div>
    {error ? <div className="task-empty">
      <span role="alert">{t(error)}</span><button type="button" onClick={refresh}>{t('刷新')}</button>
    </div> : !data ? <p role="status">{t('正在加载…')}</p> : <>
      <h3>{visibleProposal(title) || t(kindLabels[entry.kind])}</h3>
      {data.kind === 'request' || data.kind === 'decision' ? <RequestTimes data={data} state={state} /> :
        <div className="task-detail-meta">
          {data.kind === 'run' && data.item.schedule && <span title={data.item.schedule.id}>{t('定时执行')}</span>}
          <span>{t(data.kind === 'run' && data.item.reply && state === 'completed' && following
            ? '助理已回复' : workLabel(state))}</span>
          {/* Source-only entries may be sorted by the chat's last update. */}
          {data.kind !== 'source' && !!at && <time>{workTime(at)}</time>}
        </div>}
      {sendingError && <div className="task-action-error">
        <p role="alert">{t(sendingError)}</p><button type="button" onClick={refresh}>{t('刷新')}</button>
      </div>}
      {saved && <p role="status">{t(saved)}</p>}
      {data.kind === 'source' && <p>{t('请回到原会话核对完整请求。')}</p>}
      {(data.kind === 'goal' || data.kind === 'schedule') && <Schedule {...actionProps} data={data} />}
      {(data.kind === 'request' || data.kind === 'decision') && <TaskCenterRequest
        key={data.item.kind === 'question' ? data.item.question.version : entry.id} {...actionProps} item={data.item}
        refresh={refresh} onOpenReceipt={links.onOpenReceipt} onOpenStation={links.onOpenStation} />}
      {data.kind === 'run' && <RunResult {...actionProps} {...links} item={data.item} revision={revision} />}
      {data.kind === 'task' && <TaskResult {...actionProps} {...links} item={data.item} />}
    </>}
  </article>;
}
