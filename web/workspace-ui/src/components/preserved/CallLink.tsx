import { Check, ChevronRight, CircleAlert, Clock3 } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import { useOpenCall } from '../../live/call-view';
import { callDuration, callStats, countLabel, countsText, durationText, needsAttention, outcome, outcomeLabels, visibleCall } from '../../live/call-summary';
import type { PreservedToolCall } from './ThinkingActivityCard';
import './call-link.css';

type CallLinkProps = { conversationId?: string; calls: readonly PreservedToolCall[] };

export function CallLink({ conversationId, calls }: CallLinkProps) {
  const t = useUiText();
  const open = useOpenCall();
  const items = calls.filter(visibleCall);
  const first = items[0];
  if (!conversationId || !first?.runId) return null;
  const group = calls.length > 1;
  const stats = callStats(items);
  const state = group ? (stats.attention ? 'mixed' : stats.counts.running ? 'running' : 'completed') : outcome(first);
  const Icon = state === 'completed' ? Check : state === 'running' ? Clock3 : CircleAlert;
  const status = group ? countLabel(stats.total, t) : t(outcomeLabels[outcome(first)]);
  const summary = group ? countsText(stats, t, true) : state === 'running' ? '' : durationText(callDuration(first), t);
  const label = [t('查看调用详情'), !group && (first.trace?.label || first.target || first.name), status, summary].filter(Boolean).join(' · ');
  return (
    <button className="rp-call-jump" data-state={state} type="button" aria-label={label} title={label}
      onClick={() => open({ conversationId, runId: first.runId,
        ...(group ? { callIds: items.map(call => call.id) } : { callId: first.id }) })}>
      <Icon size={12} aria-hidden="true" />
      {(group || state !== 'completed' || summary === '—') && <span>{status}</span>}
      {summary && summary !== '—' && <span>{summary}</span>}
      <ChevronRight className="rp-call-next" size={12} aria-hidden="true" />
    </button>
  );
}

/** Also keeps the call history reachable for tiny/overlapping bars and
 * assistants that have left the active timeline. */
export function CallSummary({ conversationId, calls, breakdown }: CallLinkProps & { breakdown?: boolean }) {
  const t = useUiText();
  const open = useOpenCall();
  const items = calls.filter(visibleCall);
  const first = items[0];
  if (!conversationId || !first?.runId) return null;
  const runId = first.runId;
  const stats = callStats(items);
  const count = countLabel(stats.total, t);
  const all = countsText(stats, t);
  const issues = countsText(stats, t, true);
  const callId = stats.attention === 1 ? items.find(call => needsAttention(outcome(call)))?.id : undefined;
  return (
    <div className="rp-call-summary">
      <button type="button" className="rp-call-count" title={all}
        aria-label={[t('查看本轮调用'), count, all].join(' · ')}
        onClick={() => open({ conversationId, runId })}>
        {count}
        {breakdown && stats.counts.completed ? <span>{stats.counts.completed} {t('成功')}</span> : null}
        {breakdown && stats.counts.running ? <span>{stats.counts.running} {t(outcomeLabels.running)}</span> : null}
        <ChevronRight className="rp-call-next" size={12} aria-hidden="true" />
      </button>
      {issues && (
        <button type="button" className="rp-call-issues" aria-label={t('查看需留意的调用') + ' · ' + issues}
          onClick={() => open({ conversationId, runId, attention: true, callId })}>
          <CircleAlert size={12} aria-hidden="true" />
          {issues}
        </button>
      )}
    </div>
  );
}
