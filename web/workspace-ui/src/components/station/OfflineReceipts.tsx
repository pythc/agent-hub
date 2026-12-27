import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import {
  peerChatName, peerProblem, reconcileDraft, type PeerConversation, type PeerInventory,
  type PeerReceipt, type PeerReceiptPage, type StationDrafts,
} from '../../live/station';
import {
  archiveRows, offlineProblem, receiptKey, validOperationId, validReceiptPage, type ReceiptScope,
} from '../../live/station-receipts';
import { actOnPeer, usePeerAction, usePeerRead } from '../../live/useStation';
import { ReceiptLine, ReceiptSwitch } from './ReceiptLine';
import { ReceiptTransfer } from './ReceiptTransfer';
import { useStationDate } from './StationParts';

type Props = {
  view: PeerInventory;
  scope?: ReceiptScope;
  chats?: PeerConversation[];
  drafts?: StationDrafts;
  disabled?: boolean;
  reload: () => void;
};

// Host-local, owner-scoped receipts can outlive the pairing. In particular,
// do not synthesize history from the current list of authorized devices.
export function OfflineReceipts(props: Props) {
  const { scope, view } = props;
  const [received, setReceived] = useState(!view.receipts.length && !!view.received.length);
  if (view.offlineReceipts !== true) return null;
  const filter = scope ?? { direction: received ? 'received' : 'sent' };
  return <div className="station-archive-view">
    {!scope && <ReceiptSwitch label="回执方向" items={['已发出', '已收到']} second={received} onChange={setReceived} />}
    <Search key={filter.direction + '/' + filter.id + '/' + filter.operationId} {...props} scope={filter} />
  </div>;
}

type Filtered = Props & { scope: ReceiptScope };

function Search({ scope, ...props }: Filtered) {
  const t = useUiText();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(scope.operationId ?? '');
  const [search, setSearch] = useState(scope.operationId ?? '');
  const [invalid, setInvalid] = useState(false);
  const [version, refresh] = useState(0);
  const filter = { ...scope, operationId: search || undefined };
  const resource = search + '/' + version;
  const first = usePeerRead(resource, signal => actOnPeer({ action: 'receipt_history', ...filter }, signal));
  const loading = first.loading && search === query.trim();
  const reset = () => {
    setQuery('');
    setSearch('');
    setInvalid(false);
    input.current?.focus();
  };
  // An explicit approval link is pinned to its own outgoing operation.
  // Loading this local record never checks the network or reads the clipboard.
  if (scope.id && scope.operationId && scope.direction === 'sent') return <div className="station-records station-enter">
    <RecordList {...props} first={first} scope={scope} openImport />
  </div>;
  return <div className="station-records station-enter">
    <p>{t(scope.direction === 'sent'
      ? '可用接收设备提供的回执码核对结果，无需重新连接。'
      : '按操作 ID 找到已收到的请求，再为发起方生成回执码。')}</p>
    <form className="station-archive-search" onSubmit={event => {
      event.preventDefault();
      const id = query.trim();
      if (loading) return;
      if (id && !validOperationId(id)) { setInvalid(true); input.current?.focus(); return; }
      if (!id) props.reload();
      setInvalid(false);
      setSearch(id);
      refresh(v => v + 1);
    }}>
      <div className="station-archive-query">
        <input ref={input} type="text" aria-label={t('操作 ID')} placeholder={t('查找完整操作 ID')}
          dir="ltr" value={query} aria-invalid={invalid || undefined} spellCheck={false} autoComplete="off"
          autoCapitalize="off" onChange={event => {
            setQuery(event.target.value);
            setInvalid(false);
            if (search !== event.target.value.trim()) setSearch('');
          }} onKeyDown={event => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault();
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
              event.preventDefault();
              event.stopPropagation();
              reset();
            }
          }} />
        {!!query && <button type="button" aria-label={t('清除搜索')} onClick={reset}><X size={14} /></button>}
      </div>
      {query.trim() ? <button type="submit" disabled={loading}>{t('查找')}</button>
        : <button type="submit" className="station-archive-reload" disabled={loading}
          title={t('刷新本机回执')} aria-label={t('刷新本机回执')}>
          <RefreshCw size={15} className={loading ? 'station-spin' : undefined} />
        </button>}
    </form>
    {invalid && <p className="station-problem" role="alert">{t('请填写完整的操作 ID。')}</p>}
    <RecordList key={resource} {...props} first={first} scope={filter} />
  </div>;
}

function RecordList({ view, scope, drafts, disabled, reload, chats, first, openImport }: Filtered & {
  openImport?: boolean;
  first: ReturnType<typeof usePeerRead<PeerReceiptPage>>;
}) {
  const t = useUiText();
  const date = useStationDate();
  const result = useRef<HTMLUListElement>(null);
  const confirmedLine = useRef<HTMLParagraphElement>(null);
  const [positions, setPositions] = useState<Map<string, number>>();
  const more = usePeerAction();
  const [older, setOlder] = useState<PeerReceiptPage>();
  const [pageIssue, setPageIssue] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const openOnce = useRef(openImport);
  const [confirmed, setConfirmed] = useState<PeerReceipt[]>([]);
  const [latest, setLatest] = useState<string>();
  const dismiss = useCallback(() => setSelected(undefined), []);
  const received = scope.direction === 'received';
  const initial = first.value && validReceiptPage(first.value, scope) ? first.value : undefined;
  const initialIssue = first.problem ?? (first.value && !initial ? 'peer_invalid' : undefined);
  const locked = disabled || !initial;
  const cursor = older ? older.next : initial?.next;
  const rows = archiveRows(scope, view.receipts, [...(initial?.receipts ?? []), ...(older?.receipts ?? [])], confirmed);
  if (positions) rows.sort((a, b) =>
    (positions.get(receiptKey(a)) ?? positions.size) - (positions.get(receiptKey(b)) ?? positions.size));
  const names = new Map((chats ?? (received ? view.conversations : [])).map(chat => [chat.id, peerChatName(chat)]));
  const pairings = new Map(received ? view.grants.map(entry => [entry.id, entry.controller || entry.name])
    : view.peers.map(entry => [entry.id, entry.name]));

  // New first pages can arrive after restoring a tab. An earlier-page
  // response must not append to a different snapshot.
  const cancel = more.cancel;
  useLayoutEffect(() => {
    cancel();
    setOlder(undefined);
    setPageIssue(undefined);
  }, [first.value, cancel]);
  useLayoutEffect(() => {
    if (locked) { dismiss(); return; }
    if (!openOnce.current) return;
    openOnce.current = false;
    const match = initial?.receipts[0];
    if (match?.state === 'unknown' && match.id === scope.id && match.operationId === scope.operationId)
      setSelected(receiptKey(match));
  }, [initial, locked, dismiss, scope.id, scope.operationId]);
  useLayoutEffect(() => {
    if (!openImport || !selected) return;
    const element = document.activeElement;
    if (element === document.body || element?.matches('.settings-rail-title h2, .station-settings'))
      result.current?.querySelector<HTMLTextAreaElement>('.station-proof textarea')?.focus();
  }, [openImport, selected]);
  useLayoutEffect(() => {
    if (scope.operationId && initial) result.current?.firstElementChild?.scrollIntoView({ block: 'nearest' });
  }, [initial, scope.operationId]);
  useLayoutEffect(() => {
    if (latest && document.activeElement === document.body) confirmedLine.current?.focus();
  }, [latest]);

  function earlier() {
    if (!cursor || more.busy) return;
    setPageIssue(undefined);
    void more.run({ action: 'receipt_history', ...scope, before: cursor }, page => {
      if (!validReceiptPage(page, scope, cursor)) { setPageIssue('peer_invalid'); return; }
      setOlder(previous => ({ receipts: [...(previous?.receipts ?? []), ...page.receipts],
        incomplete: (previous?.incomplete ?? 0) + (page.incomplete ?? 0), next: page.next }));
    }, setPageIssue);
  }

  function verified(row: PeerReceipt) {
    // Keep this terminal result visible even if it just fell outside the
    // latest window. Only the exact matching manual composer may be released.
    reconcileDraft(drafts, row);
    setPositions(new Map(rows.map((item, index) => [receiptKey(item), index])));
    setConfirmed(previous => [row, ...previous]);
    setLatest(receiptKey(row));
    dismiss();
    reload();
  }

  return <>
    {first.loading && <p role="status">{t('正在读取本机回执…')}</p>}
    {initialIssue && <p className="station-problem" role="alert">
      <span>{t(offlineProblem('history', initialIssue))}</span><button type="button" onClick={first.reload}>{t('重试')}</button>
    </p>}
    {!view.incompleteReceipts && !!(initial?.incomplete || older?.incomplete) && <p className="station-problem" role="alert">
      {t('部分本机回执不完整。请在另一台设备核对，避免重复操作。')}
    </p>}
    {!first.loading && !initialIssue && !initial?.incomplete && !rows.length && <p role="status">{t(scope.operationId
      ? '本机未找到这项操作，请核对操作 ID 和方向。' : received ? '暂无收到的操作。' : '暂无发出的操作。')}</p>}
    {!!rows.length && <ul ref={result} className="station-archived-rows">
      {rows.map(row => {
        const key = receiptKey(row);
        const title = names.get(row.conversation) || t('会话 {id}').replace('{id}', row.conversation.slice(0, 8));
        const pairing = !scope.id || scope.operationId
          ? [pairings.get(row.id), t('配对 {id}').replace('{id}', row.id.slice(0, 8))].filter(Boolean).join(' · ') : undefined;
        const unresolved = row.state === 'unknown';
        const transferable = received ? !unresolved : unresolved;
        return <li key={key} className="station-record">
          <ReceiptLine {...{ row, title, pairing }} time={date(row.at)} />
          {row.issue && row.issue !== 'peer_receipt_unknown' && <small>{t(peerProblem(row.issue))}</small>}
          {latest === key && <p tabIndex={-1} role="status" className="station-confirmed station-enter" ref={confirmedLine}>
            <Check size={14} />{t('已核对并更新本机记录。')}</p>}
          {received && unresolved && <small>{t('接收结果尚未确定，暂时无法生成回执码。')}</small>}
          {transferable && <ReceiptTransfer row={row} direction={scope.direction} disabled={locked}
            active={!locked && selected === key} select={() => setSelected(key)} dismiss={dismiss} verified={verified} />}
        </li>;
      })}
    </ul>}
    {pageIssue && <p role="alert" className="station-problem">{t(offlineProblem('history', pageIssue))}</p>}
    {cursor && <button type="button" className="station-earlier" onClick={earlier} aria-disabled={!!more.busy}>
      {more.busy && <RefreshCw size={14} className="station-spin" />}
      {t(more.busy ? '正在读取…' : pageIssue ? '重试' : '查看更早记录')}
    </button>}
  </>;
}
