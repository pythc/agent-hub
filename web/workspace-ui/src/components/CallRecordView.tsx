import { useState } from 'react';
import { ArrowUpRight, Check, ChevronRight, CircleAlert, Clock3, CornerDownLeft, File, UserRound } from 'lucide-react';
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
import { threadPath } from '../live/api';
import { CommandOutput, CommandState } from './CommandReceipt';

// A worker may handle the decision in a different invocation. A historical
// request alone says nothing about the present state of that approval.
const requestedApproval = (call: CallDetail, approval?: RemoteApproval) => call.permission === 'pending' &&
  (call.name === 'connector_tool_call' || call.name === 'mcp_manage' || (approval && approval.state !== 'pending'));

export function CallStatus({ call, approval }: { call: CallDetail; approval?: RemoteApproval }) {
  const t = useUiText();
  const state = outcome(call);
  const confirmed = state === 'uncertain' && approval?.receipt && approval.receipt !== 'unknown';
  const requested = requestedApproval(call, approval);
  const returned = state === 'completed' && call.receipt?.kind === 'shell';
  const Icon = returned ? CornerDownLeft : state === 'completed' ? Check :
    state === 'running' || confirmed || requested ? Clock3 : CircleAlert;
  return <span className="rp-call-state" data-state={state} data-returned={returned} data-attention={needsAttention(state)}>
    <Icon size={13} aria-hidden />{t(returned ? '调用已返回' : confirmed ? '调用时未确认结果' :
      requested ? '调用时等待审批' : outcomeLabels[state])}
  </span>;
}

const notes: Partial<Record<Outcome, string>> = {
  uncertain: '结果未确认。请先核对实际改动，避免重复执行。',
  pending: '正在等待用户审批。',
  denied: '此操作未获授权。',
  interrupted: '调用中断，未记录可靠的结束时间。',
  cancelled: '审批已取消。',
  failed: '调用失败。暂无更多错误详情。',
};

const remoteState = { pending:'待审批', approved:'已同意', denied:'已拒绝', closed:'已关闭' };
const receiptState = { accepted:'远端已接收', stopped:'已处理停止请求', unknown:'结果待核实', rejected:'远端已拒绝' };

function Result({ call, remoteApproval: approval, command, pageReceipts }: CallRecord) {
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const issue = visibleFileIssue(call);
  const { nativeBatch, receipt } = call;
  const verified = approval?.receipt && approval.receipt !== 'unknown';
  const note = call.permission === 'uncertain' && verified ? '调用结束时没有拿到回执，后续已核实。'
    : requestedApproval(call, approval) ? '此调用已提交审批，处理结果见审批记录。'
    : issue ? workspaceFileIssues[issue][language]
    : (command || pageReceipts) && outcome(call) === 'failed' ? undefined : notes[outcome(call)];
  const units = { files: ['1 个文件', '{n} 个文件'], bytes: ['1 字节', '{n} 字节'], matches: ['1 项匹配', '{n} 项匹配'] };
  return <>
    {note && <p className="rp-call-note">{t(note)}</p>}
    {nativeBatch && <p>{t('批量任务')} · {[
      nativeBatch.completed + ' ' + t('成功'), nativeBatch.failed + ' ' + t('失败'), nativeBatch.skipped + ' ' + t('跳过'),
    ].join(' · ')}</p>}
    {receipt && receipt.kind !== 'shell' && <p>{t('回执')} · {
      t(units[receipt.kind][receipt.count === 1 ? 0 : 1]).replace('{n}', receipt.count.toLocaleString())}</p>}
    {receipt?.kind === 'shell' && !command && <p className="rp-call-note">{t('当前无法核对命令结果。')}</p>}
    {call.reported && <p className="rp-call-note">{t('仅收到执行回执，无法确定实际耗时。')}</p>}
  </>;
}

const pageFailures = {
  http: '响应错误', content: '页面内容不可用', transport: '连接失败', timeout: '请求超时',
  cancelled: '已取消', repeated_failure: '重复失败', retry_wait: '等待重试',
};
function PageReceipts({ items, clock }: { items: NonNullable<CallRecord['pageReceipts']>; clock: Intl.DateTimeFormat }) {
  const t = useUiText();
  return <details className="rp-page-receipts">
    <summary>{t('各页面回执')} · {items.length}</summary>
    <ol>{items.map((item, i) => <li key={i}>
      <span data-state={item.status}>{[
        t('页面 {n}').replace('{n}', String(i + 1)),
        t(item.status === 'completed' ? '成功' : item.status === 'failed' ? '失败' : '跳过'),
        item.reused && t('复用已有内容'), item.httpStatus && 'HTTP ' + item.httpStatus,
        item.failure && t(pageFailures[item.failure]),
        item.status !== 'skipped' && !item.reused && durationText(item.endedAt - item.startedAt, t),
      ].filter(Boolean).join(' · ')}</span>
      <time>{clock.format(item.endedAt)}</time>
    </li>)}</ol>
  </details>;
}

function Capture({ conversationId, image }: { conversationId: string; image: NonNullable<CallRecord['screenshot']> }) {
  const t = useUiText();
  const [state, setState] = useState<'closed' | 'loading' | 'ready' | 'missing'>('closed');
  const src = threadPath(conversationId, '/process-images/' + encodeURIComponent(image.id) + '?preview=1');
  const open = state === 'loading' || state === 'ready';
  return <div>
    <dt>{t('页面截图')}</dt>
    <dd className="rp-call-tool">
      {image.site && <span>{image.site}</span>}
      <button type="button" className="rp-call-inline" aria-expanded={open}
        onClick={() => setState(open ? 'closed' : 'loading')}>{t(open ? '收起截图' : '查看截图')}</button>
      {state === 'missing' && <span role="status">{t('截图暂不可用。')}</span>}
      {state === 'loading' && <span role="status">{t('正在加载…')}</span>}
      {open && <a className="rp-capture" href={src} target="_blank" rel="noreferrer noopener">
        <img src={src} alt={t('页面截图')} onLoad={() => setState('ready')} onError={() => setState('missing')} />
        {t('打开原图')}<ArrowUpRight size={13} aria-hidden />
      </a>}
    </dd>
  </div>;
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
    ['命令任务 ID', call.receipt?.kind === 'shell' ? call.receipt.jobId : undefined],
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

const connectorReceipts = {
  returned: '工具已返回结果', failed: '工具报告失败', uncertain: '结果未确认', withheld: '结果已隐藏',
  live_view: '仅生成查看入口，打开时才会查询', submitted: '邮件已提交，送达情况未确认',
  accepted: '平台已受理，送达情况未确认', processing: '平台已受理，处理结果未确认', calendar: '平台已确认日程变更',
};

function ConnectorFacts({ data }: { data: CallRecord }) {
  const t = useUiText();
  const { call, connector } = data;
  if (!connector) {
    const scope = call.name === 'mcp_search' ? '服务目录，可能包含未启用的服务'
      : call.name === 'connector_tool_search' ? '只查看工具清单'
      : call.name === 'mcp_manage' ? '连接设置与授权'
      : call.name === 'connector_tool_call' && call.state !== 'running' ? '缺少本次访问范围记录' : undefined;
    return scope ? <div><dt>{t('范围')}</dt><dd>{t(scope)}</dd></div> : null;
  }
  const { source, access, authorized, receipt, reused } = connector;
  const result = receipt === 'returned' && reused ? undefined
    : receipt === 'returned' && access === 'may_write' ? '工具已返回，未单独核实改动'
    : receipt ? connectorReceipts[receipt]
    : !reused && call.state === 'completed' ? '未记录单独回执' : undefined;
  return <>
    <div><dt>{t('访问')}</dt><dd>{source === 'mcp' ? 'MCP' : t(source === 'app' ? '应用连接' : '插件')}
      {' · '}{t(access === 'read' ? '只读' : '可能写入')}</dd></div>
    {authorized && <div><dt>{t('授权')}</dt><dd>{t('本次已获准执行')}</dd></div>}
    {(result || reused) && <div><dt>{t('回执')}</dt>
      <dd>{[reused && t('复用已有结果'), result && t(result)].filter(Boolean).join(' · ')}</dd></div>}
  </>;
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
  const { call, parent, timing, deliveries, commits, remoteApproval: approval, command, web, screenshot } = data;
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
    <Result {...data} />
    <dl className="rp-call-facts">
      {command && <div>
        <dt>{t(command.background ? '后台命令' : '命令任务')}</dt><dd><CommandState job={command} /></dd>
      </div>}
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
      <ConnectorFacts data={data} />
      <div><dt>{t('工具')}</dt><dd className="rp-call-tool"><code>{call.name}</code>{call.action && <span>{call.action}</span>}
        <button type="button" className="rp-call-inline" onClick={() => related(call)}>
          {t(taskId ? (label ? '本任务同工具与目标' : '本任务同工具调用')
            : label ? '本轮同工具与目标' : '本轮同工具调用')}<ChevronRight size={13} aria-hidden />
        </button>
      </dd></div>
      <div><dt>{t(call.reported ? '回执时间' : '开始时间')}</dt><dd>{clock.format(call.startedAt)}</dd></div>
      {elapsed !== undefined && <div><dt>{t(web || screenshot ? '回执时间' : command ? '调用返回' : '结束时间')}</dt>
        <dd>{clock.format(call.endedAt)}</dd></div>}
      {command?.endedAt !== undefined && <div><dt>{t('命令结束')}</dt><dd>{clock.format(command.endedAt)}</dd></div>}
      {model && <div><dt>{t('模型')}</dt><dd>{model}</dd></div>}
      {parent && <div><dt>{t('上级调用')}</dt><dd>{parent.kind === 'tool'
        ? <button type="button" className="rp-call-inline" onClick={() => openCall({ conversationId, callId: parent.id,
          ...(taskId ? { taskId } : { runId: parent.runId }) })}>
          {parent.name}<ChevronRight size={14} aria-hidden />
        </button> : t(parentLabels[parent.kind])}</dd></div>}
      {!!call.trace?.sites?.length && <div><dt>{t('站点')}</dt><dd>{call.trace.sites.join(' · ')}</dd></div>}
      {web && <div><dt>{t(web.kind === 'search' ? '搜索来源' : '读取来源')}</dt>
        <dd>{[web.queryCount && t('{n} 次搜索').replace('{n}', String(web.queryCount)),
          web.sites.join(' · ') || t('未记录公开站点')].filter(Boolean).join(' · ')}</dd>
      </div>}
      {screenshot && <Capture conversationId={conversationId} image={screenshot} />}
      {commits?.map(({ kind, sha }) => <div key={kind + ':' + sha}>
        <dt>{t(kind === 'push' ? '本次推送' : '项目提交')}</dt>
        <dd><code>{sha}</code><CopyButton value={sha} label={t('复制提交 SHA')} className="rp-call-copy" /></dd>
      </div>)}
    </dl>
    {data.pageReceipts && <PageReceipts items={data.pageReceipts} clock={clock} />}
    {call.shellCommand && <section className="rp-call-command">
      <h3>{t('命令')}<CopyButton value={call.shellCommand} label={t('复制命令')} className="rp-call-copy" /></h3>
      <pre dir="auto">{call.shellCommand}</pre>
    </section>}
    {command && call.receipt?.kind === 'shell' &&
      <CommandOutput conversationId={conversationId} id={call.receipt.jobId} job={command} />}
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
