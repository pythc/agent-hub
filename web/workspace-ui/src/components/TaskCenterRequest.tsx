import { useEffect, useState } from 'react';
import { ArrowUpRight, FileText, ShieldCheck } from 'lucide-react';
import { visibleProposal } from '../live/edit-approval';
import { sameReceipt } from '../live/station-receipts';
import { usePeerAction } from '../live/useStation';
import { peerProblem, type PeerReceipt, type ReceiptTarget } from '../live/station';
import { CopyButton } from './preserved/CopyButton';
import { useUiText } from '../live/interfaceText';
import { approvalMessage } from '../live/request-cards';
import { useOpenCall, useOpenEvidence, useOpenTasks } from '../live/review-navigation';
import { workLabel, workTime } from '../live/task-center';
import type { RequestRecord, ActionProps } from '../live/task-details';
import { EditApprovalPreview } from './EditApprovalPreview';
import { RoppoButton } from './ui/RoppoPrimitives';

function AnswerForm({ item, disabled, submit, entry }: ActionProps & {
  item: Extract<RequestRecord, { kind: 'question' | 'choice' }>;
}) {
  const t = useUiText();
  const [option, setOption] = useState('');
  const [text, setText] = useState('');
  const choice = item.kind === 'choice' ? item.decision : undefined;
  const business = item.kind === 'question' ? item.question : undefined;
  const target = business?.target;
  const custom = !choice || option === 'custom';
  const answer = custom ? text.trim() : choice?.options[Number(option) - 1]?.label;
  const previous = business?.answer?.text ?? choice?.answer;
  const historical = entry.kind === 'decision';
  return <>
    {business?.summary && <p className="task-text">{business.summary}</p>}
    {target && <dl className="task-facts">
      <dt>{t('确认对象')}</dt><dd>{target.label}</dd>
      <dt>{t('版本')}</dt><dd>{target.version}</dd>
      {target.amount && <><dt>{t('金额')}</dt><dd>{target.amount.value} {target.amount.currency}</dd></>}
      {target.recipient && <><dt>{t('接收方')}</dt><dd>{target.recipient.label} · {target.recipient.id}</dd></>}
    </dl>}
    {historical ? <>
      <h4>{t('当时的答复')}</h4>
      <p className="task-text">{previous || t('没有可显示的答复')}</p>
    </> : <form className="task-answer" onSubmit={event => {
      event.preventDefault();
      if (disabled || !answer) return;
      if (business && business.status === 'pending') {
        submit('/decisions', { action: 'answer', id: entry.id, version: business.version,
          requestId: crypto.randomUUID(), text: answer }, '答复已提交。');
      } else if (choice && !choice.replyRunId) {
        submit('/decisions', { messageId: entry.id, answer, locale: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }, '答复已提交。');
      }
    }}>
      <fieldset disabled={disabled}>
        {choice?.defaultOption && <p>{t('已按这个选项继续')} · {choice.defaultOption}</p>}
        {choice?.options.map((o, i) => <label key={i}>
          <input type="radio" name="answer" value={i + 1} checked={option === String(i + 1)}
            onChange={event => setOption(event.target.value)} />
          <span>{o.label}{o.detail && <small>{o.detail}</small>}</span>
        </label>)}
        {choice && <label>
          <input type="radio" name="answer" value="custom" checked={custom} onChange={() => setOption('custom')} />
          {t('自己填写')}
        </label>}
        {custom && <textarea aria-label={t('输入答复')} placeholder={t('输入答复')}
          rows={3} maxLength={choice ? 8000 : 10000} value={text} onChange={event => setText(event.target.value)} />}
      </fieldset>
      <RoppoButton size="sm" type="submit" disabled={disabled || !answer}>{t('提交答复')}</RoppoButton>
    </form>}
  </>;
}

function PeerOutcome({ peer, refresh, localReceipts, openReceipt }: {
  peer: PeerReceipt; refresh: () => void; localReceipts?: boolean; openReceipt: (target: ReceiptTarget) => void;
}) {
  const t = useUiText();
  const lookup = usePeerAction();
  const [message, setMessage] = useState('');
  const verify = () => {
    setMessage('');
    void lookup.run({ action: 'receipt', id: peer.id, operationId: peer.operationId }, receipt => {
      if (!peer.agent || !sameReceipt(receipt, peer.id, peer.operationId, peer) || receipt.state === 'unknown') {
        setMessage('暂时无法确认结果，请先核对远端记录。');
        return;
      }
      // Only the host can reconcile the original approval. Read its result back
      // rather than changing this card based on a separate transport response.
      refresh();
    });
  };
  return <>
    <div className="task-peer-id"><span>{t('操作 ID')}</span>
      <code dir="ltr">{peer.operationId}</code>
      <CopyButton value={peer.operationId} label={t('复制操作 ID')} />
    </div>
    {peer.state === 'accepted' && <p className="task-text">{t('消息已送达，任务进度以远端为准。')}</p>}
    {peer.state === 'rejected' && peer.issue && <p role="status">{t(peerProblem(peer.issue))}</p>}
    {peer.state === 'unknown' && localReceipts === false && <p className="task-text">{t('请在发起操作的设备上核对回执。')}</p>}
    {peer.state === 'unknown' && localReceipts !== false && <>
      <div className="task-actions">
        <RoppoButton variant="outline" size="sm" onClick={verify} disabled={!!lookup.busy}>
          {t(lookup.busy ? '正在核对…' : '核对远端回执')}
        </RoppoButton>
        {localReceipts && <RoppoButton variant="ghost" size="sm" disabled={!!lookup.busy}
          onClick={() => openReceipt({ id: peer.id, operationId: peer.operationId })}>
          {t('离线核对')}<ArrowUpRight size={14} aria-hidden />
        </RoppoButton>}
      </div>
      <small>{t('仅查询，不会重发。')}</small>
      {(message || lookup.problem) && <p role="status">{t(lookup.problem ? peerProblem(lookup.problem) : message)}</p>}
    </>}
  </>;
}

export function TaskCenterRequest({ item, entry, disabled, submit, refresh, onOpenStation, onOpenReceipt }: ActionProps & {
  item: RequestRecord; refresh: () => void; onOpenReceipt(target: ReceiptTarget): void; onOpenStation?(peer: string, conversation: string): void;
}) {
  const t = useUiText();
  const openCalls = useOpenCall();
  const openTasks = useOpenTasks();
  const openEvidence = useOpenEvidence();
  const historical = entry.kind === 'decision';
  const approval = item.kind === 'approval' ? item.request : undefined;
  const expiresAt = approval?.expiresAt ?? (item.kind === 'question' ? item.question.expiresAt : undefined);
  const [expired, setExpired] = useState(() => !!expiresAt && expiresAt <= Date.now());
  useEffect(() => {
    if (!expiresAt || historical) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt, historical]);
  const { conversationId } = entry;
  const approvedFile = item.kind === 'file' && item.published && item.review.state === 'approved' ? item : undefined;
  const runId = approval?.runId ?? (item.kind === 'question' ? item.question.runId :
    item.kind === 'choice' ? item.decision.replyRunId : approvedFile?.runId);
  const projected = approval && approvalMessage(approval);
  const card = projected?.approvalCard;
  const proposal = approval && !card?.edit && approvalMessage({ ...approval, notice: undefined }).approvalCard?.command;
  const peer = item.kind === 'approval' ? item.peer : undefined;
  const callId = item.kind === 'approval' ? item.peerCallId : undefined;
  const localReceipts = item.kind === 'approval' ? item.localReceipts : undefined;
  const execution = peer?.state === 'accepted' ? 'remote_accepted' : peer?.state === 'stopped' ? 'remote_stopped'
    : peer?.state === 'rejected' ? 'failed' : approval?.executionRecorded === false ? 'unrecorded'
    : approval?.executionState === 'approved' ? 'ready' : approval?.executionState;
  const busy = disabled || expired;
  return <>
    {expiresAt && !historical && <small role={expired ? 'alert' : undefined}>
      {expired ? t('请求已过期') : t('截至') + ' ' + workTime(expiresAt)}
    </small>}
    {item.kind === 'file' && <>
      {item.schedule && <p className="task-text" title={item.schedule.id}>
        {t('定时执行')} · {item.schedule.name} · {workTime(item.schedule.at)}
      </p>}
      {item.review.notice && <p className="task-text">{item.review.notice}</p>}
      {historical && item.review.state === 'approved' && !item.published &&
        <p className="task-text">{t('文件不可用或已无权查看。')}</p>}
      {!historical && <>
        <pre className="task-proposal">{visibleProposal(item.text ?? '') || t('空文件')}</pre>
        <div className="task-actions">
          <RoppoButton size="sm" disabled={busy || item.text === undefined || item.review.state !== 'pending'}
            onClick={() => submit('/file-reviews', { messageId: entry.id, state: 'approved' }, '已同意文件审阅。')}>
            {t('同意文件')}</RoppoButton>
          <RoppoButton size="sm" variant="outline" disabled={busy || item.review.state !== 'pending'}
            onClick={() => submit('/file-reviews', { messageId: entry.id, state: 'denied' }, '已拒绝文件。')}>
            {t('拒绝请求')}</RoppoButton>
        </div>
      </>}
    </>}
    {(item.kind === 'choice' || item.kind === 'question') && <AnswerForm item={item}
      entry={entry} disabled={busy} submit={submit} />}
    {approval && card && <>
      <div className="task-verdict"><ShieldCheck size={16} aria-hidden />{t(card.title)}
        {!historical && <small>{t('仅允许本次操作')}</small>}</div>
      {card.edit && <EditApprovalPreview edit={card.edit} hideNotice />}
      {proposal && <pre className="task-proposal">{visibleProposal(proposal)}</pre>}
      {historical ? <dl className="task-facts">
        <dt>{t('审批结果')}</dt><dd>{t(workLabel(entry.state))}</dd>
        {execution && entry.state === 'approved' && execution !== 'denied' &&
          <><dt>{t('执行结果')}</dt><dd>{t(workLabel(execution))}</dd></>}
      </dl> : <>
        {card.blocked && !card.edit && <p role="alert">{t('缺少完整的操作说明，请在原会话中核对。')}</p>}
        <div className="task-actions">
          <RoppoButton size="sm" disabled={busy || card.blocked || approval.state !== 'pending'}
            onClick={() => submit('/approvals', { id: entry.id, value: 'accept' }, '已同意本次操作。')}>
            {t('允许一次')}</RoppoButton>
          <RoppoButton size="sm" variant="outline" disabled={busy || approval.state !== 'pending'}
            onClick={() => submit('/approvals', { id: entry.id, value: 'decline' }, '已拒绝本次操作。')}>
            {t('拒绝请求')}</RoppoButton>
        </div>
      </>}
    </>}
    {historical && peer && <PeerOutcome peer={peer} refresh={refresh} localReceipts={localReceipts} openReceipt={onOpenReceipt} />}
    {approval && projected?.questionCard && <>
      {projected.questionCard.fields.map(field => <p key={field.id} className="task-text">{field.question}</p>)}
      <p className="task-text">{historical ? approval.answerText || t('没有可显示的答复')
        : t('请回到原会话填写完整表单。')}</p>
    </>}
    {historical && runId && <>
      {!peer && execution === 'uncertain' && <p role="alert">{t('执行结果未知。请先核对调用和实际结果，避免重复操作。')}</p>}
      <div className="task-links">
        {peer && localReceipts !== false && onOpenStation && <button type="button" onClick={() => onOpenStation(peer.id, peer.conversation)}>
          <span>{t('打开远程会话')}</span><ArrowUpRight size={15} aria-hidden />
        </button>}
        {approvedFile && <button type="button" onClick={() => openEvidence({ conversationId, deliveryId: approvedFile.review.fileId })}>
          <FileText size={16} aria-hidden /><span>{t('查看已批准的文件')}</span><ArrowUpRight size={15} aria-hidden />
        </button>}
        {approval && <button type="button" onClick={() => openCalls({ conversationId, runId, callId })}>
          <span>{t(callId ? '查看对应调用' : '查看本轮调用')}</span><ArrowUpRight size={15} aria-hidden /></button>}
        <button type="button" onClick={() => openTasks({ conversationId, runId })}>
          <span>{t(item.kind === 'choice' ? '查看答复后的执行' : '查看本轮结果')}</span><ArrowUpRight size={15} aria-hidden />
        </button>
      </div>
    </>}
  </>;
}
