import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronRight, Download, FileDiff, FileText, GitCommitHorizontal, ListTree, Workflow } from 'lucide-react';
import type { RunInsights } from '../../../../src/chat-insight-contract';
import type { WorkResult } from '../../../shared/task-center';
import { RunSourceDisclosure } from './RunSources';
import { request, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { useOpenCall, useOpenEvidence, useOpenTasks, useReviewActive } from '../live/review-navigation';
import { workLabel, workTime } from '../live/task-center';
import type { ActionProps, TaskExecution } from '../live/task-details';
import { CopyButton } from './preserved/CopyButton';
import { RoppoButton } from './ui/RoppoPrimitives';
import type { TaskLinks } from './TaskCenterDetail';
import { CommandLinks } from './CommandReceipt';

const bytes = (value: number) => value >= 1024 * 1024 ? (value / 1024 / 1024).toFixed(1) + ' MiB'
  : value >= 1024 ? (value / 1024).toFixed(1) + ' KiB' : value + ' B';
const elapsed = (value: number) => value < 1000 ? Math.round(value) + ' ms'
  : value < 60_000 ? (value / 1000).toFixed(1) + ' s'
  : Math.floor(value / 60_000) + ' min ' + Math.floor(value % 60_000 / 1000) + ' s';

function RunCalls({ conversationId, runId, revision }: { conversationId: string; runId: string; revision: number }) {
  const t = useUiText();
  const open = useOpenCall();
  const active = useReviewActive();
  const [info, setInfo] = useState<RunInsights | null>();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    request<RunInsights>(threadPath(conversationId, '/insights?run=' + encodeURIComponent(runId)),
      { signal: controller.signal, cache: 'no-store' }).then(data => {
        if (!controller.signal.aborted) setInfo(data.runId === runId ? data : null);
      }).catch(() => { if (!controller.signal.aborted) setInfo(null); });
    return () => controller.abort();
  }, [active, conversationId, runId, revision]);
  const stats = info?.tools;
  const attention = stats && (stats.failed + stats.denied + stats.unknown + stats.mixed + stats.pending + stats.cancelled);
  const parts = [
    stats && t('{n} 次工具调用').replace('{n}', String(stats.count)),
    info?.elapsedMs != null && elapsed(info.elapsedMs),
    info?.usage.totalTokens != null && info.usage.totalTokens.toLocaleString() + ' tokens',
    (info?.truncated || stats?.partial || info?.usage.partial) && t('部分记录'),
  ].filter(Boolean);
  return <>
    <button type="button" onClick={() => open({ conversationId, runId })}>
      <ListTree size={16} aria-hidden />
      <span>{parts.join(' · ') || t('查看本轮调用')}</span><ChevronRight size={15} aria-hidden />
    </button>
    {!!attention && stats && <button type="button" className="task-attention"
      onClick={() => open({ conversationId, runId, attention: true })}>
      <span>{[['失败', stats.failed], ['已拒绝', stats.denied], ['结果待核实', stats.unknown], ['混合结果', stats.mixed],
        ['待审批', stats.pending], ['已取消', stats.cancelled]]
        .filter(([, count]) => !!count).map(([label, count]) => t(String(label)) + ' ' + count).join(' · ')}</span>
      <ChevronRight size={15} aria-hidden />
    </button>}
  </>;
}

export function RunResult({ entry, item, onOpenChanges, onSelectConversation, submit, disabled, revision }:
  TaskLinks & ActionProps & { item: WorkResult; revision: number }) {
  const t = useUiText();
  const { conversationId } = entry;
  const { runId, changes, reply } = item;
  const openTasks = useOpenTasks();
  const openEvidence = useOpenEvidence();
  const versions = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const file of item.documents) counts.set(file.name, (counts.get(file.name) ?? 0) + 1);
  const version = (name: string) => {
    if (counts.get(name) === 1) return '';
    const n = (versions.get(name) ?? 0) + 1;
    versions.set(name, n);
    return ' · ' + t('第 {n} 份').replace('{n}', String(n));
  };
  return <>
    {item.uncertain && <p role="alert">{t('执行结果未知。请先核对调用和实际结果，避免重复操作。')}</p>}
    {!!item.background && <p>{t('仍有 {n} 项后台工作').replace('{n}', String(item.background))}</p>}
    {!item.uncertain && item.pendingWork && ['paused', 'running', 'queued'].includes(item.state) &&
      <div className="task-actions">
        <RoppoButton size="sm" disabled={disabled} variant="outline" onClick={() => submit(
          item.state === 'paused' ? '/resume' : '/pause', { runId },
          item.state === 'paused' ? '已请求继续。' : '已请求暂停。',
        )}>{t(item.state === 'paused' ? '继续任务' : '暂停任务')}</RoppoButton>
      </div>}
    {!item.schedule && <div className="task-links">
      {item.commands && <CommandLinks commands={item.commands} conversationId={conversationId} runId={runId} />}
      <RunCalls conversationId={conversationId} runId={runId} revision={revision} />
      {!!changes.edits && <button type="button" onClick={() => onOpenChanges({ conversationId, runId })}>
        <FileDiff size={16} aria-hidden />
        <span>{t('{files} 个文件 · {edits} 次变更').replace('{files}', String(changes.files)).replace('{edits}', String(changes.edits))}</span>
        <ChevronRight size={15} aria-hidden />
      </button>}
    </div>}
    {!!item.documents.length && <>
      <h4>{t('交付文件')}</h4>
      <div className="task-links">
        {item.documents.map(file => <button type="button" key={file.id}
          onClick={() => openEvidence({ conversationId, deliveryId: file.id })}>
          <FileText size={16} aria-hidden /><span>{file.name}{version(file.name)}</span>
          <small>{bytes(file.size)}</small><ChevronRight size={15} aria-hidden />
        </button>)}
      </div>
    </>}
    {item.checklist && <details>
      <summary>{t(item.checklist.live ? '本轮清单' : '本轮清单快照')}
        <small>{t('已勾选')} {item.checklist.steps.filter(s => s.state === 'completed').length} / {item.checklist.steps.length}</small>
      </summary>
      {item.checklist.steps.map((step, i) => <p key={i} className="task-fact">
        <span>{step.title}</span><small>{t(step.state === 'pending' ? '未开始' : workLabel(step.state))}</small>
      </p>)}
    </details>}
    {!!item.tasks.length && <>
      <h4>{t('任务与验收')}</h4>
      <div className="task-links">{item.tasks.map(task => <button type="button" key={task.id}
        onClick={() => openTasks({ conversationId, taskId: task.id })}>
        <span>{task.title}</span><small>{t(workLabel(task.state))}</small><ChevronRight size={15} aria-hidden />
      </button>)}</div>
    </>}
    {!!item.workflows.length && <>
      <h4>{t('工作流')}</h4>
      {item.workflows.map(flow => <p className="task-fact" key={flow.id}>
        <Workflow size={16} aria-hidden /><span>{flow.name}</span><small>{t(workLabel(flow.state))}</small>
      </p>)}
    </>}
    {!!item.commits.length && <>
      <h4>{t('提交记录')}</h4>
      {item.commits.map(commit => <p className="task-fact" key={commit.kind + commit.sha}>
        <GitCommitHorizontal size={16} aria-hidden /><code>{commit.sha}</code>
        <CopyButton label={t('复制提交编号')} value={commit.sha} />
        <small>{t(commit.kind === 'push' ? '推送' : '项目交付')}
          {commit.check && ' · ' + t(commit.check === 'passed' ? '检查通过' : '检查失败')}</small>
      </p>)}
    </>}
    {item.updates && <details className="turn-updates" open={item.updates.total <= 3}>
      <summary>{t('补充指令')}<small>{item.updates.total === item.updates.messages.length
        ? item.updates.total : t('共 {total} 条，显示最近 {n} 条')
          .replace('{total}', String(item.updates.total)).replace('{n}', String(item.updates.messages.length))}</small></summary>
      <div className="task-links">
        {item.updates.messages.map(update => <button type="button" key={update.id}
          title={t('定位原消息')} onClick={() => onSelectConversation(conversationId, update.id)}>
          <span>{update.excerpt}</span>
          <small>{t(update.entered ? '已加入上下文' : '已接收补充')}</small>
          <ArrowUpRight size={14} aria-hidden />
        </button>)}
      </div>
      <small>{t(item.updates.messages.some(update => update.entered)
        ? '加入上下文表示已写入本轮输入历史。是否采用请核对回复。' : '仅确认后端已接收。是否采用请核对回复。')}</small>
    </details>}
    {reply && <>
      <h4>{t('助理回复')}</h4>
      <p className="task-text">{reply.text}{reply.truncated && '…'}</p>
      <button className="task-text-action" type="button" onClick={() => onSelectConversation(conversationId, reply.id)}>
        {t('定位回复')}<ArrowUpRight size={14} aria-hidden />
      </button>
      {item.hasSources && <RunSourceDisclosure conversationId={conversationId} runId={runId} replyId={reply.id}
        revision={revision} onSelectConversation={onSelectConversation} />}
    </>}
  </>;
}

const events: Record<string, string> = {
  created: '已创建', received: '收到请求', started: '开始执行', plan: '计划更新', report: '提交报告',
  closed: '已结束', result: '交回结果', files: '交回文件', reply: '助理回复', opening: '回应请求',
};
export function TaskResult({ item, entry, onSelectConversation, submit, disabled }:
  ActionProps & TaskLinks & { item: TaskExecution }) {
  const t = useUiText();
  const openCalls = useOpenCall();
  const { conversationId } = entry;
  const { activity, calls, acceptance } = item;
  const overflow = acceptance?.overflow;
  return <>
    {activity.objective && activity.objective !== activity.title && <p className="task-text">{activity.objective}</p>}
    {activity.nextAction && !['completed', 'cancelled'].includes(activity.state) && <>
      <h4>{t('下一步')}</h4><p className="task-text">{activity.nextAction}</p>
    </>}
    {(!!calls.length || !!activity.steps.length) && <div className="task-links">
      {!!calls.length && <button type="button" onClick={() => openCalls({ conversationId, taskId: entry.id })}>
        <ListTree size={16} aria-hidden /><span>{t('查看相关调用')} · {calls.length}{item.callsTruncated && '+'}</span>
        <ChevronRight size={15} aria-hidden />
      </button>}
      {activity.steps.map(step => <p className="task-fact" key={step.id}>
        <span>{step.title}</span>{step.state && <small>{t(workLabel(step.state))}</small>}
      </p>)}
    </div>}
    {item.unlinkedCalls && <p>{t('旧工具记录缺少轮次信息，无法查看对应详情。')}</p>}
    {acceptance && <>
      <h4>{t('验收进度')} · {t(workLabel(acceptance.state))}</h4>
      {acceptance.state === 'held' && <p>{acceptance.reason === 'size'
        ? t('验收材料超出限制。请在原会话中精简材料，再重新验收。')
        : t('验收未能完成。重新验收会核对现有材料。')}</p>}
      {overflow && <p>{bytes(overflow.bytes)} / {bytes(overflow.limitBytes)}</p>}
      {acceptance.files.map(file => <a key={file.id} className="task-text-action" download
        href={threadPath(conversationId, '/deliveries/' + encodeURIComponent(file.id) + '?acceptance=' + encodeURIComponent(entry.id))}>
        <Download size={15} aria-hidden />{file.name}
      </a>)}
      {acceptance.state === 'held' && acceptance.revision !== undefined && <div className="task-actions">
        <RoppoButton size="sm" variant="outline" disabled={disabled} onClick={() =>
          submit('/task-acceptance', { task: entry.id, revision: acceptance.revision }, '已请求重新验收。')}>
          {t('重新验收')}
        </RoppoButton>
      </div>}
    </>}
    {!!item.rounds.length && <h4>{t('验收记录')}</h4>}
    {item.rounds.map((round, i) => <details key={i} open={i === 0}>
      <summary>{round.title || t('整体验收')} · {t(workLabel(round.state))}
        <small>{workTime(round.at)}</small></summary>
      {round.checks.map((check, j) => <p key={j} className="task-fact">
        <span>{check.label}</span>
        <small>{t(check.method === 'program' ? '程序检查' : '模型评估')} · {t(workLabel(check.verdict))}</small>
      </p>)}
    </details>)}
    {!!activity.tickets.length && <h4>{t('分工进度')}</h4>}
    {activity.tickets.map(ticket => <div key={ticket.id}>
      <p className="task-fact"><span>{ticket.title}</span>
        <small>{ticket.workerId} · {t(workLabel(ticket.expiredReview ? 'review_expired' : ticket.state))}</small>
      </p>
      {(ticket.question || ticket.summary) && <p className="task-text">{ticket.question || ticket.summary}</p>}
      {ticket.expiredReview && <details key={ticket.expiredReview}>
        <summary>{t('结束过期任务')}</summary>
        <p className="task-text">{t('这将停止该任务。请先核对最近的报告和已交付文件。')}</p>
        <RoppoButton size="sm" variant="danger" disabled={disabled} onClick={() =>
          submit('/close-expired-review', { ticketId: ticket.id, reviewId: ticket.expiredReview }, '任务已结束。')}>
          {t('确认结束任务')}
        </RoppoButton>
      </details>}
    </div>)}
    {!!item.events.length && <details>
      <summary>{t('执行节点')} · {item.events.length}</summary>
      {item.events.map(event => {
        const label = t(events[event.kind] ?? '已记录');
        const link = !!event.runId && ['received', 'reply'].includes(event.kind);
        return <p key={event.id} className="task-fact">
          {link ? <button type="button" className="task-text-action"
            onClick={() => onSelectConversation(conversationId, event.id)}>{label}<ArrowUpRight size={14} aria-hidden /></button>
            : <span>{label}</span>}
          {event.waitMs !== undefined && <small>{t('排队')} {elapsed(event.waitMs)}</small>}
          <small>{workTime(event.at)}</small>
        </p>;
      })}
    </details>}
  </>;
}
