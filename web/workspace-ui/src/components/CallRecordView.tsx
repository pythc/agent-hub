import { Check, ChevronRight, CircleAlert, Clock3, File, UserRound } from 'lucide-react';
import type { CallDetail, CallRecord, CallTiming, RemoteApproval } from '../live/call-details';
import { visibleFileIssue, workspaceFileIssues } from '../../../../src/workspace-file-issues';
import { callSubject } from '../live/call-history';
import { toolActionTitle } from '../live/call-labels';
import { callDuration, callPhases, durationText, needsAttention, outcome, outcomeLabels, type Outcome } from '../live/call-summary';
import { useOpenTasks } from '../live/task-navigation';
import { useOpenCall } from '../live/call-view';
import { useOpenEvidence } from '../live/evidence-navigation';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { CopyButton } from './preserved/CopyButton';

export function CallStatus({ call, approval }: { call: CallDetail; approval?: RemoteApproval }) {
  const t = useUiText();
  const state = outcome(call);
  const confirmed = state === 'uncertain' && approval?.receipt && approval.receipt !== 'unknown';
  const decided = state === 'pending' && approval && approval.state !== 'pending';
  const Icon = state === 'completed' ? Check : state === 'running' || confirmed || decided ? Clock3 : CircleAlert;
  return <span className="rp-call-state" data-state={state} data-attention={needsAttention(state)}>
    <Icon size={13} aria-hidden />{t(confirmed ? '调用时未确认结果' : decided ? '调用时等待审批' : outcomeLabels[state])}
  </span>;
}

const notes: Partial<Record<Outcome, string>> = {
  uncertain: '结果未确认。请先核对实际改动，避免重复执行。',
  pending: '正在等待用户审批。',
  denied: '此操作未获授权。',
  interrupted: '调用中断，未记录可靠的结束时间。',
  cancelled: '审批已取消。',
  failed: '调用失败。未记录更多错误详情。',
};

const remoteState = { pending:'待审批', approved:'已同意', denied:'已拒绝', closed:'已关闭' };
const receiptState = { accepted:'远端已接收', stopped:'已处理停止请求', unknown:'结果待核实', rejected:'远端已拒绝' };

function Result({ call, approval }: { call: CallDetail; approval?: RemoteApproval }) {
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const issue = visibleFileIssue(call);
  const { nativeBatch, receipt } = call;
  const verified = approval?.receipt && approval.receipt !== 'unknown';
  const note = call.permission === 'uncertain' && verified ? '调用结束时没有拿到回执，后续已核实。'
    : call.permission === 'pending' && approval && approval.state !== 'pending' ? '此调用已提交审批，处理结果见审批记录。'
    : issue ? workspaceFileIssues[issue][language] : notes[outcome(call)];
  const units = { files: ['1 个文件', '{n} 个文件'], bytes: ['1 字节', '{n} 字节'], matches: ['1 项匹配', '{n} 项匹配'] };
  return <>
    {note && <p className="rp-call-note">{t(note)}</p>}
    {nativeBatch && <p>{t('批量任务')} · {[
      nativeBatch.completed + ' ' + t('成功'), nativeBatch.failed + ' ' + t('失败'), nativeBatch.skipped + ' ' + t('跳过'),
    ].join(' · ')}</p>}
    {receipt && <p>{t('回执')} · {receipt.kind === 'shell' ? t('命令任务') + ' ' + receipt.jobId :
      t(units[receipt.kind][receipt.count === 1 ? 0 : 1]).replace('{n}', receipt.count.toLocaleString())}</p>}
    {call.reported && <p className="rp-call-note">{t('仅收到执行回执，无法确定实际耗时。')}</p>}
  </>;
}

function Timing({ timing }: { timing?: CallTiming }) {
  const t = useUiText();
  const phases = timing ? callPhases(timing) : [];
  if (!phases.length) return <p className="rp-call-note">{t('暂无分段计时记录。')}</p>;
  const maximum = Math.max(...phases.map(stage => stage.ms));
  const incomplete = [timing?.admittedAtMs, timing?.invokedAtMs, timing?.hostStartAtMs, timing?.returnedAtMs,
    timing?.receiptAtMs, timing?.handoffAtMs, timing?.nextInferenceAtMs].includes(undefined);
  return <section className="rp-call-phases">
    <h3>{t('分段耗时')}</h3>
    <p className="rp-call-note">{t('调度器独立计时，宿主执行还包含调用前后的处理。')}
      {incomplete && ' ' + t('仅显示有起止记录的阶段。')}</p>
    <ol>
      {phases.map(({ label, ms }) => <li key={label}>
        <span>{t(label)}</span>
        <span aria-hidden className="rp-call-track"><i style={{ width: (maximum ? ms / maximum * 100 : 0) + '%' }} /></span>
        <span>{durationText(ms, t)}</span>
      </li>)}
    </ol>
  </section>;
}

function Identifiers({ call }: { call: CallDetail }) {
  const t = useUiText();
  const fields = [
    ['调用 ID', call.id], ['轮次 ID', call.runId], ['上级 ID', call.parentId],
    ['智能体 ID', call.agentId], ['工作进程 ID', call.workerId],
  ];
  return <details className="rp-call-ids">
    <summary>{t('调用标识')}</summary>
    <dl className="rp-call-facts">
      {fields.map(([label, value]) => value && label && <div key={label}>
        <dt>{t(label)}</dt>
        <dd><code>{value}</code><CopyButton value={value} label={t('复制') + ' ' + t(label)} className="rp-call-copy" /></dd>
      </div>)}
    </dl>
  </details>;
}

const parentLabels = { direct: '主助理', router: '调度助理', worker: '工作助理', subagent: '子智能体', tool: '工具' };

export function CallRecordView({ data, actor, conversationId, taskId, related }: {
  related: (call: CallDetail) => void;
  data: CallRecord; actor: string; conversationId: string; taskId?: string;
}) {
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const openCall = useOpenCall();
  const openEvidence = useOpenEvidence();
  const openTasks = useOpenTasks();
  const { call, parent, timing, deliveries, commits, remoteApproval: approval } = data;
  const action = t(toolActionTitle(call));
  const label = callSubject(call);
  const elapsed = callDuration(call);
  const clock = new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23', timeZoneName: 'short',
  });
  const model = [call.backend ?? parent?.backend, call.model ?? parent?.model].filter(Boolean).join(' · ');
  return <article className="work-article rp-call-detail clean-scroll" tabIndex={0}>
    <h2>{action}{label && label !== action ? ' ' + label : ''}</h2>
    <div className="work-meta" aria-live="polite">
      <CallStatus call={call} approval={approval} />
      {elapsed !== undefined && <span><Clock3 size={13} aria-hidden />{t('工具用时')} {durationText(elapsed, t)}</span>}
      <span><UserRound size={13} aria-hidden />{actor}</span>
    </div>
    <Result call={call} approval={approval} />
    <dl className="rp-call-facts">
      {approval && <div>
        <dt>{t(approval.receipt ? '最新回执' : '审批状态')}</dt>
        <dd className="rp-call-tool">
          <span>{t(approval.receipt ? receiptState[approval.receipt] : remoteState[approval.state])}</span>
          <button type="button" className="rp-call-inline"
            onClick={() => openTasks({ conversationId, approval: { id: approval.id, state: approval.state } })}>
            {t(approval.receipt ? '查看审批与回执' : '查看审批')}<ChevronRight size={13} aria-hidden />
          </button>
        </dd>
      </div>}
      <div><dt>{t('工具')}</dt><dd className="rp-call-tool"><code>{call.name}</code>{call.action && <span>{call.action}</span>}
        <button type="button" className="rp-call-inline" onClick={() => related(call)}>
          {t(taskId ? (label ? '本任务同工具与目标' : '本任务同工具调用')
            : label ? '本轮同工具与目标' : '本轮同工具调用')}<ChevronRight size={13} aria-hidden />
        </button>
      </dd></div>
      <div><dt>{t(call.reported ? '回执时间' : '开始时间')}</dt><dd>{clock.format(call.startedAt)}</dd></div>
      {elapsed !== undefined && <div><dt>{t('结束时间')}</dt><dd>{clock.format(call.endedAt)}</dd></div>}
      {model && <div><dt>{t('模型')}</dt><dd>{model}</dd></div>}
      {parent && <div><dt>{t('上级调用')}</dt><dd>{parent.kind === 'tool'
        ? <button type="button" className="rp-call-inline" onClick={() => openCall({ conversationId, callId: parent.id,
          ...(taskId ? { taskId } : { runId: parent.runId }) })}>
          {parent.name}<ChevronRight size={14} aria-hidden />
        </button> : t(parentLabels[parent.kind])}</dd></div>}
      {!!call.trace?.sites?.length && <div><dt>{t('站点')}</dt><dd>{call.trace.sites.join(' · ')}</dd></div>}
      {commits?.map(({ kind, sha }) => <div key={kind + ':' + sha}>
        <dt>{t(kind === 'push' ? '本次推送' : '项目提交')}</dt>
        <dd><code>{sha}</code><CopyButton value={sha} label={t('复制提交 SHA')} className="rp-call-copy" /></dd>
      </div>)}
    </dl>
    {call.shellCommand && <section className="rp-call-command">
      <h3>{t('命令')}<CopyButton value={call.shellCommand} label={t('复制命令')} className="rp-call-copy" /></h3>
      <pre dir="auto">{call.shellCommand}</pre>
    </section>}
    {!!deliveries?.length && <section className="rp-call-files">
      <h3>{t('交付文件')}</h3>
      {deliveries.map(item => <button key={item.id} type="button" className="rp-call-inline"
        aria-label={t('查看交付') + ' ' + item.name} onClick={() => openEvidence({ conversationId, deliveryId: item.id })}>
        <File size={15} aria-hidden />{item.name}<ChevronRight size={14} aria-hidden />
      </button>)}
    </section>}
    <Timing timing={timing} />
    <Identifiers call={call} />
  </article>;
}
