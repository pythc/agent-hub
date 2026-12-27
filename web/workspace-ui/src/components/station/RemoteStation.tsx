import { useLayoutEffect, useRef, useState } from 'react';
import { useIsPresent } from 'framer-motion';
import { ChevronRight, Laptop, MessageCircle, Search } from 'lucide-react';
import type { SendShortcut } from '../../../../shared/send-shortcut';
import { useUiText } from '../../live/interfaceText';
import {
  matchesPeerChat, peerChatName, peerMarker, peerState, peerStates,
  type PeerConversation, type PeerDevice, type PeerInventory, type RemoteDraft, type StationDrafts, type StationTarget,
} from '../../live/station';
import { actOnPeer, readPeers, usePeerRead, usePeerTime } from '../../live/useStation';
import { DevicesGlyph, GrantLabel, PeerProblem, PermissionSummary, ScopeLine, StationHeader, useStationDate, Verification } from './StationParts';
import { RemoteThread } from './RemoteThread';
import { OperationsLabel, ReceiptHistory } from './ReceiptHistory';
import { deviceReceipts, needsCheck } from '../../live/station-receipts';

type Props = {
  active: boolean; drafts: StationDrafts; target: StationTarget; navigate: (next: StationTarget) => void;
  manage: () => void; sendShortcut: SendShortcut;
};

// Only local metadata is loaded before a user explicitly opens a peer.
export function RemoteStation({ active: visible, target, navigate, sendShortcut, manage, drafts }: Props) {
  // AnimatePresence can keep the outgoing inspector mounted with its last props while collapsed.
  const present = useIsPresent();
  const active = visible && present;
  const t = useUiText();
  const panel = useRef<HTMLElement>(null);
  const { value, reload, loading, problem } = usePeerRead(active ? 'devices' : undefined, readPeers);
  const peer = value?.peers.find(item => item.id === target.peer);
  useLayoutEffect(() => {
    const pane = panel.current;
    if (active && pane && !document.querySelector('dialog[open]')) pane.focus({ preventScroll: true });
  }, [active, target.peer, target.conversation]);
  useLayoutEffect(() => {
    if (!value) return;
    for (const id of drafts.keys()) {
      if (!value.peers.some(item => item.id === id && peerState(item, Date.now()) === 'active')) drafts.delete(id);
    }
  }, [drafts, value]);
  if (!active) return null;
  const session = target.conversation;
  return <section className="station" aria-label={t('远程 Roppo')} ref={panel} tabIndex={-1}>
    {!value || !value.network || (target.peer && !peer) ? <>
      <StationHeader title={t('远程 Roppo')} manage={manage} loading={loading} refresh={reload}
        back={target.peer ? () => navigate({}) : undefined} />
      {loading && <p className="station-note" role="status">{t('正在读取设备…')}</p>}
      <PeerProblem code={problem ?? (value && !value.network ? 'peer_network_disabled' : value && target.peer ? 'peer_unavailable' : undefined)} />
      {!loading && <button type="button" className="station-action" onClick={manage}>{t('打开设备连接')}</button>}
    </> : !peer ? <StationDirectory view={value} drafts={drafts} navigate={navigate} manage={manage} loading={loading} reload={reload} />
      : <StationDevice key={peer.id} {...{ peer, view: value, target, navigate, manage, sendShortcut, reload }}
        drafts={drafts} save={draft => {
          if (!session) return;
          if (!draft.text && !draft.pending && !draft.checked) {
            drafts.get(peer.id)?.delete(session);
            return;
          }
          if (!drafts.has(peer.id)) drafts.set(peer.id, new Map());
          drafts.get(peer.id)!.set(session, draft);
        }} />}
  </section>;
}

function StationDirectory({ view, loading, reload, navigate, manage, drafts }: Pick<Props, 'navigate' | 'manage' | 'drafts'> & {
  view: PeerInventory; loading: boolean; reload: () => void;
}) {
  const t = useUiText();
  const now = usePeerTime(2000);
  const date = useStationDate();
  const pending = view.grants.filter(grant => peerState(grant, now) === 'pending');
  return <>
    <StationHeader title={t('远程 Roppo')} sub={<>{t('本机')} · <bdi>{view.name}</bdi></>}
      loading={loading} refresh={reload} manage={manage} />
    {!!pending.length && <button type="button" className="station-link-action" onClick={manage}>
      {t('{n} 台设备等待核对').replace('{n}', String(pending.length))}<ChevronRight size={14} /></button>}
    {!view.peers.length ? <div className="station-empty station-enter">
      <DevicesGlyph />
      <strong>{t('连接另一台 Roppo')}</strong>
      <p>{t('查看另一台电脑上的会话。获得授权后，可以发送消息或停止任务。')}</p>
      <button className="station-action" type="button" onClick={manage}>{t('打开设备连接')}</button>
    </div> : <div className="station-list clean-scroll station-enter">
      {view.peers.map(peer => {
        const state = peerState(peer, now);
        const available = state === 'active' || state === 'pending';
        const pending = deviceReceipts(view.receipts, peer.id, drafts).filter(row => needsCheck(row, drafts));
        return <button type="button" className="station-item" key={peer.id}
          onClick={() => available ? navigate({ peer: peer.id }) : manage()}>
          <Laptop size={18} />
          <span><strong><bdi>{peer.name}</bdi> <code>{peerMarker(peer.fingerprint)}</code></strong>
            <small className="station-validity">
              <span><GrantLabel id={peer.id} /> · {t(peer.issue && available ? '上次连接失败' : peerStates[state])}</span>
              <span>{t('访问截止')} {date(peer.expiresAt)}</span>
            </small>
            <small><ScopeLine offer={peer} agent={peer.agent} /></small>
            {!!pending.length && <small className="station-pending">{t('{n} 项待核对').replace('{n}', String(pending.length))}</small>}
          </span>
          <ChevronRight size={15} />
        </button>;
      })}
      <button type="button" className="station-link-action" onClick={manage}>{t('管理设备和授权')}<ChevronRight size={14} /></button>
    </div>}
  </>;
}

function StationDevice({ peer, view, target, navigate, sendShortcut, manage, drafts, save, reload }: Omit<Props, 'active'> & {
  peer: PeerDevice; view: PeerInventory; save: (draft: RemoteDraft) => void; reload: () => void;
}) {
  const now = usePeerTime(peer.state === 'pending' ? 1000 : 60_000, true, peer.expiresAt);
  const t = useUiText();
  const date = useStationDate();
  const [filter, setFilter] = useState('');
  const [history, setHistory] = useState<PeerConversation[]>();
  const historyPane = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const localState = peerState(peer, now);
  const list = usePeerRead(!target.conversation && !history && (localState === 'active' || localState === 'pending') ? peer.id : undefined,
    signal => actOnPeer({ action: 'refresh', id: peer.id }, signal),
    snapshot => snapshot.peer.state === 'pending' ? 3400 : undefined);
  const entry = list.value?.peer ?? peer;
  const state = peerState(entry, now);
  const available = state === 'pending' || state === 'active';
  const back = () => { navigate({}); reload(); };
  const sessions = list.value?.conversations.filter(chat => matchesPeerChat(chat, filter));
  useLayoutEffect(() => {
    if (list.value && list.value.peer.state !== peer.state) reload();
  }, [peer.state, list.value, reload]);
  // An explicit jump from an approval can target the same peer while its ledger is open.
  useLayoutEffect(() => { setHistory(undefined); }, [target]);
  useLayoutEffect(() => { historyPane.current?.focus({ preventScroll: true }); }, [history]);
  const openHistory = (conversation?: PeerConversation) => {
    setHistory(conversation ? [conversation] : list.value?.conversations ?? []);
    reload();
  };
  const closeHistory = () => {
    restoreFocus.current = true;
    setHistory(undefined);
  };
  const trigger = (button: HTMLButtonElement | null) => {
    if (!button || !restoreFocus.current) return;
    restoreFocus.current = false;
    button.focus({ preventScroll: true });
  };
  if (history) return <>
    <StationHeader key="operations" title={t('操作记录')} peer={peer} back={closeHistory} onEscape={closeHistory} manage={manage}
      refresh={reload} sub={<bdi>{peer.name}</bdi>} />
    <div className="station-list station-ledger clean-scroll" ref={historyPane} tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          closeHistory();
        }
      }}>
      <ReceiptHistory entry={peer} standalone {...{ view, now, drafts, reload }} chats={localState === 'active' ? history : undefined} />
    </div>
  </>;
  const receipts = deviceReceipts(view.receipts, peer.id, drafts);
  const pending = receipts.filter(row => needsCheck(row, drafts));
  if (target.conversation && localState === 'active') {
    return <RemoteThread key={target.conversation} id={target.conversation} peer={peer} receipts={receipts}
      initial={drafts.get(peer.id)?.get(target.conversation)} unknown={pending.length}
      showGrant={view.peers.some(other => other.id !== peer.id && other.fingerprint === peer.fingerprint)}
      {...{ sendShortcut, manage, save, openHistory, trigger, reload }} back={() => navigate({ peer: peer.id })} />;
  }
  return <>
    <StationHeader title={entry.name} peer={entry} back={back} manage={manage} loading={list.loading}
      refresh={() => { if (available) list.reload(); reload(); }} sub={<>{t('本机')} · <bdi>{peer.controller}</bdi></>} />
    <PeerProblem code={list.problem} retry={list.reload} />
    {list.loading && !list.value && <p className="station-note" role="status">{t('正在连接远端…')}</p>}
    {!available && <div className="station-empty">
      <h3>{t(peerStates[state])}</h3>
      <button type="button" className="station-action" onClick={manage}>{t('管理设备和授权')}</button>
    </div>}
    {state === 'pending' && entry.verification && now < entry.connectBy && <div className="station-empty station-enter">
      <Verification code={entry.verification} />
      <p>{t('请在另一台电脑上核对数字并允许配对。')}</p>
    </div>}
    {state === 'active' && <button ref={trigger} className="station-operations" type="button" onClick={() => openHistory()}>
      <OperationsLabel count={pending.length} /><ChevronRight size={14} />
    </button>}
    {state === 'active' && list.value && <div className="station-list clean-scroll station-enter">
      <PermissionSummary offer={entry} agent={entry.agent} />
      {list.value.conversations.length > 5 && <label className="station-search">
        <Search size={14} /><input type="search" value={filter} onChange={e => setFilter(e.target.value)}
          placeholder={t('搜索会话')} aria-label={t('搜索会话')} />
      </label>}
      {sessions?.map(chat => <button type="button" className="station-item" key={chat.id}
        onClick={() => navigate({ peer: peer.id, conversation: chat.id })}>
        <MessageCircle size={17} />
        <span><strong><bdi>{peerChatName(chat)}</bdi></strong>
          <small>{t(chat.executionMode === 'direct' ? '普通会话' : '团队会话')} · {date(chat.updatedAt)} · {chat.id.slice(0, 6)}</small>
          {pending.some(row => row.conversation === chat.id) && <small className="station-pending">{t('结果待核对')}</small>}
        </span>
        <ChevronRight size={15} />
      </button>)}
      {!sessions?.length && <p className="station-note">{t('未找到会话。')}</p>}
      {list.value.unavailable > 0 && <p className="station-note">{t('另有 {n} 个授权会话不可用。').replace('{n}', String(list.value.unavailable))}</p>}
    </div>}
  </>;
}
