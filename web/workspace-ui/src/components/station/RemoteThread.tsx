import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ShieldCheck, Square } from 'lucide-react';
import { modifierEnterLabel, type SendShortcut } from '../../../../shared/send-shortcut';
import { ChatComposerInput, isComposerSend } from '../ChatComposer';
import { ChatMarkdown } from '../preserved/ChatMarkdown';
import { CopyButton } from '../preserved/CopyButton';
import { useUiText } from '../../live/interfaceText';
import { peerMessageLabel } from '../../live/peer-label';
import {
  appendNewer, canSendRemoteText, finishRemoteDraft, manualReceipt, matchesOperation, maxPeerText, peerCanStop, peerChatName, peerProblem, prependOlder,
  receiptStates, remoteControls, restoreRemoteDraft, runStates, type InFlight, type PeerConversation, type PeerDevice, type PeerReceipt,
  type PeerTranscript, type RemoteDraft,
} from '../../live/station';
import { actOnPeer, usePeerAction, usePeerRead } from '../../live/useStation';
import { GrantLabel, PeerProblem, StationHeader, useStationDate } from './StationParts';
import { OperationsLabel } from './ReceiptHistory';
import { OperationId } from './ReceiptLine';

const invalidatesAccess = (code?: string) => code && [
  'peer_expired', 'peer_revoked', 'peer_denied', 'peer_unavailable', 'peer_route_changed', 'peer_unverified',
  'peer_conversation_unavailable', 'peer_account_required', 'peer_network_disabled', 'peer_scope',
].includes(code);

type ThreadProps = {
  peer: PeerDevice; id: string; receipts: PeerReceipt[]; back: () => void; manage: () => void;
  openHistory: (chat: PeerConversation) => void; trigger: (button: HTMLButtonElement | null) => void;
  unknown: number; showGrant: boolean; reload: () => void;
  sendShortcut: SendShortcut; initial?: RemoteDraft; save: (draft: RemoteDraft) => void;
};

export function RemoteThread({
  peer, id, receipts, manage, sendShortcut, back, initial, save, openHistory, trigger, unknown, showGrant, reload,
}: ThreadProps) {
  const t = useUiText();
  const date = useStationDate();
  const page = usePeerRead(peer.id + '/' + id,
    signal => actOnPeer({ action: 'view', id: peer.id, conversation: id }, signal),
    current => peerCanStop(current.run?.state) || current.run?.state === 'cancel_requested' ||
      ('sendIssue' in current && current.sendIssue === 'peer_busy') ? 4000 : 14000);
  const [history, setHistory] = useState<PeerTranscript>();
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const prepend = useRef<number>();
  const older = usePeerAction();
  const write = usePeerAction();
  const dispatching = useRef(false);
  const [saved, setDraft] = useState(initial);
  const draft = restoreRemoteDraft(saved, receipts, peer.id, id);
  const [outcome, setOutcome] = useState<string>();
  const [confirmStop, setConfirmStop] = useState<string>();
  const [checked, setChecked] = useState<string>();
  const pending = draft.pending;
  const stillUnknown = pending && checked === pending.operationId && outcome === peerProblem('peer_receipt_unknown');
  const chat = page.value ? history ?? page.value : undefined;
  const controls = chat && remoteControls(peer, chat, Date.now());
  const reason = controls?.reason;
  const canSend = controls && !reason && !page.loading && !write.busy && !pending && canSendRemoteText(draft.text);
  const canStop = controls?.canStop && !pending && !!chat?.run?.id;
  const run = chat?.run;
  const update = (next: RemoteDraft) => {
    setDraft(next);
    save(next);
  };

  useLayoutEffect(() => {
    if (!page.value) { setHistory(undefined); prepend.current = undefined; return; }
    const current = page.value;
    setHistory(previous => previous ? appendNewer(previous, current) : current);
  }, [page.value]);
  useLayoutEffect(() => {
    // An older-page read can discover revocation before the current page's next polling interval.
    if (!invalidatesAccess(older.problem)) return;
    older.clear();
    page.reset();
  }, [older.problem, older.clear, page.reset]);
  useLayoutEffect(() => {
    if (!canStop || confirmStop !== run?.id) setConfirmStop(undefined);
  }, [canStop, confirmStop, run?.id]);
  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list || !chat) return;
    if (prepend.current !== undefined) {
      list.scrollTop = list.scrollHeight - prepend.current;
      prepend.current = undefined;
    } else if (!away) list.scrollTop = list.scrollHeight;
  }, [chat, away]);

  useEffect(() => {
    if (outcome !== receiptStates.accepted && outcome !== receiptStates.stopped) return;
    const timer = window.setTimeout(() => setOutcome(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [outcome]);

  function loadOlder() {
    const before = chat?.before;
    if (before === undefined || older.busy) return;
    void older.run({ action: 'view', id: peer.id, conversation: id, before }, more => {
      const list = scroll.current;
      if (list) prepend.current = list.scrollHeight - list.scrollTop;
      setHistory(previous => previous && prependOlder(previous, more, before));
    });
  }

  // Reserve the operation id before dispatch so a tab switch can only reconcile, never replay.
  function dispatch(operation: InFlight, lookup = false) {
    if (dispatching.current || write.busy || Date.now() >= peer.expiresAt) return;
    if (lookup && pending?.operationId !== operation.operationId) return;
    if (!lookup) {
      if (pending || page.loading) return;
      if (operation.action === 'send' ? !canSend : !canStop || confirmStop !== run?.id) return;
      operation = { ...operation, at: Date.now(), ...(operation.action === 'stop' && { runId: run!.id }) };
    }
    dispatching.current = true;
    const address = { id: peer.id, operationId: operation.operationId };
    const cmd = lookup ? { ...address, action: 'receipt' as const }
      : operation.action === 'send'
        ? { ...address, action: 'send' as const, conversation: id, text: draft.text.trim() }
        : { ...address, action: 'stop' as const, conversation: id, runId: run!.id };
    const pendingDraft = { ...draft, pending: operation };
    update(pendingDraft);
    setConfirmStop(undefined);
    setOutcome(undefined);
    setChecked(lookup ? operation.operationId : undefined);
    void write.run(cmd, result => {
      if (!matchesOperation(result, peer.id, id, operation)) {
        if (result?.state !== 'unknown' || !manualReceipt(result, peer.id, id, operation)) {
          setChecked(undefined);
          setOutcome(peerProblem('peer_operation_conflict'));
        } else if (lookup) setOutcome(peerProblem('peer_receipt_unknown'));
      } else {
        update(finishRemoteDraft(draft, operation, result.state === 'accepted'));
        setOutcome(result.issue ? peerProblem(result.issue) : receiptStates[result.state]);
        if (result.state === 'accepted') setAway(false);
      }
      if (invalidatesAccess(result.issue)) page.reset();
      else page.reload();
    }, code => {
      // Definitively denied before dispatch. Transport errors leave the reservation intact.
      if (!lookup && ['peer_input_pending', 'peer_approval_required', 'peer_scope', 'peer_busy', 'peer_run_changed'].includes(code))
        update(draft);
      if (lookup || code !== 'peer_connection') setOutcome(peerProblem(code));
      if (invalidatesAccess(code)) page.reset();
      else page.reload();
    }).finally(() => { dispatching.current = false; reload(); });
  }

  const submit = () => { if (canSend) dispatch({ operationId: crypto.randomUUID(), action: 'send', ownText: true }); };
  const sendLabel = t('发送到远端');
  return <>
    <StationHeader peer={peer} conversation={chat?.conversation.id} title={chat ? peerChatName(chat.conversation) : peer.name} loading={page.loading} back={back} manage={manage}
      refresh={() => { page.reload(); reload(); }} sub={<bdi>{peer.name}</bdi>} />
    {!chat && page.loading && <p role="status" className="station-note">{t('正在读取远程会话…')}</p>}
    <PeerProblem code={page.problem} retry={page.reload} />
    {!!chat && <>
      <div className="station-run">
        <span role="status" data-state={run?.state}>{run ? t(runStates[run.state]) : t('空闲')}</span>
        {page.checked && <small>{t('更新于')} {date(page.checked, true)}</small>}
        <button type="button" className="station-run-history" ref={trigger} onClick={() => openHistory(chat.conversation)}>
          <OperationsLabel count={Math.max(unknown, pending ? 1 : 0)} />
        </button>
        {canStop && <button type="button" aria-expanded={!!confirmStop} disabled={!!write.busy || page.loading}
          onClick={() => setConfirmStop(confirmStop ? undefined : run!.id)}>
          <Square size={11} fill="currentColor" />{t('停止任务')}
        </button>}
      </div>
      {confirmStop && canStop && <div className="station-confirm station-enter">
        <p>{t('停止这台设备上的当前任务？已执行的操作不会撤销。')}</p>
        <button type="button" onClick={() => setConfirmStop(undefined)}>{t('取消')}</button>
        <button type="button" disabled={page.loading || !!write.busy} onClick={() => dispatch({ operationId: crypto.randomUUID(), action: 'stop' })}>
          {t('确认停止')}</button>
      </div>}
      <div ref={scroll} tabIndex={0} className="station-transcript clean-scroll station-enter" aria-label={t('远程消息')}
        onScroll={event => {
          const list = event.currentTarget;
          setAway(list.scrollHeight - list.clientHeight - list.scrollTop > 64);
        }}>
        <PeerProblem code={older.problem} />
        {chat.before !== undefined ? <button type="button" disabled={!!older.busy} className="station-earlier" onClick={loadOlder}>
          {t(older.busy ? '正在读取…' : '加载更早消息')}</button>
          : !peer.scopes.history && <p className="station-note">{t('只显示配对后发起的任务。')}</p>}
        {!chat.messages.length && <p className="station-note">{t('这里还没有可查看的消息。')}</p>}
        {chat.messages.map(message => {
          const sender = peerMessageLabel(message.text, message.role === 'user' && message.remotePeer);
          return <article key={message.sequence} data-role={message.role}>
            {sender && <small className="station-sender">
              {t(sender.type === 'operator' ? '远程操作员' : '远程助理')} · <bdi>{sender.name}</bdi>
            </small>}
            <div className={message.role === 'user' ? 'user-bubble' : undefined}>
              <ChatMarkdown text={sender?.body ?? message.text} inertReferences />
            </div>
            <footer>
              <time title={date(message.at)}>{date(message.at, true)}</time>
              {message.truncated && <span>{t('内容已截短')}</span>}
              {message.status !== 'complete' && <span>{t(message.status === 'failed' ? '执行失败'
                : message.status === 'interrupted' ? '已中断' : '生成中…')}</span>}
              {message.text && <CopyButton value={message.text} label={t('复制消息')} />}
            </footer>
          </article>;
        })}
      </div>
      {away && <button type="button" className="station-latest" onClick={() => setAway(false)}>
        <ArrowDown size={13} />{t('最新消息')}</button>}
      {chat.pending > 0 && <p className="station-attention" role="status"><ShieldCheck size={15} />
        {t('远端有 {n} 项待确认，请在该设备上处理。').replace('{n}', String(chat.pending))}</p>}
      {((outcome && !stillUnknown) || write.busy) && <p role="status" className="station-note">
        {t(write.busy ? '处理中…' : outcome!)}</p>}
      {pending && !write.busy && <div key={pending.operationId} className="station-confirm station-recovery station-enter">
        <p role="status">{t(stillUnknown ? '仍待核对，请查看远端会话。' : pending.action === 'send'
          ? '消息送达情况待核对，请先查看远端会话。' : '停止请求待核对，请先查看远端会话。')}</p>
        <OperationId id={pending.operationId} />
        <button type="button" onClick={() => dispatch(pending, true)}>{t('核对操作结果')}</button>
        {checked === pending.operationId && <button type="button" onClick={() => {
          update(finishRemoteDraft(draft, pending, true));
          setOutcome(undefined);
        }}>{t(pending.ownText ? '已在远端核对，丢弃草稿' : '已在远端核对，清除提醒')}</button>}
      </div>}
      {peer.scopes.send && chat.conversation.executionMode === 'direct' ? <div className="chat-composer station-composer">
        <div className="chat-composer-frame">
          <ChatComposerInput aria-label={t('远程消息内容')}
            autoComplete="off" placeholder={t('发给 {device} 上的助理').replace('{device}', peer.name)}
            aria-invalid={draft.text.trim().length > maxPeerText || undefined} readOnly={!!pending || !!write.busy} value={draft.text}
            onChange={e => { update({ ...draft, text: e.target.value }); setOutcome(undefined); }}
            onKeyDown={e => {
              if (!isComposerSend(e, sendShortcut)) return;
              e.preventDefault();
              if (!e.repeat) submit();
            }} />
          <div className="chat-composer-toolbar">
            <small>{reason && !chat.pending ? t(reason)
              : showGrant ? <GrantLabel id={peer.id} /> : <bdi>{peer.name}</bdi>}
              {draft.text.trim().length >= maxPeerText - 200 && <span data-over={draft.text.trim().length > maxPeerText || undefined}>
                {' · '}{draft.text.trim().length} / {maxPeerText}</span>}</small>
            <button className="chat-composer-send" type="button" disabled={!canSend} onClick={submit}
              aria-label={sendLabel} title={sendLabel + ' · ' + (sendShortcut === 'enter' ? 'Enter' : modifierEnterLabel)}>
              <ArrowUp size={16} strokeWidth={2.2} />
            </button>
          </div>
        </div>
      </div> : reason && <p className="station-note">{t(reason)}</p>}
    </>}
  </>;
}
