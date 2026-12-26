import { internalChatTools } from '../../../../src/chat-visible-tools.ts';
import type { CallDetail, CallTiming } from './call-details';
import type { Call, Run } from './contracts';

type Translate = (label: string) => string;
type Observation = Pick<CallDetail, 'id' | 'state' | 'permission' | 'reported' | 'nativeBatch'> & {
  startedAt?: number; endedAt?: number;
};
export type Outcome = 'partial' | CallDetail['state'] | NonNullable<CallDetail['permission']>;
export const outcomeLabels: Record<Outcome, string> = {
  completed: '成功', partial: '部分完成', failed: '失败', interrupted: '已中断', denied: '已拒绝',
  uncertain: '结果未知', pending: '待审批', running: '进行中', cancelled: '已取消',
};

// The host records approval outcomes on a failed execution. Preserve the more
// precise reason, particularly when a write must not be retried.
export const outcome = (call: Observation): Outcome => call.permission ?? (
  call.nativeBatch?.completed && (call.nativeBatch.failed || call.nativeBatch.skipped) ? 'partial' : call.state
);

export function receiptMetadata(call: Call): Pick<Observation, 'nativeBatch' | 'reported'> {
  if (call.webBatch) {
    const nativeBatch = { completed: 0, failed: 0, skipped: 0 };
    for (const item of call.webBatch.items) nativeBatch[item.status]++;
    return { nativeBatch };
  }
  return call.kind === 'tool' && call.name.startsWith('opencode/') ? { reported: true } : {};
}
export const needsAttention = (state: Outcome) => state !== 'completed' && state !== 'running';
export const visibleCall = (call: { kind?: string; name: string; id: string }) =>
  call.kind === 'tool' && !internalChatTools.has(call.name) && !call.id.startsWith('capture:');

const interval = (start?: number, end?: number) =>
  start !== undefined && end !== undefined && Number.isFinite(start) && Number.isFinite(end) && end >= start
    ? end - start : undefined;

export function callDuration(call: Partial<Observation>) {
  return call.reported || call.state === 'running' || call.state === 'interrupted' ? undefined : interval(call.startedAt, call.endedAt);
}

export function durationText(ms: number | undefined, t: Translate) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms > 0 && ms < 0.1) return '<0.1 ms';
  if (ms < 1000) return +ms.toFixed(1) + ' ms';
  const seconds = Math.round(ms / 10) / 100;
  const last = (seconds < 60 ? seconds : Math.floor(seconds % 60)) + ' ' + t('秒');
  if (seconds < 60) return last;
  const minutes = Math.floor(seconds / 60);
  return (minutes >= 60 ? Math.floor(minutes / 60) + ' ' + t('小时') + ' ' : '') +
    (minutes % 60) + ' ' + t('分') + ' ' + last;
}

export function callStats(calls: readonly Observation[]) {
  const counts: Partial<Record<Outcome, number>> = {};
  const seen = new Set<string>();
  let attention = 0;
  let start = Infinity;
  let end = -Infinity;
  let complete = true;
  for (const call of calls) {
    if (seen.has(call.id)) continue;
    seen.add(call.id);
    const state = outcome(call);
    counts[state] = (counts[state] ?? 0) + 1;
    if (needsAttention(state)) attention++;
    if (callDuration(call) === undefined) complete = false;
    else {
      start = Math.min(start, call.startedAt!);
      end = Math.max(end, call.endedAt!);
    }
  }
  return { total: seen.size, attention, counts, span: complete ? interval(start, end) : undefined };
}

export function countLabel(n: number, t: Translate) {
  return t(n === 1 ? '1 次调用' : '{n} 次调用').replace('{n}', String(n));
}

export function countsText(stats: ReturnType<typeof callStats>, t: Translate, attentionOnly = false) {
  return (Object.keys(outcomeLabels) as Outcome[])
    .filter(key => stats.counts[key] && (!attentionOnly || needsAttention(key)))
    .map(key => stats.counts[key] + ' ' + t(outcomeLabels[key])).join(' · ');
}

export interface ProcessDuration {
  scope: 'foreground' | 'run' | 'tools';
  ms?: number;
}

/** timelineAt is a presentation ordering key, not the tool's completion time.
 * A Direct foreground reply can end while its delegated work is still live. */
export function processDuration(calls: readonly Call[], run?: Run): ProcessDuration {
  const direct = calls.filter(call => call.kind === 'direct').sort((a, b) => a.startedAt - b.startedAt);
  const start = direct[0]?.startedAt ?? run?.startedAt;
  const foreground = run?.foregroundEndedAt ?? direct.find(item => item.foregroundEndedAt !== undefined)?.foregroundEndedAt;
  if (foreground !== undefined) return { scope: 'foreground', ms: interval(start, foreground) };
  const last = direct.at(-1);
  const end = last?.state === 'interrupted' || last?.state === 'running' ? undefined : run?.endedAt ?? last?.endedAt;
  const elapsed = interval(start, end);
  const toolCalls = calls.filter(visibleCall);
  if (elapsed !== undefined && start !== undefined && toolCalls.every(call =>
    call.startedAt >= start && (call.endedAt ?? call.startedAt) <= start + elapsed)) return { scope: 'run', ms: elapsed };
  const tools = callStats(toolCalls.map(call => ({ ...call, ...receiptMetadata(call) })));
  return { scope: 'tools', ms: tools.span };
}

const stages: [keyof CallTiming, keyof CallTiming, string][] = [
  ['arrivedAtMs', 'responseAtMs', '等待响应完成'],
  ['responseAtMs', 'queuedAtMs', '进入队列'],
  ['queuedAtMs', 'admittedAtMs', '等待准入'],
  ['admittedAtMs', 'invokedAtMs', '准备调用'],
  ['invokedAtMs', 'hostStartAtMs', '启动宿主调用'],
  ['hostStartAtMs', 'returnedAtMs', '宿主执行'],
  ['returnedAtMs', 'receiptAtMs', '记录回执'],
  ['receiptAtMs', 'handoffAtMs', '交接结果'],
  ['handoffAtMs', 'nextInferenceAtMs', '等待下一次推理'],
];

/** Each duration needs two observations from the same activation. Missing
 * phases are unknown, never zero or the sum of concurrent work. */
export function callPhases(record: CallTiming) {
  return stages.flatMap(([from, to, label]) => {
    if (record.hostStartAtMs === undefined && from === 'invokedAtMs') {
      to = 'returnedAtMs';
      label = '调用至返回';
    }
    const ms = interval(record[from], record[to]);
    return ms === undefined ? [] : [{ label, ms, start: record[from]!, end: record[to]! }];
  });
}
