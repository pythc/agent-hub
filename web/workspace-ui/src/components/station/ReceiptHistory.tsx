import { useId, useRef, useState } from 'react';
import { Check, History, RefreshCw } from 'lucide-react';
import { CopyButton } from '../preserved/CopyButton';
import { useUiText } from '../../live/interfaceText';
import {
  peerChatName, peerProblem, peerState, receiptStates, reconcileDraft,
  type PeerConversation, type PeerDevice, type PeerGrant, type PeerInventory, type PeerReceipt, type StationDrafts,
} from '../../live/station';
import { deviceReceipts, needsCheck, sameReceipt, validOperationId } from '../../live/station-receipts';
import { usePeerAction } from '../../live/useStation';
import { PeerProblem, useStationDate } from './StationParts';

type HistoryProps = {
  entry: PeerDevice | PeerGrant;
  view: PeerInventory;
  chats?: PeerConversation[];
  drafts?: StationDrafts;
  now: number;
  standalone?: boolean;
  disabled?: boolean;
  reload: () => void;
};

export function OperationId({ id }: { id: string }) {
  const t = useUiText();
  return <div className="station-operation">
    <code dir="ltr" title={t('操作 ID')}>{id}</code>
    <CopyButton value={id} label={t('复制操作 ID') + ' ' + id.slice(0, 8)} className="station-copy-id" />
  </div>;
}

export function OperationsLabel({ count }: { count: number }) {
  const t = useUiText();
  return <><History size={15} aria-hidden />{t('操作记录')}
    {!!count && <span className="station-pending">{t('{n} 项待核对').replace('{n}', String(count))}</span>}</>;
}

export function ReceiptHistory(props: HistoryProps) {
  const { entry, view, now, standalone } = props;
  const incoming = 'conversations' in entry;
  const drafts = incoming ? undefined : props.drafts;
  const rows = deviceReceipts(incoming ? view.received : view.receipts, entry.id, drafts);
  const enabled = !incoming && peerState(entry, now) === 'active' && view.network;
  if (!standalone && !rows.length && !enabled) return null;
  const count = rows.filter(row => needsCheck(row, drafts)).length;
  // Changing the grant or losing access aborts a pending read and removes
  // the old response, even when the settings editor itself stays open.
  const contents = <ReceiptList key={entry.id + '/' + enabled} {...props} drafts={drafts}
    rows={rows} enabled={enabled} incoming={incoming} />;
  return standalone ? contents : <details className="station-history">
    <summary><span><OperationsLabel count={count} /></span></summary>
    {contents}
  </details>;
}

type Probe = { id: string; typed: boolean; issue?: string; result?: PeerReceipt };

function ReceiptList({ entry, view, chats, drafts, rows, disabled, reload, enabled, incoming }: HistoryProps & {
  rows: PeerReceipt[]; enabled: boolean; incoming: boolean;
}) {
  const t = useUiText();
  const date = useStationDate();
  const hint = useId();
  const input = useRef<HTMLInputElement>(null);
  const lookup = usePeerAction();
  const [query, setQuery] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [probe, setProbe] = useState<Probe>();
  const [positions, setPositions] = useState<Map<string, number>>(() => new Map());
  const [results, setResults] = useState<Map<string, PeerReceipt>>(() => new Map());
  const names = new Map(chats?.map(chat => [chat.id, peerChatName(chat)]));
  const locked = !!lookup.busy || !!disabled;
  const entries = new Map(rows.map(row => [row.operationId, row]));
  // A resolved older receipt can fall outside the host's recent window at
  // once. Keep its verified status in this view until the operator leaves.
  for (const [key, row] of results) {
    if (!entries.has(key) || entries.get(key)?.state === 'unknown') entries.set(key, row);
  }

  // Rechecking an older row may remove it from the inventory immediately.
  // Keep its place and keyboard focus during this visit. New arrivals go first.
  const ordered = [...entries.values()].sort((a, b) =>
    (positions.get(a.operationId) ?? -1) - (positions.get(b.operationId) ?? -1));

  function check(operationId: string, typed: boolean) {
    if (locked || !enabled || peerState(entry, Date.now()) !== 'active') return;
    if (!validOperationId(operationId)) {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    const expected = entries.get(operationId);
    setPositions(new Map(ordered.map((row, index) => [row.operationId, index])));
    const next = { id: operationId, typed };
    setInvalid(false);
    setProbe(next);
    // The receipt command has no message body, run ID or write action.
    void lookup.run({ action: 'receipt', id: entry.id, operationId }, result => {
      if (!sameReceipt(result, entry.id, operationId, expected)) {
        setProbe({ ...next, issue: 'peer_operation_conflict' });
        return;
      }
      reconcileDraft(drafts, result);
      setResults(previous => new Map(previous).set(operationId, result));
      setProbe({ ...next, result });
      reload();
    }, issue => {
      setProbe({ ...next, issue });
      if (['peer_expired', 'peer_revoked', 'peer_unavailable', 'peer_denied', 'peer_scope',
        'peer_route_changed', 'peer_account_required', 'peer_network_disabled'].includes(issue)) reload();
    });
  }

  const rowView = (row: PeerReceipt, result = false) => {
    const pending = needsCheck(row, drafts);
    const current = probe?.id === row.operationId && !probe.typed;
    const title = names.get(row.conversation) || t('会话 {id}').replace('{id}', row.conversation.slice(0, 8));
    return <li key={row.operationId} className="station-record" data-pending={pending || undefined}>
      <div className="station-record-heading">
        <bdi>{title}</bdi><span data-issue={row.state === 'unknown' || row.state === 'rejected' || undefined}>
          {t(receiptStates[row.state])}
        </span>
      </div>
      <small><time>{date(row.at)}</time> · {t(row.agent ? '助理' : '手动')} · {t(row.action === 'send' ? '发消息' : '停止任务')}</small>
      <OperationId id={row.operationId} />
      {pending && row.state !== 'unknown' && <small className="station-pending">{t('核对后将更新本机提醒。')}</small>}
      {row.issue && row.issue !== 'peer_receipt_unknown' && <small>{t(peerProblem(row.issue))}</small>}
      {enabled && !result && <div className="station-verify-row">
        {current && <span role="status">{lookup.busy ? t('正在核对…') :
          probe.result?.state === 'unknown' ? t('仍待核对，请查看远端会话。') :
          probe.result ? <><Check size={13} />{t('已核对')}</> : null}</span>}
        <button type="button" aria-label={t('核对操作') + ' ' + row.operationId}
          aria-disabled={locked} onClick={() => check(row.operationId, false)}>{t('核对')}</button>
      </div>}
      {current && <PeerProblem code={probe.issue} />}
    </li>;
  };
  const selected = probe?.typed && probe.result;
  const recent = selected ? ordered.filter(row => row.operationId !== selected.operationId) : ordered;
  return <div className="station-records station-enter">
    {enabled ? <>
      <p id={hint}>{t('输入操作 ID 核对手动或助理操作，不会重新执行。')}</p>
      <form className="station-receipt-form" onSubmit={event => {
        event.preventDefault();
        check(query.trim(), true);
      }}>
        <input ref={input} value={query} type="text" aria-label={t('操作 ID')} aria-describedby={hint}
          placeholder={t('操作 ID')} autoComplete="off" spellCheck={false} autoCapitalize="off"
          aria-invalid={invalid || undefined} readOnly={locked} dir="ltr" onChange={event => {
            setQuery(event.target.value);
            setInvalid(false);
            setProbe(undefined);
          }} onKeyDown={event => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
            if (event.key === 'Escape' && !locked && !event.nativeEvent.isComposing && query) {
              event.preventDefault();
              event.stopPropagation();
              setQuery('');
              setInvalid(false);
              setProbe(undefined);
            }
          }} />
        <button type="submit" aria-disabled={locked} disabled={!query.trim()}>
          {lookup.busy && probe?.typed && <RefreshCw className="station-spin" size={14} />}{t('核对')}</button>
      </form>
      {invalid && <p className="station-problem" role="alert">{t('请填写完整的操作 ID。')}</p>}
      {probe?.typed && <PeerProblem code={probe.issue} />}
      {probe?.typed && lookup.busy && <p role="status">{t('正在核对…')}</p>}
      {selected && <div role="status" className="station-enter">
        <h4>{t('核对结果')}</h4>
        <ul>{rowView(selected, true)}</ul>
      </div>}
    </> : <p>{t(incoming ? '本机收到的操作。请在发起操作的设备上核对。' :
      view.network ? '授权不可用，仅显示本机记录。' : '网络访问已关闭，仅显示本机记录。')}</p>}
    {!!recent.length && <>
      <h4>{t('近期操作')} · {recent.length}</h4>
      <ul>{recent.map(row => rowView(row))}</ul>
    </>}
    {!recent.length && !selected && <p>{t('暂无操作记录。')}</p>}
  </div>;
}
