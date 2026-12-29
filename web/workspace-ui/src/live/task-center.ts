import { mergeWorkPage } from './task-summary';
export { workKey } from './task-summary';
import { useEffect, useRef, useState } from 'react';
import { chat, request, WorkspaceRequestError } from './api';
import { useReviewActive, type TaskTarget } from './review-navigation';
import type { WorkEntry, WorkKind, WorkPage, WorkView } from '../../../shared/task-center';

export const groupLabels: Record<WorkView, string> = {
  all: '全部', attention: '待处理', running: '进行中', scheduled: '日程与委托', history: '执行历史', approvals: '审批记录',
};
export const kindLabels: Record<WorkKind, string> = {
  request: '待处理', run: '本轮结果', task: '任务', schedule: '定时任务', goal: '长期委托', decision: '审批记录',
};
const stateLabels: Record<string, string> = {
  command_running: '后台命令运行中',
  unrecorded: '结果未记录', not_sent: '未发出', remote_accepted: '远端已接收', remote_stopped: '已处理停止请求', ready: '等待执行',
  pending: '排队中', queued: '排队中', running: '进行中', background: '后台运行中', active: '进行中',
  failed: '失败', blocked: '遇到阻碍', paused: '已暂停', held: '需检查', rebuilding: '恢复中',
  interrupted: '已中断', uncertain: '结果待核实', done: '已结束', completed: '已完成', complete: '已完成',
  cancelled: '已取消', cancel_requested: '正在取消', recorded: '已记录', reviewing: '复核中',
  review_expired: '复核已过期', needs_input: '待答复', planned: '已计划', scheduled: '已安排', waiting: '等待中',
  watching: '持续关注', disabled: '已停用', promoted: '已转为常规日程', expired: '已过期', answered: '已答复',
  approved: '已同意', denied: '已拒绝', closed: '已关闭', harness_question: '待答复', user_input: '待答复', question: '待确认',
  choice: '待选择', optional: '可选答复', harness: '待审批', approval: '待审批', file: '待审阅文件',
  system: '本机权限', plan: '待审核方案', executing: '执行中', passed: '通过', succeeded: '已成功',
  insufficient: '证据不足', errored: '检查出错', skipped: '已跳过', superseded: '已被替代', stale: '已变更', resolved: '已处理', stopped: '已停止',
};
export function workLabel(state: string) {
  return Object.hasOwn(stateLabels, state) ? stateLabels[state] : '状态未知';
}
export function initialEntry(target?: TaskTarget): WorkEntry | undefined {
  if (target?.approval) {
    const { id, state } = target.approval;
    const pending = state === 'pending';
    return { conversationId: target.conversationId, id, kind: pending ? 'request' : 'decision',
      title: '', state: pending ? 'approval' : state, at: 0, group: pending ? 'attention' : 'approvals' };
  }
  const id = target?.taskId ?? target?.runId;
  if (id && target) return {
    id, conversationId: target.conversationId, runId: target.runId, kind: target.taskId ? 'task' : 'run',
    title: '', state: 'recorded', at: 0, group: 'history',
  };
}

export function workTime(at?: number, short = false, decision = false) {
  if (!at || !Number.isFinite(at)) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (decision) {
    const showDate = !short || now.toDateString() !== date.toDateString();
    return date.toLocaleString(undefined, {
      ...(!short || now.getFullYear() !== date.getFullYear() ? { year: 'numeric' } : {}),
      ...(showDate && { month: 'numeric', day: 'numeric' }),
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      ...(!short && { fractionalSecondDigits: 3, timeZoneName: 'short' }),
    });
  }
  if (short && now.toDateString() === date.toDateString())
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleString(undefined, {
    ...(!short || date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    month: 'numeric', day: 'numeric', ...(!short ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

export function workError(err: unknown) {
  if (err instanceof WorkspaceRequestError && [403, 404, 409, 410].includes(err.status))
    return '此项已处理、已更改或不再可见。';
  return '读取失败，请刷新重试。';
}

type Load = { query: string; page?: WorkPage; error?: string; busy?: boolean; appending?: boolean };

export function useWorkList(query: string) {
  const active = useReviewActive();
  const [loaded, setLoaded] = useState<Load>({ query });
  const current = loaded.query === query ? loaded : undefined;
  const [revision, setRevision] = useState(0);
  const controller = useRef<AbortController>();
  const paged = useRef<string>();
  const refresh = () => { paged.current = undefined; setRevision(n => n + 1); };

  async function load(previous?: WorkPage) {
    controller.current?.abort();
    if (paged.current !== query) paged.current = undefined;
    const abort = new AbortController();
    controller.current = abort;
    const params = new URLSearchParams(query);
    if (previous?.next) params.set('before', previous.next);
    setLoaded(old => ({ query, busy: true, appending: !!previous, page: old.query === query ? old.page : undefined }));
    try {
      const page = await request<WorkPage>(chat + '/work-center?' + params, { signal: abort.signal, cache: 'no-store' });
      if (abort.signal.aborted) return;
      paged.current = previous ? query : undefined;
      setLoaded({ query, page: mergeWorkPage(previous, page) });
    } catch (error) {
      if (!abort.signal.aborted) setLoaded({ query, page: previous, error: workError(error) });
    }
  }

  useEffect(() => {
    if (active && paged.current !== query) void load();
    else if (active) setLoaded(old => ({ ...old, busy: false, appending: false }));
    return () => controller.current?.abort();
  }, [active, query, revision]);

  // Do not reset scroll or pagination while the user is reading older pages.
  const following = current?.page?.items.some(item => item.execution === 'command_running');
  useEffect(() => {
    if (!active || current?.busy) return;
    const check = () => {
      if (!paged.current && document.visibilityState === 'visible') refresh();
    };
    const timer = window.setInterval(check, following ? 3_000 : 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, following, current?.busy]);

  return {
    ...current, busy: !current || !!current.busy, revision, refresh,
    more: () => { if (active && !current?.busy && current?.page?.next) void load(current.page); },
  };
}
