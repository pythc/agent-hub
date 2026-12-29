import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, History, Laptop, MonitorSmartphone, RefreshCw, Share2 } from 'lucide-react';
import { DeviceSettings, type DeviceEditorHeader } from '../../../../shared/device-settings';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import { useUiText } from '../../live/interfaceText';
import { peerChatName, peerMarker, peerState, peerStates, type PeerDevice, type PeerGrant, type PeerInventory, type ReceiptTarget, type StationDrafts } from '../../live/station';
import { actOnPeer, readPeers, usePeerAction, usePeerRead, usePeerTime } from '../../live/useStation';
import { ReceiptHistory } from './ReceiptHistory';
import { OfflineReceipts } from './OfflineReceipts';
import { deviceReceipts, needsCheck, validOperationId } from '../../live/station-receipts';
import { ConnectStation, GrantConversation } from './PairForms';
import { CopyInvitation, DevicesGlyph, GrantLabel, PeerProblem, PermissionSummary, useStationDate, Verification } from './StationParts';

type Page = { kind: 'home' | 'invite' | 'connect' }
  | { kind: 'receipts'; target?: ReceiptTarget }
  | { kind: 'grant'; id: string; invitation?: string }
  | { kind: 'peer'; id: string };
type DevicesProps = { active?: boolean; drafts?: StationDrafts; onSafety: () => void; onEditorHeader: (header?: DeviceEditorHeader) => void; onOpen?: (id: string) => void };

// Keep both settings flows at the existing device editor level, never in a nested dialog.
export function StationSettings({ active = true, initialReceipt, drafts, onEditorHeader, onOpen, onSafety }: DevicesProps & {
  initialReceipt?: ReceiptTarget;
}) {
  const { language } = useInterfacePreferences();
  const [ssh, setSsh] = useState<DeviceEditorHeader>();
  const [page, setPage] = useState<Page>(() => initialReceipt
    ? { kind: 'receipts', target: initialReceipt } : { kind: 'home' });
  const editing = page.kind !== 'home';
  useLayoutEffect(() => {
    if (!editing) onEditorHeader(ssh);
    return () => { if (!editing) onEditorHeader(); };
  }, [editing, onEditorHeader, ssh]);
  return <>
    {!ssh && <Peers {...{ active, drafts, onEditorHeader, onOpen, onSafety, page, setPage }} />}
    {!editing && <DeviceSettings embedded onEditorHeader={setSsh} L={(en, zh) => language === 'en' ? en : zh} />}
  </>;
}

function Peers({ active, drafts, page, setPage, onEditorHeader, onOpen, onSafety }: DevicesProps & { page: Page; setPage: (page: Page) => void }) {
  const t = useUiText();
  const node = useRef<HTMLElement>(null);
  const previous = useRef<Page['kind']>('home');
  const action = usePeerAction();
  const home = page.kind === 'home';
  const inventory = usePeerRead('inventory', readPeers, view =>
    (home || page.kind === 'grant') && view.grants.some(grant => grant.state === 'invited' || grant.state === 'pending')
      ? 2800 : undefined);
  const { value: view, reload } = inventory;
  const title = page.kind === 'home' ? '' : t({
    invite: '共享本机会话', connect: '连接远程 Roppo', grant: '本机授权', peer: '远程设备', receipts: '操作回执',
  }[page.kind]);
  const clear = action.clear;
  const back = useCallback(() => {
    clear();
    setPage({ kind: 'home' });
    reload();
  }, [clear, reload, setPage]);
  useLayoutEffect(() => {
    if (home) return;
    onEditorHeader({ title, busy: !!action.busy, back });
    return () => onEditorHeader();
  }, [title, back, action.busy, home, onEditorHeader]);
  useLayoutEffect(() => {
    const pane = node.current;
    const scroller = pane?.closest('.settings-scroll');
    if (scroller) scroller.scrollTop = 0;
    if (!home) pane?.focus({ preventScroll: true });
    else if (previous.current === 'receipts') pane?.querySelector<HTMLButtonElement>('.station-receipts')?.focus({ preventScroll: true });
    else if (previous.current !== 'home') {
      const grant = previous.current === 'grant' || previous.current === 'invite';
      pane?.querySelectorAll<HTMLButtonElement>('.station-links button')[grant ? 1 : 0]?.focus({ preventScroll: true });
    }
    previous.current = page.kind;
  }, [page.kind, home]);
  const grant = page.kind === 'grant' ? view?.grants.find(item => item.id === page.id) : undefined;
  const peer = page.kind === 'peer' ? view?.peers.find(item => item.id === page.id) : undefined;
  const missing = (page.kind === 'grant' && !grant) || (page.kind === 'peer' && !peer);
  useLayoutEffect(() => {
    if (page.kind === 'grant' && page.invitation && grant && grant.state !== 'invited')
      setPage({ kind: 'grant', id: page.id });
  }, [grant, page, setPage]);

  const unresolved = view?.receipts.filter(row => row.state === 'unknown').length ?? 0;
  const target = page.kind === 'receipts' ? page.target : undefined;
  const validTarget = !target || (validOperationId(target.id) && validOperationId(target.operationId));
  return <div className="device-embedded">
    <article ref={node} tabIndex={-1} className="device-settings station-settings" data-editing={!home || undefined}>
      {home && <div className="device-heading">
        <h3>{t('Roppo 互联')}</h3>
        {view?.offlineReceipts === true && <button type="button" className="station-receipts"
          onClick={() => setPage({ kind: 'receipts' })}>
          <History size={14} aria-hidden />{t('操作回执')}
          {!!unresolved && <span className="station-pending"
            aria-label={t('{n} 项待核对').replace('{n}', String(unresolved))}>{unresolved}</span>}
        </button>}
        <button type="button" className="station-reload" aria-label={t('刷新配对状态')} disabled={inventory.loading} onClick={reload}>
          <RefreshCw size={14} className={inventory.loading ? 'station-spin' : undefined} />
        </button>
      </div>}
      <PeerProblem code={inventory.problem} retry={reload} />
      {!view && inventory.loading && <p className="device-note" role="status">{t('正在读取设备…')}</p>}
      {view && <>
        {!!view.incompleteReceipts && <p className="station-problem" role="alert">
          {t('部分本机回执不完整。请在另一台设备核对，避免重复操作。')}
        </p>}
        {!view.network && page.kind !== 'receipts' && <>
          {view.offlineReceipts === true
            ? <p className="device-note">{t(home
              ? '核对本机回执无需联网。连接设备需双方开启「允许沙盒访问外网」，也会影响其他任务。'
              : '网络访问已关闭，仍可核对本机回执。')}</p>
            : <PeerProblem code="peer_network_disabled" />}
          {home && <button type="button" className="station-safety" onClick={onSafety}>{t('打开安全与边界')}</button>}
        </>}
        {home && view.network && view.approval === 'full' && <>
          <p className="device-note">{t('要在本机接收其他设备发来的任务，请将默认审批策略改为「请求批准」。')}</p>
          <button type="button" className="station-safety" onClick={onSafety}>{t('打开安全与边界')}</button>
        </>}
        {missing && (inventory.loading
          ? <p className="device-note" role="status">{t('正在读取设备…')}</p>
          : <PeerProblem code="peer_unavailable" retry={reload} />)}
        {home && <StationList {...{ view, setPage, onOpen, drafts }} />}
        {page.kind === 'receipts' && (view.offlineReceipts !== true
          ? <p className="device-note">{t('当前版本不支持离线核对，请更新 Roppo。')}</p>
          : !validTarget ? <PeerProblem code="peer_operation_conflict" />
          : <OfflineReceipts disabled={!active} {...{ view, drafts, reload }}
            scope={target && { direction: 'sent', id: target.id, operationId: target.operationId }} />)}
        {page.kind === 'invite' && <GrantConversation view={view} action={action} cancel={back} done={(item, invitation) => {
          setPage({ kind: 'grant', id: item.id, invitation });
          reload();
        }} />}
        {page.kind === 'connect' && <ConnectStation view={view} action={action} cancel={back} reload={reload} done={item => {
          setPage({ kind: 'peer', id: item.id });
          reload();
        }} />}
        {page.kind === 'grant' && grant && <StationAccess inactive={!active} key={grant.id} entry={grant} invitation={page.invitation}
          {...{ view, action, back, reload }} />}
        {peer && <StationAccess inactive={!active} key={peer.id} entry={peer} {...{ view, action, back, reload, onOpen, drafts }} />}
      </>}
    </article>
  </div>;
}

function StationList({ view, onOpen, setPage, drafts }: {
  drafts?: StationDrafts;
  view: PeerInventory; setPage: (page: Page) => void; onOpen?: (id: string) => void;
}) {
  const t = useUiText();
  const date = useStationDate();
  const now = usePeerTime(2000);
  const manageable = (entry: PeerGrant) => ['active', 'invited', 'pending', 'unavailable'].includes(peerState(entry, now));
  const entries = [...view.grants.filter(manageable), ...view.peers].sort((a, b) =>
    Number(b.state === 'pending') - Number(a.state === 'pending') || b.expiresAt - a.expiresAt);
  const ended = view.grants.filter(entry => !manageable(entry));
  function renderEntry(entry: PeerDevice | PeerGrant) {
    const grant = 'conversations' in entry;
    const state = peerState(entry, now);
    const name = grant ? entry.controller || entry.name : entry.name;
    const needsSync = !grant && state === 'pending' && now >= entry.connectBy;
    const deadline = (state === 'pending' && !needsSync) || state === 'invited' ? entry.connectBy : entry.expiresAt;
    const status = needsSync ? '待同步' : !grant && entry.issue && state === 'active' ? '上次连接失败' : peerStates[state];
    const unknown = grant ? 0 : deviceReceipts(view.receipts, entry.id, drafts).filter(row => needsCheck(row, drafts)).length;
    const fingerprint = grant ? entry.controllerFingerprint : entry.fingerprint;
    return <li key={(grant ? 'in:' : 'out:') + entry.id}>
      <button type="button" onClick={() => setPage({ kind: grant ? 'grant' : 'peer', id: entry.id })}>
        <Laptop size={17} /><span><bdi>{name}</bdi> <GrantLabel id={entry.id} />
          <small>{grant ? t('访问本机') : t('远程设备')}{fingerprint && <> · <code>{peerMarker(fingerprint)}</code></>} · {date(deadline)}</small>
          {!!unknown && <small className="station-pending">{t('{n} 项待核对').replace('{n}', String(unknown))}</small>}
        </span>
        <span data-state={state}>{t(status)}</span><ChevronRight size={15} />
      </button>
      {!grant && state === 'active' && onOpen && <button type="button" className="station-open" disabled={!view.network}
        aria-label={[t('打开'), name, t('授权号 {id}').replace('{id}', entry.id.slice(0, 8))].join(' · ')}
        onClick={() => onOpen(entry.id)}>{t('打开')}<ArrowRight size={13} /></button>}
    </li>;
  }
  return <>
    <div className="station-links station-enter">
      <button type="button" disabled={!view.network} onClick={() => setPage({ kind: 'connect' })}>
        <MonitorSmartphone size={17} /><span>{t('连接远程 Roppo')}<small>{t('使用另一台电脑生成的配对码')}</small></span>
        <ChevronRight size={15} />
      </button>
      <button type="button" disabled={!view.network} onClick={() => setPage({ kind: 'invite' })}>
        <Share2 size={16} /><span>{t('共享本机会话')}<small>{t('选择会话和权限，生成一次性配对码')}</small></span>
        <ChevronRight size={15} />
      </button>
    </div>
    {!!entries.length && <ul className="station-links station-pairs">{entries.map(renderEntry)}</ul>}
    {!!ended.length && <details className="station-history station-archive">
      <summary>{t('过去的授权')} · {ended.length}</summary>
      <ul className="station-links station-pairs">{ended.map(renderEntry)}</ul>
    </details>}
  </>;
}

type AccessProps = {
  inactive: boolean; drafts?: StationDrafts;
  entry: PeerDevice | PeerGrant; view: PeerInventory; invitation?: string; action: ReturnType<typeof usePeerAction>;
  back: () => void; reload: () => void; onOpen?: (id: string) => void;
};

function StationAccess({ inactive, entry, view, invitation, action, back, reload, onOpen, drafts }: AccessProps) {
  const t = useUiText();
  const date = useStationDate();
  const [confirm, setConfirm] = useState(false);
  const now = usePeerTime(1000);
  const incoming = 'conversations' in entry;
  // Pending invitations only contact the other host when the operator explicitly opens this pairing.
  const request = usePeerRead(!incoming && view.network && peerState(entry, now) === 'pending' ? entry.id : undefined,
    signal => actOnPeer({ action: 'refresh', id: entry.id }, signal),
    snapshot => peerState(snapshot.peer, Date.now()) === 'pending' ? 3400 : undefined);
  useLayoutEffect(() => {
    if (request.value && request.value.peer.state !== entry.state) reload();
  }, [request.value, entry.state, reload]);
  const value = request.value?.peer ?? entry;
  const state = peerState(value, now);
  const pending = state === 'pending';
  const checking = !incoming && pending && (now >= value.connectBy || !value.verification);
  const active = state === 'active';
  const invited = state === 'invited';
  const name = incoming ? entry.controller ?? entry.name : entry.name;
  const chats = incoming ? view.conversations.filter(chat => entry.conversations.includes(chat.id)) : request.value?.conversations;
  const disabled = !!action.busy;
  const routeLabel = incoming ? undefined : 'localPort' in entry.route ? t('本机端口') + ' ' + entry.route.localPort
    : 'SSH · ' + (view.devices.find(device => 'deviceId' in entry.route && device.id === entry.route.deviceId)?.label || entry.route.deviceId);
  // Local removal leaves the issuer's grant unchanged.
  const warning = incoming
    ? '仅撤销授权 {id}。对方仍可通过其他有效授权访问，已启动的任务可能继续运行。'
    : ['denied', 'expired', 'revoked'].includes(state)
      ? '仅在本机移除连接 {id}，其他连接不受影响。'
      : '仅在本机移除连接 {id}，其他连接不受影响。请在对方设备撤销对应授权。已启动的任务可能继续运行。';
  function decide(accept: boolean) {
    if (incoming && value.verification && pending && (!accept || view.network)) {
      void action.run({ action: 'decide', id: entry.id, verification: value.verification, accept }, () => reload());
    }
  }
  return <div className="device-editor">
    <div className="station-pair-state station-enter" key={state}>
      <DevicesGlyph ready={active} />
      <h3><bdi>{name}</bdi> · <span data-state={state} role="status">{t(checking ? '待同步' : peerStates[state])}</span></h3>
      {incoming && state === 'unavailable' && <p className="device-note">
        {t('若原设备身份只是暂时不可用，恢复后仍可能允许访问。你可以在本机撤销授权。')}
      </p>}
      {checking && !request.problem && <p role="status">{t('正在核对远端授权状态…')}</p>}
      {((pending && !checking) || invited) && <p className="device-note">
        {t('请在 {time} 前完成配对').replace('{time}', date(value.connectBy))}
      </p>}
      {invited && <p>{t('在另一台电脑的「设置 → 设备连接」中选择「连接远程 Roppo」。')}</p>}
      {invited && invitation && <>
        <div className="station-copy"><CopyInvitation value={invitation} /></div>
        <p className="device-note">{t('配对码仅在本页显示，请勿发到聊天中。')}</p>
      </>}
      {invited && !invitation && <p>{t('配对码无法再次查看。需要新配对码时，请先撤销本次邀请。')}</p>}
      {pending && !checking && value.verification && <Verification code={value.verification} />}
      {pending && !checking && <p>{incoming
        ? t('只在你发起了这次连接且两端数字一致时允许配对。')
        : t('请在另一台电脑上核对数字并允许配对。')}</p>}
      {pending && incoming && <div className="station-copy">
        <button type="button" disabled={disabled} onClick={() => decide(false)}>{t('拒绝配对')}</button>
        <button type="button" className="device-primary" disabled={!view.network || disabled || !value.verification}
          onClick={() => decide(true)}>{t('数字一致，允许配对')}</button>
      </div>}
      {active && !incoming && onOpen && <button type="button" className="device-primary" disabled={!view.network || disabled}
        onClick={() => onOpen(entry.id)}>{t('打开远程会话')}<ArrowRight size={15} /></button>}
      {!incoming && <PeerProblem code={request.problem} retry={request.reload} />}
    </div>
    <section className="device-section">
      <h3>{t('授权范围')}</h3>
      <PermissionSummary offer={value} agent={'agent' in value ? value.agent : undefined} />
      {incoming && !!chats?.length && <ul className="station-scope-chats">{chats.map(chat =>
        <li key={chat.id}><bdi>{peerChatName(chat)}</bdi><code>{chat.id.slice(0, 6)}</code></li>)}</ul>}
      <p className="device-note">{t('如需更改权限，请重新配对。')}</p>
      {routeLabel && <p className="device-note">{t('连接方式')} <bdi>{routeLabel}</bdi></p>}
      <p className="device-note">{t(incoming && !entry.controllerFingerprint ? '本机指纹' : '对方指纹')} <bdi>
        {incoming ? entry.controllerFingerprint ?? entry.fingerprint : entry.fingerprint}</bdi></p>
      {entry.lastSeen && <p className="device-note">{t('上次联系')} {date(entry.lastSeen)}</p>}
    </section>
    <ReceiptHistory {...{ entry, view, now, chats, drafts, reload }} disabled={inactive || disabled || confirm} />
    <div className="device-actions station-actions">
      <PeerProblem code={action.problem} />
      {confirm && <p className="station-notice station-enter" role="status">{t(warning).replace('{id}', entry.id.slice(0, 8))}</p>}
      {incoming && !active && !invited && !pending && state !== 'unavailable' ? <span /> : !confirm
        ? <button type="button" className="device-danger" disabled={disabled} onClick={() => setConfirm(true)}>
          {t(incoming ? '撤销授权' : '移除连接')}</button>
        : <button type="button" className="device-danger" disabled={disabled} onClick={() => {
          if (incoming) void action.run({ action: 'revoke', id: entry.id }, back);
          else void action.run({ action: 'forget', id: entry.id }, back);
        }}>{t(incoming ? '确认撤销' : '确认移除')}</button>}
      <button type="button" disabled={disabled} onClick={() => confirm ? setConfirm(false) : back()}>
        {t(confirm ? '取消' : '返回设备列表')}</button>
    </div>
  </div>;
}
